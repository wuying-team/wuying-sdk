#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/../.." && pwd)"
results_dir="$repo_root/.ci-results/github-pr-import"
mkdir -p "$results_dir"

pr_number="${GITHUB_PR_NUMBER:-}"
expected_head_sha="${GITHUB_PR_HEAD_SHA:-}"
source_sha="${SOURCE_SHA:-}"
source_branch="${SOURCE_BRANCH:-}"
trigger_mode="${AONE_TRIGGER_MODE:-}"
github_repository="${GITHUB_REPOSITORY:-wuying-team/wuying-sdk}"
github_api_base="${GITHUB_API_BASE_URL:-https://api.github.com}"
github_git_url="${GITHUB_GIT_URL:-https://github.com/wuying-team/wuying-sdk.git}"
code_api_v3_base="${CODE_API_V3_BASE_URL:-https://code.alibaba-inc.com/api/v3}"
code_api_v4_base="${CODE_API_V4_BASE_URL:-https://code.alibaba-inc.com/api/v4}"
code_git_url="${CODE_GIT_URL:-https://code.alibaba-inc.com/ytz/wuying-sdk.git}"
code_project_id="${CODE_PROJECT_ID:-ytz%2Fwuying-sdk}"
pipeline_url="${AONE_PIPELINE_URL:-unknown}"
pipeline_run_id="${AONE_PIPELINE_RUN_ID:-local}"
trigger_user="${AONE_TRIGGER_USER:-unknown}"
work_dir=""
pr_title=""
pr_url=""
contributor=""
import_branch=""
imported_tip=""
merge_request_url=""
remote_branch_state="not-checked"
push_performed=false
audit_status="running"

fail() {
  printf 'github-pr-import error: %s\n' "$*" >&2
  exit 1
}

write_metadata() {
  jq -n \
    --arg status "$audit_status" \
    --arg repository "$github_repository" \
    --arg prNumber "$pr_number" \
    --arg prUrl "$pr_url" \
    --arg prTitle "$pr_title" \
    --arg headSha "$expected_head_sha" \
    --arg contributor "$contributor" \
    --arg internalBase "$source_sha" \
    --arg importBranch "$import_branch" \
    --arg importCommit "$imported_tip" \
    --arg remoteBranchState "$remote_branch_state" \
    --arg mergeRequestUrl "$merge_request_url" \
    --arg pipelineUrl "$pipeline_url" \
    --arg pipelineRunId "$pipeline_run_id" \
    --arg importedBy "$trigger_user" \
    --argjson pushPerformed "$push_performed" \
    '{status:$status,repository:$repository,prNumber:$prNumber,prUrl:$prUrl,prTitle:$prTitle,headSha:$headSha,contributor:$contributor,internalBase:$internalBase,importBranch:$importBranch,importCommit:$importCommit,remoteBranchState:$remoteBranchState,pushPerformed:$pushPerformed,mergeRequestUrl:$mergeRequestUrl,pipelineUrl:$pipelineUrl,pipelineRunId:$pipelineRunId,importedBy:$importedBy}' \
    > "$results_dir/metadata.json"
}

cleanup() {
  local exit_code=$?
  trap - EXIT
  cd "$repo_root" 2>/dev/null || true
  if git rev-parse --verify -q CHERRY_PICK_HEAD >/dev/null 2>&1; then
    git cherry-pick --abort >/dev/null 2>&1 || true
  fi
  if [[ "$exit_code" -ne 0 ]]; then
    audit_status="failed"
    write_metadata || true
  fi
  if [[ -n "$work_dir" ]]; then
    rm -rf "$work_dir"
  fi
  exit "$exit_code"
}
trap cleanup EXIT

command -v git >/dev/null || fail "git is required"
command -v curl >/dev/null || fail "curl is required"
command -v jq >/dev/null || fail "jq is required"
command -v base64 >/dev/null || fail "base64 is required"
write_metadata
work_dir="$(mktemp -d)"

[[ "$pr_number" =~ ^[1-9][0-9]*$ ]] || fail "GITHUB_PR_NUMBER must be a positive integer"
[[ "$expected_head_sha" =~ ^[0-9a-f]{40}$ ]] || fail "GITHUB_PR_HEAD_SHA must be a full lowercase Git commit"
[[ "$source_sha" =~ ^[0-9a-f]{40}$ ]] || fail "SOURCE_SHA must be a full lowercase Git commit"
[[ "$source_branch" == "master" ]] || fail "only an internal master commit may start an import"
[[ "$trigger_mode" == "MANUAL" ]] || fail "the import pipeline must be started manually"
[[ "$github_repository" == "wuying-team/wuying-sdk" ]] || fail "unexpected public source repository"
[[ "$code_project_id" =~ ^[A-Za-z0-9_.%/-]+$ ]] || fail "CODE_PROJECT_ID must be numeric or URL encoded"

cd "$repo_root"
[[ "$(git rev-parse HEAD)" == "$source_sha" ]] || fail "checked out commit does not match SOURCE_SHA"
[[ -z "$(git status --porcelain --untracked-files=all)" ]] || fail "the internal checkout is not clean"

fetch_internal_master() {
  local fetch_args=(--quiet --no-tags)
  if [[ "$(git rev-parse --is-shallow-repository)" == "true" ]]; then
    fetch_args+=(--unshallow)
  fi
  git fetch "${fetch_args[@]}" origin refs/heads/master:refs/remotes/origin/master
}

if ! fetch_internal_master; then
  fail "could not fetch internal origin/master"
fi
[[ "$(git rev-parse refs/remotes/origin/master)" == "$source_sha" ]] \
  || fail "SOURCE_SHA is not the current internal origin/master"

pr_response="$work_dir/github-pr.json"
if ! curl --fail --silent --show-error \
  -H "Accept: application/vnd.github+json" \
  -H "X-GitHub-Api-Version: 2022-11-28" \
  "$github_api_base/repos/$github_repository/pulls/$pr_number" \
  > "$pr_response"; then
  fail "could not read the public PR anonymously; check the PR or API rate limit"
fi
if ! jq -e \
  --arg repository "$github_repository" \
  --arg head "$expected_head_sha" \
  '.state == "open" and .base.repo.full_name == $repository and .base.ref == "main" and .head.sha == $head and (.title | type == "string" and length > 0) and (.html_url | type == "string" and length > 0) and (.user.login | type == "string" and length > 0)' \
  "$pr_response" >/dev/null; then
  fail "PR must be open, target wuying-team/wuying-sdk:main, and match the expected head SHA"
fi
pr_title="$(jq -er '.title' "$pr_response")"
pr_url="$(jq -er '.html_url' "$pr_response")"
contributor="$(jq -er '.user.login' "$pr_response")"
import_branch="import/github-pr-$pr_number-${expected_head_sha:0:12}"
[[ "$import_branch" != "master" ]] || fail "refusing to use master as the import branch"
write_metadata

public_main_ref="refs/remotes/public/main"
public_pr_ref="refs/remotes/public/pr-$pr_number"
if ! git fetch --quiet --no-tags "$github_git_url" \
  "+refs/heads/main:$public_main_ref" \
  "+refs/pull/$pr_number/head:$public_pr_ref"; then
  fail "could not fetch public main and PR refs anonymously"
fi
[[ "$(git rev-parse "$public_pr_ref^{commit}")" == "$expected_head_sha" ]] \
  || fail "fetched PR head differs from the API metadata"

if ! git merge-base "$public_main_ref" "$public_pr_ref" > "$work_dir/public-merge-base"; then
  fail "public main and the PR have no common ancestor"
fi
public_merge_base="$(cat "$work_dir/public-merge-base")"
git rev-list --reverse "$public_main_ref..$public_pr_ref" > "$work_dir/source-revisions"
source_commits=()
while IFS= read -r commit; do
  [[ -z "$commit" ]] || source_commits+=("$commit")
done < "$work_dir/source-revisions"
[[ "${#source_commits[@]}" -gt 0 ]] || fail "the PR has no commits to import"
git rev-list --merges "$public_main_ref..$public_pr_ref" > "$work_dir/merge-revisions"
[[ ! -s "$work_dir/merge-revisions" ]] || fail "merge commits must be rebased before import"
git rev-list --parents "$public_main_ref..$public_pr_ref" > "$work_dir/source-parents"
while read -r commit parent extra; do
  [[ "$parent" =~ ^[0-9a-f]{40}$ && -z "${extra:-}" ]] \
    || fail "every imported commit must have exactly one parent"
done < "$work_dir/source-parents"

for commit in "${source_commits[@]}"; do
  git diff --name-only --no-renames -z "$commit^" "$commit" > "$work_dir/changed-paths"
  while IFS= read -r -d '' path; do
    case "$path" in
      .github|.github/*|.aoneci|.aoneci/*|scripts/ci|scripts/ci/*)
        fail "PR changes protected CI path: $path"
        ;;
    esac
  done < "$work_dir/changed-paths"
done
{
  printf 'Public PR diffstat (%s...%s):\n' "$public_main_ref" "$public_pr_ref"
  git diff --stat "$public_merge_base" "$public_pr_ref"
} > "$results_dir/diffstat.txt"

if git show-ref --verify --quiet "refs/heads/$import_branch"; then
  fail "local import branch already exists; use a clean checkout"
fi
git switch --quiet --create "$import_branch" refs/remotes/origin/master
git config user.name "wuying-sdk-import[bot]"
git config user.email "wuying-sdk-import[bot]@users.noreply.github.com"
if ! git cherry-pick -x "${source_commits[@]}"; then
  git cherry-pick --abort >/dev/null 2>&1 || true
  fail "cherry-pick conflicted; aborting without pushing"
fi
[[ -z "$(git status --porcelain --untracked-files=all)" ]] || fail "import left a dirty worktree"

imported_commits=()
git rev-list --reverse "$source_sha..HEAD" > "$work_dir/imported-revisions"
while IFS= read -r commit; do
  [[ -z "$commit" ]] || imported_commits+=("$commit")
done < "$work_dir/imported-revisions"
[[ "${#imported_commits[@]}" == "${#source_commits[@]}" ]] || fail "imported commit count differs from the PR"
for index in "${!source_commits[@]}"; do
  source_commit="${source_commits[$index]}"
  imported_commit="${imported_commits[$index]}"
  [[ "$(git show -s --format=%an "$source_commit")" == "$(git show -s --format=%an "$imported_commit")" ]] \
    || fail "imported author name does not match the public commit"
  [[ "$(git show -s --format=%ae "$source_commit")" == "$(git show -s --format=%ae "$imported_commit")" ]] \
    || fail "imported author email does not match the public commit"
  git show -s --format=%B "$imported_commit" | grep -Fq "(cherry picked from commit $source_commit)" \
    || fail "imported commit has no cherry-pick source record"
done
{
  printf '\nInternal import diffstat (%s...HEAD):\n' "$source_sha"
  git diff --stat "$source_sha...HEAD"
} >> "$results_dir/diffstat.txt"

remote_ref="refs/remotes/origin/$import_branch"
remote_branch_exists=false
if ! remote_listing="$(git ls-remote --heads origin "refs/heads/$import_branch")"; then
  fail "could not inspect the internal import branch"
fi
if [[ -n "$remote_listing" ]]; then
  remote_branch_exists=true
  if ! git fetch --quiet --no-tags origin "+refs/heads/$import_branch:$remote_ref"; then
    fail "could not fetch the existing internal import branch"
  fi
  git merge-base --is-ancestor "$source_sha" "$remote_ref" \
    || fail "existing import branch is not based on the selected internal master"
  [[ "$(git rev-list --count "$source_sha..$remote_ref")" == "${#source_commits[@]}" ]] \
    || fail "existing import branch has a different commit count"
  [[ -z "$(git rev-list --merges "$source_sha..$remote_ref")" ]] \
    || fail "existing import branch contains a merge commit"
  git diff --quiet HEAD "$remote_ref" || fail "existing import branch has different content; refusing to overwrite"
  git log --reverse --format='%an%x00%ae%x00%B%x00' "$source_sha..HEAD" > "$work_dir/local-commit-records"
  git log --reverse --format='%an%x00%ae%x00%B%x00' "$source_sha..$remote_ref" > "$work_dir/remote-commit-records"
  cmp -s "$work_dir/local-commit-records" "$work_dir/remote-commit-records" \
    || fail "existing import branch has different commit records; refusing to overwrite"
  imported_tip="$(git rev-parse "$remote_ref")"
  remote_branch_state="existing-identical"
else
  imported_tip="$(git rev-parse HEAD)"
  remote_branch_state="new"
fi

: > "$results_dir/commits.txt"
manifest_commits=()
git rev-list --reverse "$source_sha..$imported_tip" > "$work_dir/manifest-revisions"
while IFS= read -r commit; do
  [[ -z "$commit" ]] || manifest_commits+=("$commit")
done < "$work_dir/manifest-revisions"
for index in "${!source_commits[@]}"; do
  source_commit="${source_commits[$index]}"
  imported_commit="${manifest_commits[$index]}"
  printf '%s %s %s <%s> %s\n' \
    "$source_commit" "$imported_commit" \
    "$(git show -s --format=%an "$source_commit")" \
    "$(git show -s --format=%ae "$source_commit")" \
    "$(git show -s --format=%s "$source_commit")" \
    >> "$results_dir/commits.txt"
done
write_metadata

code_username="${WUYING_CODE_USERNAME:-}"
code_pat="${WUYING_CODE_PAT:-}"
[[ -n "$code_username" && "$code_username" != "null" ]] || fail "missing WUYING_CODE_USERNAME secret"
[[ -n "$code_pat" && "$code_pat" != "null" ]] || fail "missing WUYING_CODE_PAT secret"
mr_list_response="$work_dir/mr-list.json"
if ! curl --fail --silent --show-error \
  --get \
  -H "PRIVATE-TOKEN: $code_pat" \
  --data-urlencode "state=opened" \
  --data-urlencode "source_branch=$import_branch" \
  --data-urlencode "target_branch=master" \
  "$code_api_v3_base/projects/$code_project_id/merge_requests" \
  > "$mr_list_response"; then
  fail "could not query internal merge requests"
fi
jq -e '(.list | type == "array") and ((.list | length) <= 1)' "$mr_list_response" >/dev/null \
  || fail "multiple open internal MRs use the same import branch"
if [[ "$(jq '.list | length' "$mr_list_response")" == "1" ]]; then
  merge_request_url="$(jq -er '.list[0].web_url' "$mr_list_response")"
fi

# API 查询可能耗时；任何远端写入前再次确认所选提交仍是实时 master。
if ! fetch_internal_master; then
  fail "could not recheck internal origin/master"
fi
[[ "$(git rev-parse refs/remotes/origin/master)" == "$source_sha" ]] \
  || fail "internal master advanced during import; refusing to push"
[[ -z "$(git status --porcelain --untracked-files=all)" ]] || fail "worktree changed before push"

if [[ "$remote_branch_exists" == "false" ]]; then
  git_credentials="$(printf '%s:%s' "$code_username" "$code_pat" | base64 | tr -d '\n')"
  auth_header="AUTHORIZATION: basic $git_credentials"
  if ! git -c "http.https://code.alibaba-inc.com/.extraheader=$auth_header" \
    push --quiet --no-force "$code_git_url" "HEAD:refs/heads/$import_branch"; then
    fail "could not push the import branch without force"
  fi
  push_performed=true
  remote_branch_state="created"
  printf 'internal import branch created: %s\n' "$import_branch"
else
  printf 'internal import branch already matches: %s\n' "$import_branch"
fi

if [[ -z "$merge_request_url" ]]; then
  mr_payload="$work_dir/mr-payload.json"
  commit_manifest="$(cat "$results_dir/commits.txt")"
  printf -v mr_body 'Imports %s at head `%s`.\n\n- Contributor: `%s`\n- Imported by: `%s`\n- Aone pipeline: %s\n- Internal base: `%s`\n\nCommit mapping (`public SHA internal SHA author subject`):\n\n```text\n%s\n```\n\nThis MR is created for human review. It does not merge automatically and does not run code from the public PR during import.' \
    "$pr_url" "$expected_head_sha" "$contributor" "$trigger_user" "$pipeline_url" "$source_sha" "$commit_manifest"
  jq -n \
    --arg title "[GitHub PR #$pr_number] $pr_title" \
    --arg source_branch "$import_branch" \
    --arg target_branch "master" \
    --arg description "$mr_body" \
    '{title:$title,source_branch:$source_branch,target_branch:$target_branch,description:$description}' \
    > "$mr_payload"
  mr_response="$work_dir/mr-response.json"
  if ! curl --fail --silent --show-error \
    -X POST \
    -H "PRIVATE-TOKEN: $code_pat" \
    -H "Content-Type: application/json" \
    --data-binary "@$mr_payload" \
    "$code_api_v4_base/projects/$code_project_id/merge_requests" \
    > "$mr_response"; then
    fail "import branch was pushed but the internal MR could not be created; rerun to reuse the branch"
  fi
  merge_request_url="$(jq -er '.web_url' "$mr_response")"
fi

audit_status="completed"
write_metadata
printf 'internal MR ready: %s\n' "$merge_request_url"
