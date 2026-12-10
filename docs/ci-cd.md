# CI/CD 与公开晋级

本仓采用双平台、单向晋级：内网 GitLab 是开发与准入源，GitHub 是对外代码和未来正式发布源。开发者不直接把本地分支 push 到 GitHub `main`。

## 日常开发与公开同步

1. 开发者把 feature/fix/refactor 分支 push 到内网 GitLab，并通过 MR 合并到受保护的 `master`。
2. `.aoneci/ci-change.yml` 并行运行受影响的 SDK、CLI、移动主机合同、跨语言 parity、文档、文档站、Changelog 与 YY；自动事件缺少可靠 diff 时默认全量，AI 可把影响分析参数原样传入。修改 SDK、CLI、构建或发布内容的业务 MR 必须随代码提交 `.changes/*.md`；格式和本地命令见根目录 `CONTRIBUTING.md` 与 `.changes/README.md`。
3. 合入 `master` 后，`.aoneci/ci-certify.yml` 执行全量检查、全量 YY、原制品收集并生成不可变 Certification。退役的 `pipeline-ci.yml` 与 `security-scan.yml` 已移入 `docs/archive/cicd/legacy-aoneci/`，不再参与 PaC 注册。
4. 发布负责人或获本次任务授权的 Agent，在 Aone 对 `master` 的固定 commit 运行 `.aoneci/promote-github.yml`，填写 Certification run ID 和 operation ID。任务先生成审批卡并重做准入预检；默认 `execute_promotion=false`，仅预演。
5. 晋级任务读取 `config/github-public-excludes.txt`，从固定内网提交计算公开投影 tree；再用 `git archive` 导出并重新索引，要求结果与投影 tree 完全一致。清单只接受精确文件或以 `/` 结尾的目录，不接受通配符、路径穿越、符号链接或流水线临时追加。
6. 获授权设置 `execute_promotion=true` 后，最后的正式步骤才取得限仓 App token，把快照推到 `promote/<internal-sha>-<run-id>` 并创建 PR。默认 `enable_auto_merge=false`，只建申请，不代表晋级已合并。若本次授权包含受保护自动合并，可显式开启，但必须先用既有只读身份实时证明保护与 auto-merge 设置；无法证明则保存 PR、停止该阶段，不扩大权限。公开检查和独立评审满足后才可创建 merge commit，快照 commit 作为第二父保留。

同一时间只允许一个打开的 `promote/*` PR。若上一个晋级尚未完成，下一次 Aone 晋级会失败，避免两个基于同一旧 `main` 的完整快照乱序合并。

公开 `main` 已存在时，晋级脚本还会读取最近一次晋级 commit 的 `Internal-Commit`，并在创建分支前做两项检查：

- 防回退：待晋级提交必须是该内网 commit 本身或其后代，不能把公开仓库退回旧快照。
- 防覆盖：公开 `main` 的 tree 必须等于该内网 commit 按当前策略计算的公开投影 tree。否则说明 GitHub 上出现了未经晋级的改动或尚未完成历史清理；晋级失败，需先导入内网或完成受控清理。

公开 commit 的消息包含唯一的 `Internal-Commit`、`Internal-Tree`、`Public-Tree`、`Projection-Policy` 与 Aone 流水线地址。晋级 mapping 使用 schema v2，记录排除路径数、排除文件数、内外 tree 和策略摘要，不上传被排除内容。每个写阶段立即保存公开基线、运行编号、PR URL、真实触发方式和任务授权。预检与正式映射分别保留 90 天，失败也归档脱敏阶段记录。推送、建 PR 或请求自动合并超时后先回读精确对象，只复用同一来源、运行、目标和内容，不强推、不覆盖、不盲重试。

排除清单是唯一公开范围入口，清单自身也不进入 GitHub。新增尚未公开的文件或目录时，应在首次晋级前随同一内网 MR 加入清单；已公开内容加入清单只能阻止后续晋级，仍须按 GitHub 历史清理流程处理旧 refs、PR 引用、缓存和已有副本。只改变排除内容且公开投影不变时，晋级记录为 `already-current`，不会创建空 PR。

晋级读取公开仓库时只拉取 `main` 的完整历史，不拉取其他分支或标签；保留最近晋级记录的追溯和全部同树/防覆盖检查。Git 对象读取最多尝试三次，间隔 5 秒，并在连续 60 秒几乎无传输时终止单次读取；写入操作不适用此重试。Aone 托管制品仅支持 1、7、30、60、90 天，晋级、导入和 anpm 审计使用最长的 90 天；超过 90 天的留存需要另行授权接入自定义存储，不能用无效的 `365` 参数代替。

## 第一次公开导入

内网历史包含不应公开的已删除本地数据库和二进制文件，因此禁止 mirror、push `--all` 或复制内网 Git 历史。首次迁移已经完成，`docs/archive/cicd/legacy-aoneci/bootstrap-github.yml` 只保留历史与回归测试，不再注册为平台任务。常规晋级要求公开 `main` 已存在，历史 `allow_initial_import` 参数必须保持 false；不允许空仓直推旁路，也不再次执行首次迁移。

## Toolchain 与 Certification

Certification 是仓库定义的发布合格证，不是 Aone 内建产品名。`ci-certify.yml` 在固定 `master` commit 上完成全量检查、YY 与原制品收集后生成 schema v2 证书；证书除 source、tasks、artifacts 外，还绑定 `.ci/toolchains/toolchain-lock.json` 的 SHA-256 和文档任务工具链证据。Promote 在同一来源提交上重新计算 lock 证据，版本、镜像 digest、外部下载声明或 lock 内容漂移都会拒绝旧证书。

当前 lock 已按 Registry-only 方案切到 `active`：`docs-site-check` 精确使用已验收的内部 docs 镜像 digest，证书记录 `artifactStorageMode=registry-only`、固定 image digest 和 `externalRuntimeDownloads=[]`。镜像内预置且校验 Mintlify framework，正式任务不再运行时下载该 framework；镜像 tag 只便于阅读，不能作为认证身份。该模式优先解决正式 CI 稳定性，但候选镜像未来重建仍依赖白名单中的固定外部 URL、大小和 SHA-256。若需要让重建过程也不依赖公网，再按独立 MR 升级到私有不可变 OSS 的 `internal-object` 方案。完整设计、验收、迁移条件和回退见 [内网 CI Toolchain 与 Certification 稳定性改造方案](ci-toolchain-hardening-plan.md)。

## Aone 配置

本仓的 PaC（Pipeline as Code）入口需逐个注册；权限和开关配置不因文件存在即视为接通。平台只保留下列八个入口，准确任务 ID、退出清单和回退顺序见 [Aone CI 八入口收敛方案](aoneci-entry-consolidation.md)：

- `.aoneci/ci-change.yml`：push/MR 的变更检查与 YY。
- `.aoneci/ci-certify.yml`：固定 `master` 的全量认证，生成绑定源码、工具链和原制品的 Certification。
- `.aoneci/promote-github.yml`：固定 Certification，生成审批卡；默认预演、执行时只建 PR。
- `.aoneci/import-github-pr.yml`：无自动 trigger，固定最新 `master`、公开 PR 编号及完整 head SHA，默认预演、执行时只建导入分支和 MR。
- `.aoneci/release-prepare.yml`：Release Control，统一 `prepare/archive/plan/result`，写操作仍需批准与隔离团队身份。
- `.aoneci/release-evidence-check.yml`：固定可信最新 `master`，独立只读复核，不执行候选源码、不替代合并许可。
- `.aoneci/publish-node-anpm.yml`：Certification 成功后由 AI 回读准确 master SHA、第一父空白基线和终态，再以获授权 Agent 显式触发；默认无写预演，真实 preview/stable 仍受执行开关、认证与批准门禁保护。
- `.aoneci/toolchain-sync.yml`：Toolchain Maintenance，通过 `operation=sync|accept` 区分候选构建和离线验收。

上述晋级、导入、准备、复核、内网包发布支持 `MANUAL` 和获授权的 `AGENT`。Agent 必须填写 `agent_task_approved=true` 与准确完整 `expected_source_sha`，实际触发方式取平台，不能伪装成 MANUAL。导入、准备、复核要求实时 master；晋级及包发布允许已准入 master 祖先，但不自动替换用户固定提交。授权声明不是独立审批或身份：用户授权一次任务后可完成其必要步骤，但不能延伸为发包、仓库设置修改或代替评审。

后续获配置授权时，将以下多行或纯文本值放入受控 Secrets，禁止写入 YAML 明文、仓库变量或日志；预演和依赖安装不注入写凭据：

| Secret | 用途 |
| --- | --- |
| `WUYING_GITHUB_APP_ID` | GitHub App ID |
| `WUYING_GITHUB_APP_INSTALLATION_ID` | 安装到公开仓库的 installation ID |
| `WUYING_GITHUB_APP_PRIVATE_KEY` | GitHub App PEM 私钥原文 |
| `WUYING_CODE_USERNAME` | PAT 创建者的 Code username 或 email，用于 Git HTTPS 推送认证 |
| `WUYING_CODE_PAT` | 仅用于导入流水线推送 `import/github-pr-*`、查询和创建内网 MR |

GitHub App 只安装到目标公开仓库，Repository permissions 设为 `Contents: Read and write`、`Pull requests: Read and write`、`Workflows: Read and write`、`Metadata: Read-only`；快照包含 `.github/workflows`，缺少 Workflows 权限会导致推送被拒。每次运行通过 App JWT 换取短期 installation token，请求时只限定目标仓库及上述写权限，不保存长期 PAT。

内网导入使用独立的 Aone Code PAT（Personal Access Token，个人访问令牌），不复用 GitHub App 或晋级凭据；当前 Code 平台不提供 GitLab Project Access Token。PAT 创建者在 `https://code.alibaba-inc.com/profile/account` 的“个人访问令牌”页面创建令牌，生产使用隔离的专用公共账号，不回退个人长期 PAT。创建者必须具有 `ytz/wuying-sdk` 的 Developer 及以上权限，并配置：

- `Repository access` 选择 `SELECTED`，只包含 `ytz/wuying-sdk`。
- scope 只选择 `repo`（推送分支）、`read:repo:cr`（查询 MR）和 `write:repo:cr`（创建 MR），不使用 `all`。
- 设置有效期并纳入轮换。Git HTTPS 用户名必须是 PAT 创建者的 username 或 email，不能使用 `oauth2` 或其他账号。

Aone 后台把两个 Secret 和运行权限都只授予该导入流水线及 SDK 发布维护者，`master` 保护规则必须禁止 PAT 创建者直推。GitHub 读取保持匿名，匿名 API 限流时导入直接失败，不降级使用高权限凭据；日志不得输出 PAT、Basic 认证头或含凭据的 remote URL。

## GitHub 仓库规则

代码不会自动修改仓库设置。上线任务须回读实际保护；当前核验器要求经典分支保护并枚举含父级的全部 rulesets，不能仅以 YAML 环境名、默认分支或确认变量证明保护：

- 禁止 direct push、force push、branch deletion 和规则绕过。
- 至少一名独立评审人 Approve，dismiss stale approvals，要求最后推送的独立批准、所有讨论解决，管理员也受保护。发布门禁对当前晋级快照接受真人 `APPROVED` Review，或接受由真人直接点击 Merge 形成的 `merged_by` 证据，二者无需重复操作；机器人自合并和仍有 `CHANGES_REQUESTED` 的 PR 均不算人工批准。
- 严格必需检查包含 `Promotion eligibility`、`CI / Quality`、`Dependency review` 和三个 CodeQL；公开发布另要求 Node 22.12.0、22.22.2、24.23.0 的每项兼容检查真实成功。发布预检按这些实际作业名核验 main 与晋级 PR，CI 作业重命名时必须同步更新发布契约及测试。PR 合并后 GitHub Actions API 的 `pull_requests` 关联数组可能为空，因此运行身份使用不可变 head SHA、精确 `promote/*` 分支、`pull_request` 事件、目标仓库及工作流路径共同核验，不依赖该非稳定数组。
- 允许 merge commit，不启用线性历史限制，不配置 App、团队或管理员绕过。请求 auto-merge 时还须回读仓库已开启 auto-merge；只建 PR 不要求自动合并开启。
- 公开生产写入前用既有独立只读身份核验 `npm-production`、`release-production` 对应环境：存在审批人、禁止自批及管理员绕过，只允许 main。读取失败或配置缺失即阻塞，保持 OIDC 和最小令牌权限。
- 启用 private vulnerability reporting、secret scanning、push protection 和 Dependabot alerts。

普通成员负责审核，不直接点击绕过规则的合并。GitHub App 只能创建晋级分支、PR 和在规则满足后完成 auto-merge；规则不得把 App 加入 bypass list。

## 外部贡献

外部 PR 只运行无密钥 GitHub CI，不能直接合并到公开 `main`。`Promotion eligibility` 只在同仓 `promote/*` 晋级 PR 上运行并校验 Bot、单一 commit 和内网审计 trailer；普通外部 PR 不产生这一晋级结论。这里所说的“外部 PR 通过”是指 `CI / Quality`、SDK、文档和安全检查全部通过，并已获得 SDK 所有者对方案的认可；代码仍须先导入内网并由正式晋级 PR 发布。

### 从 GitHub 导入 GitLab

导入操作由有内网 GitLab 权限的维护者执行。不使用公开 GitHub Actions 直接连接或 push 内网 GitLab，避免把内网地址、凭据和网络入口放进外部贡献者可影响的 workflow。外部贡献 PR 与 Dependabot PR 使用同一条受控导入链路。

#### 受控 Aone 流水线

1. 维护者确认公开 PR 已获方案认可、目标为 `main`、保持线性历史，并记录完整的 40 位 `head.sha`。
2. 人工或获授权 Agent 运行 `.aoneci/import-github-pr.yml`，固定最新 `master`、`github_pr_number`、`github_pr_head_sha`；Agent 另填写任务授权和准确 `expected_source_sha`。默认 `execute_import=false` 只生成预览，不注入 Code 写身份；不能从公开候选或旧内网基线启动。
3. 脚本匿名读取 GitHub API 和 Git refs，核验 PR 处于打开状态、目标仓库为 `wuying-team/wuying-sdk`、目标分支为 `main`，且 API 与实际拉取的 head 都等于输入 SHA。待导入提交必须非空、不含 merge commit。
4. 预演及执行均在隔离临时克隆中从实时 `origin/master` 创建候选，禁用钩子，按原顺序 `git cherry-pick -x` 保留作者与来源，不改写可信检出、不执行候选脚本。获授权设置 `execute_import=true` 后，正式步骤才选择 Code 写身份；再次核验 master、公开 PR、提交与来源记录，以普通 push 创建 `import/github-pr-<N>-<head前12位>` 并创建目标为 master 的 MR。
5. 内网 MR 标题为 `[GitHub PR #N] <原标题>`，正文记录公开 PR URL、head SHA、贡献者、Aone 运行链接、导入人和提交映射。流水线不会自动合并 MR，也不会关闭原 GitHub PR。

自动导入拒绝修改 `.github/`、`.aoneci/`、`scripts/ci/` 的 PR，避免外部变更改写导入、检查或晋级机制。元数据不符、敏感路径、merge commit、空提交清单或 cherry-pick 冲突均失败即停止，冲突会立即 abort，以上情况都不会推送分支。导入阶段不运行外部 PR 的构建、测试或仓库脚本。

重跑只复用提交记录和内容一致的分支及来源、目标、标题和描述一致的打开 MR；内容不一致拒绝覆盖。推送或创建 MR 超时先回读精确对象，不重复写入。`.ci-results/github-pr-import/` 中的元数据、提交清单和 diffstat 作为 Aone Artifact 保留 90 天。

#### 敏感路径或冲突的人工回退

敏感路径变更必须由维护者人工导入并逐项审查，不能删除校验或让流水线绕过限制。冲突也只能由维护者在导入分支上解决。以下示例假设 PR 编号为 `123`，分支名中的 `0123456789ab` 必须替换为已核验 head 的前 12 位：

```sh
git fetch origin master
git fetch https://github.com/wuying-team/wuying-sdk.git \
  refs/heads/main:refs/remotes/public/main \
  pull/123/head:refs/remotes/public/pr-123

git switch --create import/github-pr-123-0123456789ab origin/master
git rev-list --merges public/main..public/pr-123
git log --reverse --format='%H %an <%ae> %s' public/main..public/pr-123
git cherry-pick -x $(git rev-list --reverse public/main..public/pr-123)

# 仅在人工解决冲突后执行；同时检查敏感路径差异。
git add <已解决文件>
git cherry-pick --continue

git diff --stat public/main...public/pr-123
git diff --stat origin/master...HEAD
git status --short
git push --set-upstream origin import/github-pr-123-0123456789ab
```

人工 MR 同样使用上述标题和来源记录，并补充冲突处理、敏感路径审查与实际验证结果。禁止 force-push 导入分支或 `master`、直推 `master`、把 GitHub 历史整体推入 GitLab，以及使用 `--allow-unrelated-histories`。若内网采用 squash merge，squash commit message 也必须保留原作者和公开来源，不能把作者改成导入人。

### 内网评审后重新晋级

内网 MR 必须经过对应 SDK 所有者评审，并通过 Aone 多语言聚合准入和 YY 扫描。合并到内网 `master` 后，按正常流程人工或获任务授权的 Agent 运行 `.aoneci/promote-github.yml`；机器人会把包含该贡献的完整审计快照创建为新的 GitHub 晋级 PR。不要在原外部 PR 上点击 Merge。

晋级 PR 合并后，在原外部 PR 留言关联最终的公开晋级 PR 和公开 commit，然后以“已通过内网评审并完成晋级”为原因关闭原 PR。由于公开仓采用快照晋级，外部 commit SHA 不会直接成为 GitHub `main` 的 commit；贡献归属通过原 PR、内网 cherry-pick 的 Author/`-x` 来源以及最终公开结果之间的关联保留。若内网评审拒绝该变更，也应在原 PR 说明可公开的原因后关闭，不能让 GitHub 与 GitLab 长期存在两套未说明的实现。

## 正式发布

正式发布仍被以下条件阻塞：

- 项目与法务确认根 LICENSE/NOTICE。
- 各 SDK 所有者确认支持版本、公开包名、Maven/Go/npm 坐标、版本策略和维护责任。
- Node/CLI 配置 npm trusted publishing/OIDC；Java 补齐 release POM、签名和 Central Portal；Go 解决 monorepo 与既有 module path 的独立仓库同步。

版本必须通过内网 MR 更新并随快照晋级；发布任务只验证、分发审核版本，不回写源码。准备和内网正式发布证据必须绑定项目 `309686`、仓库 `ytz/wuying-sdk`，实际流水线路径分别为 `.aoneci/release-prepare.yml`、`.aoneci/publish-node-anpm.yml`。Agent 的授权、固定 SHA、执行与批准须从真实运行参数读取并与脱敏审计一致；历史 MANUAL 可按原契约回读，但也须绑定准确入口。拒绝同名伪入口、漂移、过期制品和预览冒充正式验收。

GitHub 安全扫描保留 PR/push/schedule，新增 `workflow_dispatch` 只接受完整、准确的 main 运行提交；依赖变更复核仍只运行于 PR。公开 CI 和发布沿用既有显式入口，不增 Aone 事件或生产写权限。代码和离线验证不证明远端门禁已生效；平台设置、受控身份、发布开关和可信复核结果接入须后续授权并回读。
