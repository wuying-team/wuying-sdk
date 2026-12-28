#!/usr/bin/env bash
set +x
set -euo pipefail

export -n GITHUB_APP_ID GITHUB_APP_INSTALLATION_ID GITHUB_APP_PRIVATE_KEY
export -n unsigned_token signature api_token auth_header
repo_root="$(cd "$(dirname "$0")/../.." && pwd)"
results_dir="$repo_root/.ci-results/promotion"
mkdir -p "$results_dir"

source_sha="${SOURCE_SHA:-}"
source_branch="${SOURCE_BRANCH:-}"
trigger_mode="${AONE_TRIGGER_MODE:-}"
execute_promotion="${EXECUTE_PROMOTION:-false}"
dry_run=true
[[ "$execute_promotion" != true ]] || dry_run=false
agent_approved="${AGENT_TASK_APPROVED:-false}"
expected_source_sha="${EXPECTED_SOURCE_SHA:-}"
enable_auto_merge="${ENABLE_AUTO_MERGE:-false}"
phase=validating
public_commit=""
promotion_branch=""
pr_url=""
public_base=""
internal_tree=""
public_tree=""
workflows_changed=false
projection_policy_sha256=""
excluded_path_count="0"
excluded_file_count="0"
work_dir=""
allow_initial_import="${ALLOW_INITIAL_IMPORT:-false}"
github_repository="${GITHUB_REPOSITORY:-}"
pipeline_url="${AONE_PIPELINE_URL:-unknown}"
pipeline_run_id="${AONE_PIPELINE_RUN_ID:-local}"
promotion_backend="${PROMOTION_BACKEND:-legacy}"
promotion_actor="${PROMOTION_ACTOR:-}"

fail() {
  printf 'promotion error: %s\n' "$*" >&2
  exit 1
}

write_mapping() {
  jq -n --arg internalCommit "$source_sha" --arg internalTree "$internal_tree" \
    --arg publicTree "$public_tree" --arg projectionPolicySha256 "$projection_policy_sha256" \
    --argjson excludedPathCount "$excluded_path_count" --argjson excludedFileCount "$excluded_file_count" \
    --arg publicCommit "$public_commit" --arg publicBranch "$promotion_branch" \
    --arg pullRequestUrl "$pr_url" --arg pipelineUrl "$pipeline_url" --arg dryRun "$dry_run" \
    --arg triggerMode "$trigger_mode" --arg agentApproved "$agent_approved" \
    --arg expectedSourceSha "$expected_source_sha" --arg status "$phase" \
    --arg publicBase "$public_base" --arg runId "$pipeline_run_id" --argjson workflowsChanged "$workflows_changed" \
    '{schemaVersion:2,internalCommit:$internalCommit,internalTree:$internalTree,publicTree:$publicTree,workflowsChanged:$workflowsChanged,projectionPolicySha256:$projectionPolicySha256,excludedPathCount:$excludedPathCount,excludedFileCount:$excludedFileCount,publicCommit:$publicCommit,publicBranch:$publicBranch,pullRequestUrl:$pullRequestUrl,pipelineUrl:$pipelineUrl,dryRun:($dryRun == "true"),triggerMode:$triggerMode,agentTaskApproved:($agentApproved == "true"),expectedSourceSha:$expectedSourceSha,status:$status,publicBase:$publicBase,runId:$runId}' \
    > "$results_dir/mapping.json"
}
cleanup() {
  local result=$?
  trap - EXIT
  if [[ "$result" != 0 ]]; then phase="failed-$phase"; fi
  write_mapping || true
  [[ -z "$work_dir" ]] || rm -rf "$work_dir"
  exit "$result"
}
trap cleanup EXIT

[[ "$source_sha" =~ ^[0-9a-f]{40}$ ]] || fail "SOURCE_SHA must be a full lowercase Git commit"
[[ "$source_branch" == "master" ]] || fail "only the internal master branch may be promoted"
[[ "$agent_approved" == false ]] || fail "Certification 晋级不接受 Agent 授权"
[[ "$trigger_mode" == USED ]] || fail "仅允许 Certification 通过 use-pipeline 主动调用"
[[ "$execute_promotion" == true || "$execute_promotion" == false ]] || fail "EXECUTE_PROMOTION 必须为布尔值"
[[ "$enable_auto_merge" == true || "$enable_auto_merge" == false ]] || fail "ENABLE_AUTO_MERGE 必须为布尔值"
[[ "$expected_source_sha" =~ ^[0-9a-f]{40}$ && "$expected_source_sha" != 0000000000000000000000000000000000000000 && "$expected_source_sha" == "$source_sha" ]] || fail "固定来源不匹配"
[[ "$pipeline_run_id" =~ ^[1-9][0-9]*$ ]] || fail "运行编号非法"
[[ "$allow_initial_import" == "true" || "$allow_initial_import" == "false" ]] || fail "ALLOW_INITIAL_IMPORT must be true or false"

cd "$repo_root"
actual_sha="$(git rev-parse HEAD)"
[[ "$actual_sha" == "$source_sha" ]] || fail "checked out commit does not match SOURCE_SHA"

# Trust only the reviewed project adapter, never a repo or actor supplied by a run parameter.
binding="$(python3 -B scripts/ci/promotion_recovery.py)" || fail "晋级仓库绑定无效"
IFS=' ' read -r bound_source bound_target shared_actor maintenance_actor <<< "$binding"
[[ -n "$bound_source" && -n "$bound_target" && "$github_repository" == "$bound_target" ]] || fail "公开目标仓库不匹配"
[[ "$pipeline_url" =~ ^"https://code.alibaba-inc.com/$bound_source/ci/pipelines/"[1-9][0-9]*/runs/"$pipeline_run_id"$ ]] || fail "运行来源链接不匹配"
case "$promotion_backend" in
  legacy) promotion_actor="${promotion_actor:-$maintenance_actor}" ;;
  github) [[ -n "$promotion_actor" ]] || fail "github 后端必须显式配置 PROMOTION_ACTOR" ;;
  *) fail "unknown promotion backend" ;;
esac
[[ -n "$promotion_actor" && ( "$promotion_actor" == "$shared_actor" || "$promotion_actor" == "$maintenance_actor" ) ]] \
  || fail "PROMOTION_ACTOR 不在允许的晋级 Bot 名单中"
if [[ "$promotion_backend" == github || -n "${AONE_SOURCE_REPOSITORY+x}" ]]; then
  [[ "${AONE_SOURCE_REPOSITORY:-}" == "$bound_source" ]] || fail "AONE_SOURCE_REPOSITORY 与内网仓库不匹配"
fi

if [[ "$dry_run" == false ]]; then
  [[ "${GITHUB_APP_ID:-}" =~ ^[1-9][0-9]*$ && "${GITHUB_APP_INSTALLATION_ID:-}" =~ ^[1-9][0-9]*$ && -n "${GITHUB_APP_PRIVATE_KEY:-}" ]] \
    || fail "所选 GitHub App 凭据缺失或无效"
  if [[ "$promotion_backend" == github ]]; then
    export GITHUB_APP_ID GITHUB_APP_INSTALLATION_ID GITHUB_APP_PRIVATE_KEY
    exec python3 "$repo_root/scripts/ci/recover_github_promotion.py" transport-ci --run-url "$AONE_PIPELINE_URL"
  fi
fi

# 只读操作有界重试；推送和建 PR 精确回读且不重放。auto-merge 仅在
# 权威回读明确确认未生效且对象未变化时重放相同幂等请求。
readonly_fetch() {
  local label="$1" directory="$2" attempt
  shift 2
  for attempt in 1 2 3; do
    printf '%s：只读拉取（%s/3）\n' "$label" "$attempt" >&2
    if git -C "$directory" -c http.lowSpeedLimit=1 -c http.lowSpeedTime=60 \
      -c "http.https://github.com/.extraheader=" fetch "$@"; then
      return 0
    fi
    [[ "$attempt" == 3 ]] || sleep 5
  done
  return 1
}

github_git() {
  GIT_AUTH_HEADER="$auth_header" git --config-env=http.https://github.com/.extraheader=GIT_AUTH_HEADER "$@"
}

readonly_remote_sha() {
  local label="$1" directory="$2" ref="$3" attempt output
  for attempt in 1 2 3; do
    printf '%s：只读远端回读（%s/3）\n' "$label" "$attempt" >&2
    if output="$(github_git -C "$directory" -c http.lowSpeedLimit=1 -c http.lowSpeedTime=60 \
      ls-remote origin "$ref")"; then
      printf '%s\n' "$output" | awk 'NR == 1 {print $1}'
      return 0
    fi
    [[ "$attempt" == 3 ]] || sleep 5
  done
  return 1
}

# 分支名校验不能代替提交来源校验；显式更新内网 master，避免使用过期引用。
# 浅克隆需补齐历史，否则已合入 master 的旧提交也可能被误判为非祖先。
phase=internal-fetch
fetch_args=(--quiet --no-tags)
shallow_repository="$(git rev-parse --is-shallow-repository)"
if [[ "$shallow_repository" == "true" ]]; then
  fetch_args+=(--unshallow)
fi
readonly_fetch "内网 master" "$repo_root" "${fetch_args[@]}" origin "refs/heads/master:refs/remotes/origin/master" \
  || fail "内网 master 拉取失败，已停止；未跳过来源核验"
[[ "$(git rev-parse refs/remotes/origin/master)" == "$source_sha" ]] \
  || fail "SOURCE_SHA is not the current internal origin/master tip"

work_dir="$(mktemp -d)"
snapshot_dir="$work_dir/snapshot"
projection_json="$work_dir/projection.json"
python3 scripts/ci/public_projection.py --repo "$repo_root" --source "$source_sha" \
  --policy "$source_sha" --output "$snapshot_dir" > "$projection_json" \
  || fail "公开投影生成失败"
internal_tree="$(jq -er '.internalTree' "$projection_json")"
public_tree="$(jq -er '.publicTree' "$projection_json")"
projection_policy_sha256="$(jq -er '.projectionPolicySha256' "$projection_json")"
excluded_path_count="$(jq -er '.excludedPathCount' "$projection_json")"
excluded_file_count="$(jq -er '.excludedFileCount' "$projection_json")"
[[ "$internal_tree" == "$(git rev-parse "$source_sha^{tree}")" ]] || fail "投影审计的内网 tree 不匹配"

public_dir="$work_dir/public"
remote_url="https://github.com/$github_repository.git"

github_api() {
  printf '%s\n' "Authorization: Bearer $api_token" 'Accept: application/vnd.github+json' \
    'X-GitHub-Api-Version: 2022-11-28' 'Content-Type: application/json' \
    | curl -q --silent --show-error -H @- "$@"
}

readonly_api_json() {
  local label="$1" output="$2" url="$3" attempt delay
  for attempt in 1 2 3 4; do
    printf '%s：只读 API 回读（%s/4）\n' "$label" "$attempt" >&2
    if github_api --fail "$url" > "$output"; then
      return 0
    fi
    # 失败时补一次只读诊断请求输出错误响应（限流或权限原因），不改变状态。
    github_api "$url" >&2 || true
    [[ "$attempt" == 4 ]] && break
    # 限流需要分钟级退避，固定 5 秒重试无法恢复；上限 120 秒保持有界。
    delay=5
    if [[ "$attempt" == 2 ]]; then delay=20; fi
    if [[ "$attempt" -ge 3 ]]; then delay=60; fi
    sleep "$delay"
  done
  return 1
}

# 仅获取 main 的完整历史，不拉取 docs-site、其他分支或标签；保留审计记录追溯。
# 在空的隔离仓库中 fetch 可复用部分对象，失败不触碰公开分支或可信检出。
phase=public-fetch
write_mapping
git -C "$work_dir" init --quiet "$public_dir"
git -C "$public_dir" remote add origin "$remote_url"
readonly_fetch "公开 main" "$public_dir" --quiet --no-tags origin "refs/heads/main:refs/remotes/origin/main" \
  || fail "公开 main 拉取失败，已停止；未写入远端"
git -C "$public_dir" config user.name "$promotion_actor"
git -C "$public_dir" config user.email "$promotion_actor@users.noreply.github.com"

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
if [[ "$promotion_actor" == "$shared_actor" ]]; then
  promotion_branch="promote/pending-$safe_run_id"
fi

if [[ "$has_public_main" == "true" ]]; then
  [[ "$allow_initial_import" == "false" ]] || fail "常规晋级禁止首次导入旁路"
  public_base="$(git -C "$public_dir" rev-parse origin/main)"
  # main 禁止直推且只经晋级 PR 合并，其 tree 应恒等于上次晋级内网提交在当时策略下的公开投影。
  # 排除策略变更由新投影表达；重建上一投影必须用当时策略，否则会把策略演进误判为公开侧外部变更。
  # 提交信息由多个 -m 段落组成，Internal-Commit 不是最后一段的 trailer，因此按行匹配而不是用 %(trailers) 解析。
  last_internal="$(git -C "$public_dir" log -1 -E --grep='^Internal-Commit: [0-9a-f]{40}$' --format=%B "origin/$default_branch" \
    | sed -n 's/^Internal-Commit: \([0-9a-f]\{40\}\)$/\1/p')"
  [[ -n "$last_internal" ]] || fail "public main has no promotion record; refusing to overwrite"
  git merge-base --is-ancestor "$last_internal" "$source_sha" \
    || fail "SOURCE_SHA is older than or diverged from the last promoted internal commit"
  python3 -B scripts/ci/promotion_recovery.py "$last_internal" "$source_sha" \
    || fail "发布申请与本次晋级来源不匹配，停止公开"
  previous_projection="$work_dir/previous-projection.json"
  python3 scripts/ci/public_projection.py --repo "$repo_root" --source "$last_internal" \
    --policy "$last_internal" > "$previous_projection" || fail "无法重建上一公开投影"
  public_base_tree="$(git -C "$public_dir" rev-parse "$public_base^{tree}")"
  [[ "$public_base_tree" == "$(jq -er '.publicTree' "$previous_projection")" ]] \
    || fail "public main contains changes not present in the last projected internal snapshot; import or clean them first"
  git -C "$public_dir" switch --quiet --create "$promotion_branch" "origin/$default_branch"
  git -C "$public_dir" rm -r -f --ignore-unmatch . >/dev/null
else
  fail "公开 main 不存在；常规晋级禁止再次首次迁移"
fi

cp -a "$snapshot_dir/." "$public_dir/"
git -C "$public_dir" add --force --all
candidate_tree="$(git -C "$public_dir" write-tree)"
[[ "$candidate_tree" == "$public_tree" ]] || fail "public candidate tree differs from the admitted public projection"

phase=workflow-check
GIT_ICASE_PATHSPECS=0 git -C "$public_dir" diff --quiet --no-renames --no-ext-diff --ignore-submodules=none \
  "$public_base_tree" "$candidate_tree" -- .github/workflows/ || {
  [[ $? == 1 ]] || fail "无法核验公开 main 与候选树的 .github/workflows/ 差异，停止晋级"
  workflows_changed=true
}

if [[ "$candidate_tree" == "$public_base_tree" ]]; then
  public_commit="$(git -C "$public_dir" rev-parse HEAD)"
  phase=already-current
  promotion_branch="$default_branch"
  write_mapping
  printf 'public main already contains projected tree %s; nothing to promote\n' "$public_tree"
  exit 0
fi

commit_time="$(git show -s --format=%ct "$source_sha")"
GIT_AUTHOR_DATE="@$commit_time +0000" GIT_COMMITTER_DATE="@$commit_time +0000" git -C "$public_dir" -c core.hooksPath=/dev/null commit --quiet \
  -m "Promote internal snapshot $short_sha" \
  -m "Internal-Commit: $source_sha" \
  -m "Internal-Tree: $internal_tree" \
  -m "Public-Tree: $public_tree" \
  -m "Projection-Policy: sha256:$projection_policy_sha256" \
  -m "Aone-Pipeline: $pipeline_url"
public_commit="$(git -C "$public_dir" rev-parse HEAD)"
if [[ "$promotion_actor" == "$shared_actor" ]]; then
  promotion_branch="promote/$public_commit"
  git -C "$public_dir" branch --move "$promotion_branch"
fi
# Only the legacy writer reaches this point. Never mint its token during preflight.
if [[ "$dry_run" == false ]]; then
  phase=app-token
  write_mapping
  base64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }
  now="$(date +%s)"
  header="$(printf '%s' '{"alg":"RS256","typ":"JWT"}' | base64url)"
  payload="$(jq -nc --argjson iat "$((now - 60))" --argjson exp "$((now + 540))" --arg iss "$GITHUB_APP_ID" '{iat:$iat,exp:$exp,iss:$iss}' | base64url)"
  unsigned_token="$header.$payload"
  signature="$(printf '%s' "$unsigned_token" | openssl dgst -sha256 -sign <(printf '%s' "$GITHUB_APP_PRIVATE_KEY") | base64url)"
  unset GITHUB_APP_PRIVATE_KEY
  api_base="https://api.github.com"
  api_token="$unsigned_token.$signature"
  unset unsigned_token signature
  token_permissions='{"contents":"write","pull_requests":"write"}'
  if [[ "$workflows_changed" == true ]]; then
    phase=workflow-check
    # A registration change is not an installation grant. Check the exact repo before minting.
    installation="$(github_api --fail --max-time 30 -X GET "$api_base/repos/$github_repository/installation" 2>&1)" \
      || fail "无法读取目标仓的 App 安装，请核对连接与 Workflows 组织批准状态"
    jq -Rse --arg owner "${github_repository%/*}" --arg actor "$promotion_actor" \
      --arg installation "$GITHUB_APP_INSTALLATION_ID" --arg appId "$GITHUB_APP_ID" \
      'fromjson? | select(type == "object") |
        has("suspended_at") and .suspended_at == null and .suspended_by == null and
        .account.type == "Organization" and .account.login == $owner and
        (.id | type == "number" and tostring == $installation) and
        (.app_id | type == "number" and tostring == $appId) and
        (.app_slug + "[bot]") == $actor and .permissions.workflows == "write"' <<< "$installation" >/dev/null \
      || fail "无法确认目标仓库的安装身份、启用状态或 Workflows 写权限；请核对安装并由 wuying-team 组织批准 Workflows 写权限后重试"
    token_permissions='{"contents":"write","pull_requests":"write","workflows":"write"}'
    phase=app-token
  fi
  token_request="$(jq -nc --arg repo "${github_repository#*/}" --argjson permissions "$token_permissions" \
    '{repositories:[$repo],permissions:$permissions}')"
  api_token="$(github_api --fail -X POST "$api_base/app/installations/$GITHUB_APP_INSTALLATION_ID/access_tokens" \
    --data "$token_request" | jq -Rser 'fromjson? | .token? | select(type == "string" and length > 0)')" \
    || fail "无法取得 GitHub App 安装令牌"
  auth_header="AUTHORIZATION: basic $(printf 'x-access-token:%s' "$api_token" | openssl base64 -A)"
  open_prs="$work_dir/open-promotion-prs.json"
  readonly_api_json "开放晋级 PR" "$open_prs" \
    "$api_base/repos/$github_repository/pulls?state=open&base=$default_branch&per_page=100" \
    || fail "开放晋级 PR 无法完整回读，停止"
  [[ "$(jq length "$open_prs")" -lt 100 ]] || fail "开放申请分页无法完整证明，停止"
  if jq -e --arg repo "$github_repository" --arg branch "$promotion_branch" 'any(.[]; .head.repo.full_name == $repo and (.head.ref | startswith("promote/")) and .head.ref != $branch)' "$open_prs" >/dev/null; then
    fail "another promotion PR is still open; merge or close it before promoting a newer snapshot"
  fi
fi

phase=candidate-verified
write_mapping
if [[ "$dry_run" == true ]]; then
  phase=preflight-passed
  if [[ "$workflows_changed" == true ]]; then
    printf '检测到 .github/workflows/ 变更，实际晋级需要 Workflows 写权限；无凭据预检未核实授权，需由 wuying-team 组织批准。\n'
  fi
  printf '来源、公开投影及公开基线预检通过；没有取得写令牌或写入远端。\n'
  exit 0
fi

check_base() {
  local actual
  actual="$(readonly_remote_sha "公开 main" "$public_dir" refs/heads/main)" \
    || fail "公开 main 回读失败，停止写入"
  [[ "$actual" == "$public_base" ]] || fail "公开 main 已变化，停止写入"
}
check_base
remote_tip="$(readonly_remote_sha "候选分支" "$public_dir" "refs/heads/$promotion_branch")" \
  || fail "候选分支回读失败，停止写入"
if [[ -n "$remote_tip" ]]; then
  [[ "$remote_tip" == "$public_commit" ]] || fail "同名分支的来源、运行或内容不一致"
else
  phase=branch-requested
  write_mapping
  github_git -C "$public_dir" push --quiet --no-force origin "HEAD:refs/heads/$promotion_branch" || true
  confirmed_tip="$(readonly_remote_sha "候选分支写入确认" "$public_dir" "refs/heads/$promotion_branch")" \
    || fail "分支写入状态无法回读；禁止重试"
  [[ "$confirmed_tip" == "$public_commit" ]] || fail "分支写入未确认；禁止重试"
fi
phase=branch-confirmed
write_mapping

pr_payload="$work_dir/pr.json"
printf -v pr_body 'Automated promotion of admitted internal commit `%s`.\n\nAone pipeline: %s\n\nInternal tree: `%s`\n\nProjected public tree: `%s`\n\nProjection policy: `sha256:%s`. GitHub merges this PR only after every required machine check passes.' \
  "$source_sha" "$pipeline_url" "$internal_tree" "$public_tree" "$projection_policy_sha256"
jq -n \
  --arg title "Promote internal snapshot $short_sha" \
  --arg head "$promotion_branch" \
  --arg base "$default_branch" \
  --arg body "$pr_body" \
  '{title:$title,head:$head,base:$base,body:$body,maintainer_can_modify:false}' \
  > "$pr_payload"
pr_response="$work_dir/pr-response.json"
read_pr() {
  readonly_api_json "精确晋级 PR" "$work_dir/exact-prs.json" \
    "$api_base/repos/$github_repository/pulls?state=all&head=${github_repository%/*}:$promotion_branch&base=main&per_page=100" \
    || fail "精确晋级 PR 无法权威回读；禁止重放写操作"
  jq -e 'length <= 1' "$work_dir/exact-prs.json" >/dev/null || fail "同一来源存在多个申请"
}
check_base
read_pr
if [[ "$(jq length "$work_dir/exact-prs.json")" == 0 ]]; then
  phase=pr-requested
  write_mapping
  github_api --fail -X POST "$api_base/repos/$github_repository/pulls" --data-binary "@$pr_payload" > "$pr_response" || true
  read_pr
fi
validate_pr() {
  jq -e --arg repo "$github_repository" --arg branch "$promotion_branch" --arg sha "$public_commit" \
    --arg base "$public_base" --arg body "$pr_body" --arg state "${1:-open}" --arg actor "$promotion_actor" \
    'length == 1 and (.[0] | .state == $state and .user.type == "Bot" and .user.login == $actor and .head.repo.full_name == $repo and .head.ref == $branch and .head.sha == $sha and .base.repo.full_name == $repo and .base.ref == "main" and ($state == "closed" or .base.sha == $base) and .body == $body)' \
    "$work_dir/exact-prs.json" >/dev/null || fail "申请写入未确认或来源、内容已改变；禁止重试"
}
validate_pr
pr_url="$(jq -er '.[0].html_url' "$work_dir/exact-prs.json")"
pr_node_id="$(jq -er '.[0].node_id' "$work_dir/exact-prs.json")"
phase=pr-confirmed-awaiting-checks
write_mapping
if [[ "$enable_auto_merge" == false ]]; then
  printf '晋级 PR 已确认：%s；尚未请求自动合并。\n' "$pr_url"
  exit 0
fi
phase=protection-check
# 只请求 GitHub 原生 auto-merge；必需检查和规则集由平台在
# 真正合并时强制执行。执行机器人没有规则管理权限，也不复制第二套审查逻辑。
check_base
read_pr
validate_pr
[[ "$(jq -r '.[0].node_id' "$work_dir/exact-prs.json")" == "$pr_node_id" ]] || fail "申请身份已变化"
if jq -e '.[0].auto_merge.merge_method == "merge"' "$work_dir/exact-prs.json" >/dev/null; then
  phase=auto-merge-confirmed-awaiting-checks
  printf '受保护自动合并已确认：%s；仍需等待实际合并终态。\n' "$pr_url"
  exit 0
fi

# Auto-merge remains blocked until repository rules report all required checks as satisfied.
# Release 的人工决策已在内网 Release CR 完成，这里不复制第三个人工审批点。
graphql_payload="$work_dir/auto-merge.json"
jq -n \
  --arg query 'mutation($id:ID!,$head:GitObjectID!){enablePullRequestAutoMerge(input:{pullRequestId:$id,mergeMethod:MERGE,expectedHeadOid:$head}){pullRequest{number}}}' \
  --arg id "$pr_node_id" \
  --arg head "$public_commit" \
  '{query:$query,variables:{id:$id,head:$head}}' \
  > "$graphql_payload"
graphql_response="$work_dir/auto-merge-response.json"
confirm_merged_pr() {
  validate_pr closed
  [[ "$(jq -r '.[0].node_id' "$work_dir/exact-prs.json")" == "$pr_node_id" ]] || fail "合并申请身份已变化"
  merged_sha="$(jq -er '.[0].merge_commit_sha' "$work_dir/exact-prs.json")"
  readonly_api_json "合并提交" "$work_dir/merged.json" \
    "$api_base/repos/$github_repository/git/commits/$merged_sha" \
    || fail "合并提交无法权威回读"
  jq -e --arg base "$public_base" --arg public "$public_commit" --arg tree "$public_tree" \
    '.parents | length == 2' "$work_dir/merged.json" >/dev/null || fail "合并父提交数量不符"
  jq -e --arg base "$public_base" --arg public "$public_commit" --arg tree "$public_tree" \
    '.parents[0].sha == $base and .parents[1].sha == $public and .tree.sha == $tree' \
    "$work_dir/merged.json" >/dev/null || fail "合并来源或内容不符"
  merged_tip="$(readonly_remote_sha "合并后 main" "$public_dir" refs/heads/main)" \
    || fail "合并后 main 无法回读，需人工验收"
  [[ "$merged_tip" == "$merged_sha" ]] || fail "合并后 main 已变化，需重新验收"
  phase=merged-confirmed
  write_mapping
  printf '自动合并阶段已回读：%s，状态=%s。\n' "$pr_url" "$phase"
  exit 0
}

# 写请求的响应若超时，先对精确 PR 做有界权威回读。只有明确确认请求未生效、
# PR 身份与公开 base 均未变化时，才允许重放相同的幂等 auto-merge 请求。
for auto_merge_attempt in 1 2 3; do
  phase=auto-merge-requested
  write_mapping
  printf '请求原生 auto-merge（%s/3）\n' "$auto_merge_attempt" >&2
  graphql_http_status="$(github_api --fail -X POST \
    "$api_base/graphql" \
    --data-binary "@$graphql_payload" \
    --output "$graphql_response" \
    --write-out '%{http_code}' || true)"
  printf 'auto-merge HTTP 状态：%s\n' "$graphql_http_status" >&2
  jq -r '.errors[]? | "auto-merge 错误类型：\(.type // "UNKNOWN")"' "$graphql_response" >&2 2>/dev/null || true
  read_pr
  if jq -e '.[0].state == "closed" and .[0].merged_at != null' "$work_dir/exact-prs.json" >/dev/null; then
    confirm_merged_pr
  fi
  check_base
  validate_pr
  [[ "$(jq -r '.[0].node_id' "$work_dir/exact-prs.json")" == "$pr_node_id" ]] || fail "申请身份已变化"
  if jq -e '.[0].auto_merge.merge_method == "merge"' "$work_dir/exact-prs.json" >/dev/null; then
    phase=auto-merge-confirmed-awaiting-checks
    write_mapping
    printf '自动合并阶段已回读：%s，状态=%s。\n' "$pr_url" "$phase"
    exit 0
  fi
  [[ "$auto_merge_attempt" == 3 ]] || sleep 5
done
fail "自动合并请求三次均被权威确认未生效"
