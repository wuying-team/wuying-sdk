#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/../.." && pwd)"
script_under_test="$repo_root/scripts/ci/import-github-pr.sh"
test_root="$(mktemp -d)"
trap 'rm -rf "$test_root"' EXIT
mkdir -p "$test_root/hooks"
export GIT_CONFIG_COUNT=1
export GIT_CONFIG_KEY_0=core.hooksPath
export GIT_CONFIG_VALUE_0="$test_root/hooks"
passed=0

fail() {
  printf 'import test error: %s\n' "$*" >&2
  exit 1
}

pass() {
  passed=$((passed + 1))
  printf 'ok %d - %s\n' "$passed" "$1"
}

assert_equal() {
  local expected="$1"
  local actual="$2"
  local message="$3"
  [[ "$actual" == "$expected" ]] || fail "$message: expected=$expected actual=$actual"
}

assert_contains() {
  local file="$1"
  local text="$2"
  grep -Fq -- "$text" "$file" || fail "$file does not contain: $text"
}

create_case() {
  local name="$1"
  case_dir="$test_root/$name"
  internal_bare="$case_dir/internal.git"
  public_bare="$case_dir/public.git"
  work="$case_dir/work"
  public_work="$case_dir/public-work"
  responses="$case_dir/responses"
  mock_bin="$case_dir/bin"
  mkdir -p "$work" "$public_work" "$responses" "$mock_bin"

  git init -q --bare "$internal_bare"
  git -C "$internal_bare" symbolic-ref HEAD refs/heads/master
  git -C "$internal_bare" config core.hooksPath "$test_root/hooks"
  git init -q -b master "$work"
  git -C "$work" config user.name "Internal Maintainer"
  git -C "$work" config user.email "internal@example.com"
  printf 'base\n' > "$work/sample.txt"
  printf '/.ci-results/\n/scripts/\n' > "$work/.gitignore"
  git -C "$work" add .gitignore sample.txt
  GIT_AUTHOR_DATE='2024-01-01T00:00:00Z' GIT_COMMITTER_DATE='2024-01-01T00:00:00Z' \
    git -C "$work" commit -q -m 'Internal base'
  git -C "$work" remote add origin "$internal_bare"
  git -C "$work" push -q -u origin master
  source_sha="$(git -C "$work" rev-parse HEAD)"

  git init -q --bare "$public_bare"
  git -C "$public_bare" symbolic-ref HEAD refs/heads/main
  git -C "$public_bare" config core.hooksPath "$test_root/hooks"
  git init -q -b main "$public_work"
  git -C "$public_work" config user.name "Public Maintainer"
  git -C "$public_work" config user.email "public@example.com"
  printf 'base\n' > "$public_work/sample.txt"
  git -C "$public_work" add sample.txt
  GIT_AUTHOR_DATE='2024-01-01T00:00:00Z' GIT_COMMITTER_DATE='2024-01-01T00:00:00Z' \
    git -C "$public_work" commit -q -m 'Public base'
  git -C "$public_work" remote add origin "$public_bare"
  git -C "$public_work" push -q -u origin main
  git -C "$public_work" switch -q -c contribution
  printf 'public change\n' > "$public_work/sample.txt"
  git -C "$public_work" add sample.txt
  GIT_AUTHOR_NAME='External Dev' GIT_AUTHOR_EMAIL='external@example.com' \
    GIT_AUTHOR_DATE='2024-01-02T00:00:00Z' GIT_COMMITTER_DATE='2024-01-02T00:00:00Z' \
    git -C "$public_work" commit -q -m 'Fix public sample'
  pr_head="$(git -C "$public_work" rev-parse HEAD)"
  git -C "$public_work" push -q origin HEAD:refs/pull/123/head

  mkdir -p "$work/scripts/ci"
  cp "$script_under_test" "$work/scripts/ci/import-github-pr.sh"
  cat > "$mock_bin/curl" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
method=GET
url=""
payload=""
private_token_header=""
original_args="$*"
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    -X)
      method="$2"
      shift 2
      ;;
    -H)
      if [[ "$2" == PRIVATE-TOKEN:* ]]; then
        private_token_header="$2"
      fi
      shift 2
      ;;
    --data-binary)
      payload="${2#@}"
      shift 2
      ;;
    http*)
      url="$1"
      shift
      ;;
    *)
      shift
      ;;
  esac
done
case "$url" in
  */repos/wuying-team/wuying-sdk/pulls/123)
    cat "$MOCK_RESPONSE_DIR/pr.json"
    ;;
  */api/v3/projects/ytz%2Fwuying-sdk/merge_requests|*/api/v4/projects/ytz%2Fwuying-sdk/merge_requests)
    [[ "$private_token_header" == "PRIVATE-TOKEN: offline-test-token" ]] || exit 1
    [[ "$original_args" != *private_token=* ]] || exit 1
    if [[ "$method" == "POST" ]]; then
      [[ "$url" == */api/v4/* ]] || exit 1
      cp "$payload" "$MOCK_RESPONSE_DIR/captured-mr.json"
      cat "$MOCK_RESPONSE_DIR/mr-create.json"
    else
      [[ "$url" == */api/v3/* ]] || exit 1
      cat "$MOCK_RESPONSE_DIR/mr-list.json"
    fi
    ;;
  *)
    printf 'unexpected mock URL: %s\n' "$url" >&2
    exit 1
    ;;
esac
MOCK
  chmod +x "$mock_bin/curl"
  printf '{"amount":0,"list":[]}\n' > "$responses/mr-list.json"
  printf '{"web_url":"https://gitlab.test/ytz/wuying-sdk/-/merge_requests/1"}\n' > "$responses/mr-create.json"
  write_pr_metadata "$pr_head" main open
}

write_pr_metadata() {
  local head="$1"
  local base="$2"
  local state="$3"
  jq -n \
    --arg head "$head" \
    --arg base "$base" \
    --arg state "$state" \
    '{state:$state,title:"Fix public sample",html_url:"https://github.com/wuying-team/wuying-sdk/pull/123",user:{login:"external-dev"},base:{ref:$base,repo:{full_name:"wuying-team/wuying-sdk"}},head:{sha:$head,repo:{full_name:"external-dev/wuying-sdk"}}}' \
    > "$responses/pr.json"
}

run_import() {
  (
    cd "$work"
    PATH="$mock_bin:$PATH" \
    MOCK_RESPONSE_DIR="$responses" \
    GITHUB_API_BASE_URL="https://github.test/api/v3" \
    GITHUB_GIT_URL="$public_bare" \
    CODE_API_V3_BASE_URL="https://code.test/api/v3" \
    CODE_API_V4_BASE_URL="https://code.test/api/v4" \
    CODE_GIT_URL="$internal_bare" \
    CODE_PROJECT_ID="ytz%2Fwuying-sdk" \
    GITHUB_PR_NUMBER="123" \
    GITHUB_PR_HEAD_SHA="${PR_HEAD_SHA:-$pr_head}" \
    GITHUB_REPOSITORY="wuying-team/wuying-sdk" \
    SOURCE_SHA="$source_sha" \
    SOURCE_BRANCH="${SOURCE_BRANCH_OVERRIDE:-master}" \
    AONE_TRIGGER_MODE="${TRIGGER_MODE:-MANUAL}" \
    AONE_TRIGGER_USER="maintainer" \
    AONE_PIPELINE_URL="https://aone.test/pipeline/1" \
    AONE_PIPELINE_RUN_ID="1" \
    WUYING_CODE_USERNAME="${CODE_USERNAME_OVERRIDE-code-maintainer}" \
    WUYING_CODE_PAT="${CODE_PAT_OVERRIDE-offline-test-token}" \
      bash scripts/ci/import-github-pr.sh
  )
}

expect_import_failure() {
  local expected="$1"
  local protected_master
  protected_master="$(git -C "$internal_bare" rev-parse master)"
  if run_import > "$case_dir/output.log" 2>&1; then
    fail "import unexpectedly succeeded; expected: $expected"
  fi
  assert_contains "$case_dir/output.log" "$expected"
  assert_equal "$protected_master" "$(git -C "$internal_bare" rev-parse master)" "failed import changed internal master"
  [[ -z "$(git -C "$internal_bare" for-each-ref --format='%(refname)' refs/heads/import/)" ]] \
    || fail "failed import pushed an import branch"
}

reset_local_import() {
  local branch="import/github-pr-123-${pr_head:0:12}"
  git -C "$work" switch -q master
  git -C "$work" branch -D "$branch" >/dev/null
}

assert_master_and_import_refs() {
  assert_equal "$source_sha" "$(git -C "$internal_bare" rev-parse master)" "import pushed internal master"
  local branch="import/github-pr-123-${pr_head:0:12}"
  git -C "$internal_bare" rev-parse --verify "refs/heads/$branch" >/dev/null || fail "import branch was not created"
  assert_equal 2 "$(git -C "$internal_bare" for-each-ref --format='%(refname)' refs/heads | wc -l | tr -d ' ')" "unexpected internal branch writes"
}

test_success_author_and_source() {
  create_case success
  run_import > "$case_dir/output.log"
  assert_master_and_import_refs
  assert_equal "External Dev" "$(git -C "$work" log -1 --format=%an)" "author name was not preserved"
  assert_equal "external@example.com" "$(git -C "$work" log -1 --format=%ae)" "author email was not preserved"
  git -C "$work" log -1 --format=%B > "$case_dir/commit-message.txt"
  assert_contains "$case_dir/commit-message.txt" "(cherry picked from commit $pr_head)"
  assert_contains "$case_dir/output.log" "https://gitlab.test/ytz/wuying-sdk/-/merge_requests/1"
  assert_equal "[GitHub PR #123] Fix public sample" "$(jq -r '.title' "$responses/captured-mr.json")" "MR title"
  assert_equal master "$(jq -r '.target_branch' "$responses/captured-mr.json")" "MR target branch"
  assert_contains "$responses/captured-mr.json" "$pr_head"
  assert_equal completed "$(jq -r '.status' "$work/.ci-results/github-pr-import/metadata.json")" "audit status"
  assert_equal true "$(jq -r '.pushPerformed' "$work/.ci-results/github-pr-import/metadata.json")" "push audit"
  assert_contains "$work/.ci-results/github-pr-import/commits.txt" "$pr_head"
  assert_contains "$work/.ci-results/github-pr-import/diffstat.txt" "sample.txt"
}

test_wrong_head() {
  create_case wrong-head
  PR_HEAD_SHA=0000000000000000000000000000000000000000 expect_import_failure "match the expected head SHA"
}

test_non_main_target() {
  create_case non-main
  write_pr_metadata "$pr_head" develop open
  expect_import_failure "target wuying-team/wuying-sdk:main"
}

test_merge_commit() {
  create_case merge-commit
  git -C "$public_work" switch -q main
  printf 'main advanced\n' > "$public_work/main.txt"
  git -C "$public_work" add main.txt
  git -C "$public_work" commit -q -m 'Advance public main'
  git -C "$public_work" push -q origin main
  git -C "$public_work" switch -q contribution
  git -C "$public_work" merge -q --no-ff main -m 'Merge public main'
  pr_head="$(git -C "$public_work" rev-parse HEAD)"
  git -C "$public_work" push -q origin HEAD:refs/pull/123/head
  write_pr_metadata "$pr_head" main open
  expect_import_failure "merge commits must be rebased"
}

test_sensitive_path() {
  create_case sensitive-path
  mkdir -p "$public_work/.github/workflows"
  printf 'name: untrusted\n' > "$public_work/.github/workflows/untrusted.yml"
  git -C "$public_work" add .github/workflows/untrusted.yml
  git -C "$public_work" commit -q -m 'Change workflow'
  pr_head="$(git -C "$public_work" rev-parse HEAD)"
  git -C "$public_work" push -q origin HEAD:refs/pull/123/head
  write_pr_metadata "$pr_head" main open
  expect_import_failure "protected CI path: .github/workflows/untrusted.yml"
}

test_conflict_does_not_push() {
  create_case conflict
  printf 'internal conflict\n' > "$work/sample.txt"
  git -C "$work" add sample.txt
  git -C "$work" commit -q -m 'Advance internal master'
  git -C "$work" push -q origin master
  source_sha="$(git -C "$work" rev-parse HEAD)"
  expect_import_failure "cherry-pick conflicted; aborting without pushing"
  if git -C "$work" rev-parse --verify -q CHERRY_PICK_HEAD >/dev/null 2>&1; then
    fail "conflict left a cherry-pick in progress"
  fi
}

test_idempotent_rerun() {
  create_case idempotent
  run_import > "$case_dir/first-output.log"
  assert_master_and_import_refs
  local branch="import/github-pr-123-${pr_head:0:12}"
  local first_tip
  first_tip="$(git -C "$internal_bare" rev-parse "$branch")"
  printf '{"amount":1,"list":[{"web_url":"https://gitlab.test/ytz/wuying-sdk/-/merge_requests/1"}]}\n' > "$responses/mr-list.json"
  reset_local_import
  rm -f "$responses/captured-mr.json"
  run_import > "$case_dir/second-output.log"
  assert_equal "$first_tip" "$(git -C "$internal_bare" rev-parse "$branch")" "rerun rewrote the import branch"
  assert_equal "$source_sha" "$(git -C "$internal_bare" rev-parse master)" "rerun pushed internal master"
  [[ ! -e "$responses/captured-mr.json" ]] || fail "rerun created a duplicate MR"
  assert_equal false "$(jq -r '.pushPerformed' "$work/.ci-results/github-pr-import/metadata.json")" "rerun push audit"
  assert_equal existing-identical "$(jq -r '.remoteBranchState' "$work/.ci-results/github-pr-import/metadata.json")" "rerun branch state"
  assert_contains "$case_dir/second-output.log" "internal import branch already matches"
}

test_non_manual_trigger() {
  create_case non-manual
  TRIGGER_MODE=API expect_import_failure "must be started manually"
}

test_non_master_checkout() {
  create_case non-master
  SOURCE_BRANCH_OVERRIDE=main expect_import_failure "only an internal master commit"
}

test_missing_code_username() {
  create_case missing-username
  CODE_USERNAME_OVERRIDE="" expect_import_failure "missing WUYING_CODE_USERNAME secret"
}

test_missing_code_pat() {
  create_case missing-pat
  CODE_PAT_OVERRIDE="" expect_import_failure "missing WUYING_CODE_PAT secret"
}

test_success_author_and_source
pass "successful import preserves author and -x source without pushing master"
test_wrong_head
pass "wrong expected head is rejected"
test_non_main_target
pass "non-main target is rejected"
test_merge_commit
pass "merge commit history is rejected"
test_sensitive_path
pass "protected CI path is rejected"
test_conflict_does_not_push
pass "conflict aborts without pushing"
test_idempotent_rerun
pass "identical rerun reuses branch and MR"
test_non_manual_trigger
pass "non-manual trigger is rejected"
test_non_master_checkout
pass "non-master checkout is rejected"
test_missing_code_username
pass "missing Code username prevents remote writes"
test_missing_code_pat
pass "missing Code PAT prevents remote writes"
printf '1..%d\n' "$passed"
