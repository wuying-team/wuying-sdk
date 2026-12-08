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
    if [[ "${PR_CLOSED_AFTER_LIST:-false}" == true && -f "$MOCK_RESPONSE_DIR/list-read" ]]; then
      jq '.state = "closed"' "$MOCK_RESPONSE_DIR/pr.json"
    else
      cat "$MOCK_RESPONSE_DIR/pr.json"
    fi
    ;;
  */api/v3/projects/ytz%2Fwuying-sdk/merge_requests|*/api/v4/projects/ytz%2Fwuying-sdk/merge_requests)
    [[ "$private_token_header" == "PRIVATE-TOKEN: offline-test-token" ]] || exit 1
    [[ "$original_args" != *private_token=* ]] || exit 1
    if [[ "${MOCK_RACE_STAGE:-}" == "$method" ]]; then
      git -C "$MOCK_RACE_REPO" update-ref "$MOCK_RACE_REF" "$MOCK_RACE_SHA"
    fi
    if [[ "$method" == GET ]]; then : > "$MOCK_RESPONSE_DIR/list-read"; fi
    if [[ "$method" == "POST" ]]; then
      [[ "$url" == */api/v4/* ]] || exit 1
      cp "$payload" "$MOCK_RESPONSE_DIR/captured-mr.json"
      jq --slurpfile response "$MOCK_RESPONSE_DIR/mr-create.json" \
        '{amount:1,list:[(. + $response[0] + {state:"opened"})]}' "$payload" > "$MOCK_RESPONSE_DIR/mr-list.json"
      [[ "${MR_TIMEOUT:-false}" != true ]] || exit 28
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
    EXPECTED_SOURCE_SHA="${EXPECTED_SOURCE_OVERRIDE-$source_sha}" \
    AGENT_TASK_APPROVED="${AGENT_APPROVED_OVERRIDE:-false}" \
    EXECUTE_IMPORT="${EXECUTE_OVERRIDE:-true}" \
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
  assert_equal "$source_sha" "$(git -C "$work" rev-parse HEAD)" "可信检出被候选改写"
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
  local branch="import/github-pr-123-${pr_head:0:12}"
  assert_equal "$source_sha" "$(git -C "$work" rev-parse HEAD)" "可信检出被候选改写"
  assert_equal "External Dev" "$(git -C "$internal_bare" log -1 "$branch" --format=%an)" "author name was not preserved"
  assert_equal "external@example.com" "$(git -C "$internal_bare" log -1 "$branch" --format=%ae)" "author email was not preserved"
  git -C "$internal_bare" log -1 "$branch" --format=%B > "$case_dir/commit-message.txt"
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
  TRIGGER_MODE=API expect_import_failure "仅允许人工或已授权 Agent 任务"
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

test_agent_preflight_and_authorization() {
  create_case agent-preflight
  TRIGGER_MODE=AGENT AGENT_APPROVED_OVERRIDE=true EXECUTE_OVERRIDE=false CODE_USERNAME_OVERRIDE='' CODE_PAT_OVERRIDE='' run_import > "$case_dir/output.log"
  assert_equal "$source_sha" "$(git -C "$work" rev-parse HEAD)" "预演改写可信检出"
  assert_equal preflight-passed "$(jq -r '.status' "$work/.ci-results/github-pr-import/metadata.json")" "预演状态"
  assert_equal true "$(jq -r '.agentTaskApproved' "$work/.ci-results/github-pr-import/metadata.json")" "授权审计"
  [[ ! -e "$responses/captured-mr.json" ]] || fail "预演创建了 MR"
  [[ -z "$(git -C "$internal_bare" for-each-ref --format='%(refname)' refs/heads/import/)" ]] || fail "预演推送了分支"
  TRIGGER_MODE=AGENT expect_import_failure "Agent 缺少任务授权"
  TRIGGER_MODE=AGENT AGENT_APPROVED_OVERRIDE=1 expect_import_failure "任务授权必须为布尔值"
  TRIGGER_MODE=AGENT AGENT_APPROVED_OVERRIDE=true EXPECTED_SOURCE_OVERRIDE='' expect_import_failure "固定来源不匹配"
  TRIGGER_MODE=AGENT AGENT_APPROVED_OVERRIDE=true EXPECTED_SOURCE_OVERRIDE=0000000000000000000000000000000000000000 expect_import_failure "固定来源不匹配"
}

test_agent_execute_and_timeout_readback() {
  create_case agent-execute
  export MR_TIMEOUT=true
  TRIGGER_MODE=AGENT AGENT_APPROVED_OVERRIDE=true run_import > "$case_dir/output.log"
  unset MR_TIMEOUT
  assert_master_and_import_refs
  assert_equal completed "$(jq -r '.status' "$work/.ci-results/github-pr-import/metadata.json")" "超时后精确回读"
  [[ -f "$responses/captured-mr.json" ]] || fail "授权执行没有创建申请"
  [[ "$(jq -r '.triggerMode' "$work/.ci-results/github-pr-import/metadata.json")" == AGENT ]] || fail "真实触发方式被改写"
  ! grep -Fq 'offline-test-token' "$work/.ci-results/github-pr-import/metadata.json" || fail "审计泄漏凭据"
}

test_sources_change_before_writes() {
  create_case master-race
  local changed_master
  changed_master="$(printf '并发推进 master\n' | git -C "$internal_bare" -c user.name=Test -c user.email=test@example.com commit-tree "$source_sha^{tree}" -p "$source_sha")"
  if MOCK_RACE_STAGE=GET MOCK_RACE_REPO="$internal_bare" MOCK_RACE_REF=refs/heads/master MOCK_RACE_SHA="$changed_master" run_import > "$case_dir/output.log" 2>&1; then
    fail "master 并发变化后仍执行导入"
  fi
  assert_contains "$case_dir/output.log" "internal master advanced during import"
  assert_equal "$changed_master" "$(git -C "$internal_bare" rev-parse master)" "导入覆盖了并发 master"
  [[ -z "$(git -C "$internal_bare" for-each-ref --format='%(refname)' refs/heads/import/)" ]] || fail "master 变化后仍写入分支"
  [[ ! -e "$responses/captured-mr.json" ]] || fail "master 变化后仍创建 MR"

  create_case public-pr-race
  PR_CLOSED_AFTER_LIST=true expect_import_failure "公开申请已变化"
  [[ ! -e "$responses/captured-mr.json" ]] || fail "公开申请变化后仍创建 MR"
}

test_import_branch_changes_during_request() {
  local stage branch
  for stage in GET POST; do
    create_case "branch-race-$stage"
    branch="import/github-pr-123-${pr_head:0:12}"
    if [[ "$stage" == GET ]]; then
      run_import > "$case_dir/first-output.log"
      printf '{"amount":0,"list":[]}\n' > "$responses/mr-list.json"
      rm -f "$responses/captured-mr.json"
    fi
    if MOCK_RACE_STAGE="$stage" MOCK_RACE_REPO="$internal_bare" MOCK_RACE_REF="refs/heads/$branch" MOCK_RACE_SHA="$source_sha" run_import > "$case_dir/output.log" 2>&1; then
      fail "导入分支在 $stage 并发变化后仍报告完成"
    fi
    assert_contains "$case_dir/output.log" "导入分支已变化"
    assert_equal "$source_sha" "$(git -C "$internal_bare" rev-parse master)" "导入改写 master"
    assert_equal "$source_sha" "$(git -C "$internal_bare" rev-parse "$branch")" "导入覆盖了并发分支"
    assert_equal failed "$(jq -r '.status' "$work/.ci-results/github-pr-import/metadata.json")" "部分成功未保留失败审计"
    if [[ "$stage" == GET ]]; then
      [[ ! -e "$responses/captured-mr.json" ]] || fail "已变化的复用分支仍创建 MR"
    else
      [[ -e "$responses/captured-mr.json" ]] || fail "测试未覆盖 MR 创建后分支变化"
      assert_equal 1 "$(jq '.amount' "$responses/mr-list.json")" "部分成功重复创建 MR"
    fi
  done
}

test_detached_checkout_without_local_master() {
  create_case detached
  git -C "$work" switch -q --detach "$source_sha"
  git -C "$work" branch -d master >/dev/null
  TRIGGER_MODE=AGENT AGENT_APPROVED_OVERRIDE=true EXECUTE_OVERRIDE=false run_import > "$case_dir/preflight.log"
  TRIGGER_MODE=AGENT AGENT_APPROVED_OVERRIDE=true run_import > "$case_dir/output.log"
  assert_master_and_import_refs
  assert_equal "$source_sha" "$(git -C "$work" rev-parse HEAD)" "detached 可信检出被改写"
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
test_agent_preflight_and_authorization
pass "Agent 预演无写身份且授权和来源必须精确"
test_agent_execute_and_timeout_readback
pass "Agent 执行保留真实身份，创建超时先回读，不重复写入"
test_detached_checkout_without_local_master
pass "detached 检出无本地 master 时仍使用实时可信基线"
test_sources_change_before_writes
pass "master 或公开 PR 在写入前变化时停止且不覆盖"
test_import_branch_changes_during_request
pass "复用及新建分支在申请阶段并发变化时停止并保留部分成功审计"
printf '1..%d\n' "$passed"
