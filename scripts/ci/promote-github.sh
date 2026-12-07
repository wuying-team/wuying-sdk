#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/../.." && pwd)"
results_dir="$repo_root/.ci-results/promotion"
mkdir -p "$results_dir"

source_sha="${SOURCE_SHA:-}"
source_branch="${SOURCE_BRANCH:-}"
trigger_mode="${AONE_TRIGGER_MODE:-}"
dry_run="${PROMOTION_DRY_RUN:-true}"
allow_initial_import="${ALLOW_INITIAL_IMPORT:-false}"
github_repository="${GITHUB_REPOSITORY:-}"
pipeline_url="${AONE_PIPELINE_URL:-unknown}"
pipeline_run_id="${AONE_PIPELINE_RUN_ID:-local}"

fail() {
  printf 'promotion error: %s\n' "$*" >&2
  exit 1
}

[[ "$source_sha" =~ ^[0-9a-f]{40}$ ]] || fail "SOURCE_SHA must be a full lowercase Git commit"
[[ "$source_branch" == "master" ]] || fail "only the internal master branch may be promoted"
[[ "$trigger_mode" == "MANUAL" ]] || fail "the promotion pipeline must be started manually"
[[ "$dry_run" == "true" || "$dry_run" == "false" ]] || fail "PROMOTION_DRY_RUN must be true or false"
[[ "$allow_initial_import" == "true" || "$allow_initial_import" == "false" ]] || fail "ALLOW_INITIAL_IMPORT must be true or false"

cd "$repo_root"
actual_sha="$(git rev-parse HEAD)"
[[ "$actual_sha" == "$source_sha" ]] || fail "checked out commit does not match SOURCE_SHA"

# 分支名校验不能代替提交来源校验；显式更新内网 master，避免使用过期引用。
# 浅克隆需补齐历史，否则已合入 master 的旧提交也可能被误判为非祖先。
fetch_args=(--quiet --no-tags)
shallow_repository="$(git rev-parse --is-shallow-repository)"
if [[ "$shallow_repository" == "true" ]]; then
  fetch_args+=(--unshallow)
fi
git fetch "${fetch_args[@]}" origin "refs/heads/master:refs/remotes/origin/master" \
  || fail "could not fetch internal origin/master history"
git merge-base --is-ancestor "$source_sha" refs/remotes/origin/master \
  || fail "SOURCE_SHA is not in internal origin/master history"

source_tree="$(git rev-parse "$source_sha^{tree}")"

work_dir="$(mktemp -d)"
cleanup() {
  rm -rf "$work_dir"
}
trap cleanup EXIT

snapshot_dir="$work_dir/snapshot"
verify_dir="$work_dir/verify"
mkdir -p "$snapshot_dir" "$verify_dir"
git archive "$source_sha" | tar -x -C "$snapshot_dir"

# Re-index the exported snapshot and require the exact same tree object. This detects
# omitted files, mode changes, line-ending conversion and accidental generated files.
git -C "$verify_dir" init -q
cp -a "$snapshot_dir/." "$verify_dir/"
# The source intentionally tracks lock files that package-level .gitignore rules also
# match. Force-add the exported tracked set so a first public root commit cannot omit it.
git -C "$verify_dir" add --force --all
verified_tree="$(git -C "$verify_dir" write-tree)"
[[ "$verified_tree" == "$source_tree" ]] || fail "exported snapshot tree differs from the internal commit"

write_mapping() {
  local public_commit="${1:-}"
  local public_branch="${2:-}"
  local pull_request_url="${3:-}"
  jq -n \
    --arg internalCommit "$source_sha" \
    --arg internalTree "$source_tree" \
    --arg publicCommit "$public_commit" \
    --arg publicBranch "$public_branch" \
    --arg pullRequestUrl "$pull_request_url" \
    --arg pipelineUrl "$pipeline_url" \
    --arg dryRun "$dry_run" \
    '{internalCommit:$internalCommit,internalTree:$internalTree,publicCommit:$publicCommit,publicBranch:$publicBranch,pullRequestUrl:$pullRequestUrl,pipelineUrl:$pipelineUrl,dryRun:($dryRun == "true")}' \
    > "$results_dir/mapping.json"
}

if [[ "$dry_run" == "true" ]]; then
  write_mapping
  printf 'snapshot verified: commit=%s tree=%s\n' "$source_sha" "$source_tree"
  exit 0
fi

[[ "$github_repository" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || fail "GITHUB_REPOSITORY must be owner/repository"
: "${GITHUB_APP_ID:?missing WUYING_GITHUB_APP_ID secret}"
: "${GITHUB_APP_INSTALLATION_ID:?missing WUYING_GITHUB_APP_INSTALLATION_ID secret}"
: "${GITHUB_APP_PRIVATE_KEY:?missing WUYING_GITHUB_APP_PRIVATE_KEY secret}"
command -v curl >/dev/null || fail "curl is required"
command -v jq >/dev/null || fail "jq is required"
command -v openssl >/dev/null || fail "openssl is required"

base64url() {
  openssl base64 -A | tr '+/' '-_' | tr -d '='
}

key_file="$work_dir/github-app.pem"
printf '%s' "$GITHUB_APP_PRIVATE_KEY" > "$key_file"
chmod 600 "$key_file"
grep -q -- 'BEGIN .*PRIVATE KEY' "$key_file" || fail "GitHub App private key is not a PEM value"

now="$(date +%s)"
issued_at="$((now - 60))"
expires_at="$((now + 540))"
header="$(printf '%s' '{"alg":"RS256","typ":"JWT"}' | base64url)"
payload="$(jq -nc --argjson iat "$issued_at" --argjson exp "$expires_at" --arg iss "$GITHUB_APP_ID" '{iat:$iat,exp:$exp,iss:$iss}' | base64url)"
unsigned_token="$header.$payload"
signature="$(printf '%s' "$unsigned_token" | openssl dgst -sha256 -sign "$key_file" | base64url)"
jwt="$unsigned_token.$signature"

api_base="https://api.github.com"
api_version="2022-11-28"
token_response="$work_dir/token.json"
# 即使 App 将来安装到更多仓库，本次 token 也只覆盖目标仓库和晋级所需权限。
# 快照包含 .github/workflows，推送工作流文件必须额外具备 workflows 写权限。
token_request="$(jq -nc --arg repo "${github_repository#*/}" \
  '{repositories:[$repo],permissions:{contents:"write",pull_requests:"write",workflows:"write"}}')"
curl --fail --silent --show-error \
  -X POST \
  -H "Accept: application/vnd.github+json" \
  -H "Authorization: Bearer $jwt" \
  -H "X-GitHub-Api-Version: $api_version" \
  -H "Content-Type: application/json" \
  "$api_base/app/installations/$GITHUB_APP_INSTALLATION_ID/access_tokens" \
  --data "$token_request" \
  > "$token_response"
installation_token="$(jq -er '.token' "$token_response")"
rm -f "$token_response" "$key_file"

# GitHub 文档规定 installation token 用于 Git HTTPS 时以 x-access-token 作为用户名、token 作为密码。
git_credentials="$(printf 'x-access-token:%s' "$installation_token" | openssl base64 -A)"
auth_header="AUTHORIZATION: basic $git_credentials"
public_dir="$work_dir/public"
remote_url="https://github.com/$github_repository.git"
git -c "http.https://github.com/.extraheader=$auth_header" clone --quiet "$remote_url" "$public_dir"
git -C "$public_dir" config user.name "wuying-sdk-promotion[bot]"
git -C "$public_dir" config user.email "wuying-sdk-promotion[bot]@users.noreply.github.com"

default_branch="main"
has_public_main=false
if git -C "$public_dir" show-ref --verify --quiet "refs/remotes/origin/$default_branch"; then
  has_public_main=true
fi
remote_ref_count="$(git -C "$public_dir" for-each-ref --format='%(refname)' refs/remotes/origin | wc -l | tr -d ' ')"
if [[ "$has_public_main" == "false" && "$remote_ref_count" != "0" ]]; then
  fail "public repository has refs but no main branch; refusing to treat it as an empty repository"
fi

short_sha="${source_sha:0:12}"
safe_run_id="$(printf '%s' "$pipeline_run_id" | tr -cd '0-9')"
[[ -n "$safe_run_id" ]] || safe_run_id="manual"
promotion_branch="promote/$short_sha-$safe_run_id"

if [[ "$has_public_main" == "true" ]]; then
  [[ "$allow_initial_import" == "false" ]] || fail "ALLOW_INITIAL_IMPORT must be false after public main exists"
  # main 禁止直推且只经晋级 PR 合并，其 tree 应恒等于上次晋级的内网快照；否则说明有未导入内网的改动，整树快照会把它覆盖。
  # 提交信息由多个 -m 段落组成，Internal-Commit 不是最后一段的 trailer，因此按行匹配而不是用 %(trailers) 解析。
  last_internal="$(git -C "$public_dir" log -1 -E --grep='^Internal-Commit: [0-9a-f]{40}$' --format=%B "origin/$default_branch" \
    | sed -n 's/^Internal-Commit: \([0-9a-f]\{40\}\)$/\1/p')"
  [[ -n "$last_internal" ]] || fail "public main has no promotion record; refusing to overwrite"
  git merge-base --is-ancestor "$last_internal" "$source_sha" \
    || fail "SOURCE_SHA is older than or diverged from the last promoted internal commit"
  [[ "$(git -C "$public_dir" rev-parse "origin/$default_branch^{tree}")" == "$(git rev-parse "$last_internal^{tree}")" ]] \
    || fail "public main contains changes not present in the last promoted internal snapshot; import them into internal master first"
  open_prs="$work_dir/open-promotion-prs.json"
  curl --fail --silent --show-error \
    -H "Accept: application/vnd.github+json" \
    -H "Authorization: Bearer $installation_token" \
    -H "X-GitHub-Api-Version: $api_version" \
    "$api_base/repos/$github_repository/pulls?state=open&base=$default_branch&per_page=100" \
    > "$open_prs"
  if jq -e --arg repo "$github_repository" 'any(.[]; .head.repo.full_name == $repo and (.head.ref | startswith("promote/")))' "$open_prs" >/dev/null; then
    fail "another promotion PR is still open; merge or close it before promoting a newer snapshot"
  fi
  git -C "$public_dir" switch --quiet --create "$promotion_branch" "origin/$default_branch"
  git -C "$public_dir" rm -r -f --ignore-unmatch . >/dev/null
else
  [[ "$allow_initial_import" == "true" ]] || fail "public repository is empty; rerun once with ALLOW_INITIAL_IMPORT=true"
  git -C "$public_dir" symbolic-ref HEAD "refs/heads/$default_branch"
  promotion_branch="$default_branch"
fi

cp -a "$snapshot_dir/." "$public_dir/"
git -C "$public_dir" add --force --all
public_tree="$(git -C "$public_dir" write-tree)"
[[ "$public_tree" == "$source_tree" ]] || fail "public candidate tree differs from the admitted internal tree"

if git -C "$public_dir" diff --cached --quiet; then
  write_mapping "$(git -C "$public_dir" rev-parse HEAD)" "$default_branch" ""
  printf 'public main already contains tree %s; nothing to promote\n' "$source_tree"
  exit 0
fi

git -C "$public_dir" commit --quiet \
  -m "Promote internal snapshot $short_sha" \
  -m "Internal-Commit: $source_sha" \
  -m "Aone-Pipeline: $pipeline_url"
public_commit="$(git -C "$public_dir" rev-parse HEAD)"

git -C "$public_dir" -c "http.https://github.com/.extraheader=$auth_header" \
  push --quiet origin "HEAD:refs/heads/$promotion_branch"

if [[ "$has_public_main" == "false" ]]; then
  write_mapping "$public_commit" "$default_branch" ""
  printf 'initial audited root snapshot imported to %s at %s\n' "$default_branch" "$public_commit"
  exit 0
fi

pr_payload="$work_dir/pr.json"
printf -v pr_body 'Automated promotion of admitted internal commit `%s`.\n\nAone pipeline: %s\n\nThe tree object must remain `%s`. Approve only after all required GitHub checks pass.' \
  "$source_sha" "$pipeline_url" "$source_tree"
jq -n \
  --arg title "Promote internal snapshot $short_sha" \
  --arg head "$promotion_branch" \
  --arg base "$default_branch" \
  --arg body "$pr_body" \
  '{title:$title,head:$head,base:$base,body:$body,maintainer_can_modify:false}' \
  > "$pr_payload"
pr_response="$work_dir/pr-response.json"
curl --fail --silent --show-error \
  -X POST \
  -H "Accept: application/vnd.github+json" \
  -H "Authorization: Bearer $installation_token" \
  -H "X-GitHub-Api-Version: $api_version" \
  "$api_base/repos/$github_repository/pulls" \
  --data-binary "@$pr_payload" \
  > "$pr_response"
pr_url="$(jq -er '.html_url' "$pr_response")"
pr_node_id="$(jq -er '.node_id' "$pr_response")"

# Auto-merge remains blocked until repository rules report all checks and the human
# approval as satisfied. Repository setup must require at least one approving review.
graphql_payload="$work_dir/auto-merge.json"
jq -n \
  --arg query 'mutation($id:ID!){enablePullRequestAutoMerge(input:{pullRequestId:$id,mergeMethod:MERGE}){pullRequest{number}}}' \
  --arg id "$pr_node_id" \
  '{query:$query,variables:{id:$id}}' \
  > "$graphql_payload"
graphql_response="$work_dir/auto-merge-response.json"
curl --fail --silent --show-error \
  -X POST \
  -H "Authorization: Bearer $installation_token" \
  -H "Content-Type: application/json" \
  "$api_base/graphql" \
  --data-binary "@$graphql_payload" \
  > "$graphql_response"
if jq -e '.errors | length > 0' "$graphql_response" >/dev/null 2>&1; then
  jq -r '.errors[].message' "$graphql_response" >&2
  fail "could not enable protected auto-merge"
fi

write_mapping "$public_commit" "$promotion_branch" "$pr_url"
printf 'promotion PR created: %s\n' "$pr_url"
