# CI/CD 与公开晋级

本仓采用双平台、单向晋级：内网 GitLab 是开发与准入源，GitHub 是对外代码和未来正式发布源。开发者不直接把本地分支 push 到 GitHub `main`。

## 日常开发与公开同步

1. 开发者把 feature/fix/refactor 分支 push 到内网 GitLab，并通过 MR 合并到受保护的 `master`。
2. `.aoneci/pipeline-ci.yml` 并行运行各 SDK、CLI、移动主机合同、跨语言 parity、文档、文档站和 Changelog 变更片段检查，`admission-gate` 只在全部依赖成功后通过。修改 SDK、CLI、构建或发布内容的业务 MR 必须随代码提交 `.changes/*.md`；格式和本地命令见根目录 `CONTRIBUTING.md` 与 `.changes/README.md`。文档站检查的内容与边界见 [文档站检查接入方案](docs-site-ci.md)。
3. `.aoneci/security-scan.yml` 对同一提交执行 YY 扫描。该扫描只覆盖提交快照或 push 增量，不代表扫描完整内网历史。
4. 发布负责人在 Aone 对 `master` 的固定 commit 手动运行 `.aoneci/promote-github.yml`。该流水线会重新执行全部准入和 YY 扫描，不能输入任意 SHA。
5. 晋级任务用 `git archive` 导出 tracked files，并要求导出后重新索引得到的 tree SHA 与内网 commit 完全一致。
6. GitHub App 把快照推到 `promote/<internal-sha>-<run-id>`，创建 PR 并启用受保护的 auto-merge。公开 CI 全绿且发布负责人 Approve 后，GitHub 才创建 merge commit；包含 `Internal-Commit` trailer 的快照 commit 作为第二父提交保留在公开历史中。

同一时间只允许一个打开的 `promote/*` PR。若上一个晋级尚未完成，下一次 Aone 晋级会失败，避免两个基于同一旧 `main` 的完整快照乱序合并。

公开 `main` 已存在时，晋级脚本还会读取最近一次晋级 commit 的 `Internal-Commit`，并在创建分支前做两项检查：

- 防回退：待晋级提交必须是该内网 commit 本身或其后代，不能把公开仓库退回旧快照。
- 防覆盖：公开 `main` 的 tree 必须等于该内网 commit 的 tree。否则说明 GitHub 上出现了未经晋级的改动，整树快照会把它删除；晋级失败，需先把这些改动导入内网 `master`。

公开 commit 的消息包含 `Internal-Commit` 与 Aone 流水线地址；Aone 同时保存包含内外 commit、tree SHA 和 PR URL 的 `github-promotion-mapping` 产物。

## 第一次公开导入

内网历史包含不应公开的已删除本地数据库和二进制文件，因此禁止直接 mirror、push `--all` 或复制 Git object。GitHub 仓库必须先创建为空仓库，不生成 README、LICENSE 或初始 commit。

第一次对空仓运行晋级流水线时，发布负责人显式选择 `allow_initial_import=true`。机器人把已审计快照作为 GitHub `main` 的 root commit；这是唯一一次不通过 GitHub PR 的写入。空仓导入完成后应立即创建下述 `main` ruleset，再允许后续晋级。之后仓库已有 `main`，脚本会拒绝再次使用该选项，所有更新必须走晋级 PR。

## Aone 配置

在 Aone 注册四条 PaC（Pipeline as Code）配置：

- `.aoneci/pipeline-ci.yml`：push/MR 自动 CI。
- `.aoneci/security-scan.yml`：push 自动 YY 扫描，也可人工全量扫描所选快照。
- `.aoneci/promote-github.yml`：无自动 trigger，只允许人工选择 `master` commit 运行。
- `.aoneci/import-github-pr.yml`：无自动 trigger，只允许 SDK 发布维护者人工选择 `master` 最新 commit，输入 GitHub PR 编号和完整 head SHA。

在项目 Secrets 中配置以下多行或纯文本值，禁止写入 YAML、仓库变量或日志：

| Secret | 用途 |
| --- | --- |
| `WUYING_GITHUB_APP_ID` | GitHub App ID |
| `WUYING_GITHUB_APP_INSTALLATION_ID` | 安装到公开仓库的 installation ID |
| `WUYING_GITHUB_APP_PRIVATE_KEY` | GitHub App PEM 私钥原文 |
| `WUYING_CODE_USERNAME` | PAT 创建者的 Code username 或 email，用于 Git HTTPS 推送认证 |
| `WUYING_CODE_PAT` | 仅用于导入流水线推送 `import/github-pr-*`、查询和创建内网 MR |

GitHub App 只安装到目标公开仓库，Repository permissions 设为 `Contents: Read and write`、`Pull requests: Read and write`、`Workflows: Read and write`、`Metadata: Read-only`；快照包含 `.github/workflows`，缺少 Workflows 权限会导致推送被拒。每次运行通过 App JWT 换取短期 installation token，请求时只限定目标仓库及上述写权限，不保存长期 PAT。

内网导入使用独立的 Aone Code PAT（Personal Access Token，个人访问令牌），不复用 GitHub App 或晋级凭据；当前 Code 平台不提供 GitLab Project Access Token。PAT 创建者在 `https://code.alibaba-inc.com/profile/account` 的“个人访问令牌”页面创建令牌，生产使用专用公共账号，个人 PAT 只用于临时验证。创建者必须具有 `ytz/wuying-sdk` 的 Developer 及以上权限，并配置：

- `Repository access` 选择 `SELECTED`，只包含 `ytz/wuying-sdk`。
- scope 只选择 `repo`（推送分支）、`read:repo:cr`（查询 MR）和 `write:repo:cr`（创建 MR），不使用 `all`。
- 设置有效期并纳入轮换。Git HTTPS 用户名必须是 PAT 创建者的 username 或 email，不能使用 `oauth2` 或其他账号。

Aone 后台把两个 Secret 和运行权限都只授予该导入流水线及 SDK 发布维护者，`master` 保护规则必须禁止 PAT 创建者直推。GitHub 读取保持匿名，匿名 API 限流时导入直接失败，不降级使用高权限凭据；日志不得输出 PAT、Basic 认证头或含凭据的 remote URL。

## GitHub 仓库规则

在组织或仓库设置中对 `main` 建立 ruleset：

- 禁止 direct push、force push、branch deletion 和规则绕过。
- 要求晋级 PR 至少一名发布负责人 Approve，dismiss stale approvals，并要求所有 review conversation resolved。
- Required checks 至少包含 `Promotion policy`、`CI / Required`、`Dependency review` 和所有启用的 CodeQL 检查。
- 只允许 merge commit，开启 auto-merge 和 automatically delete head branches；这能保留晋级 commit 的稳定 SHA 和审计 trailer。
- 启用 private vulnerability reporting、secret scanning、push protection 和 Dependabot alerts。

普通成员负责审核，不直接点击绕过规则的合并。GitHub App 只能创建晋级分支、PR 和在规则满足后完成 auto-merge；规则不得把 App 加入 bypass list。

## 外部贡献

外部 PR 只运行无密钥 GitHub CI，不能直接合并到公开 `main`。`Promotion policy` required check 只接受同仓 `promote/*`、Bot 创建、包含单一 commit 和内网审计 trailer 的 PR，因此外部 PR 的该项检查会按设计失败。这里所说的“外部 PR 通过”是指除 `Promotion policy` 外的 SDK、文档和安全检查全部通过，并已获得 SDK 所有者对方案的认可。

### 从 GitHub 导入 GitLab

导入操作由有内网 GitLab 权限的维护者执行。不使用公开 GitHub Actions 直接连接或 push 内网 GitLab，避免把内网地址、凭据和网络入口放进外部贡献者可影响的 workflow。外部贡献 PR 与 Dependabot PR 使用同一条受控导入链路。

#### 受控 Aone 流水线

1. 维护者确认公开 PR 已获方案认可、目标为 `main`、保持线性历史，并记录完整的 40 位 `head.sha`。
2. 在 Aone 人工运行 `.aoneci/import-github-pr.yml`，选择内网 `master` 的最新 commit，填写 `github_pr_number` 和维护者刚确认的 `github_pr_head_sha`。脚本同时要求手动触发、所选分支为 `master`、所选 commit 等于实时 `origin/master`，不能从公开 PR 分支或旧内网基线启动。
3. 脚本匿名读取 GitHub API 和 Git refs，核验 PR 处于打开状态、目标仓库为 `wuying-team/wuying-sdk`、目标分支为 `main`，且 API 与实际拉取的 head 都等于输入 SHA。待导入提交必须非空、不含 merge commit。
4. 校验通过后，脚本从实时 `origin/master` 创建 `import/github-pr-<N>-<head前12位>`，按原顺序执行 `git cherry-pick -x`，保留原作者并记录公开来源。推送前再次确认 `master` 未前进、工作区干净、提交数量和来源记录正确，然后以普通 push 创建导入分支，并创建目标为 `master` 的内网 MR。
5. 内网 MR 标题为 `[GitHub PR #N] <原标题>`，正文记录公开 PR URL、head SHA、贡献者、Aone 运行链接、导入人和提交映射。流水线不会自动合并 MR，也不会关闭原 GitHub PR。

自动导入拒绝修改 `.github/`、`.aoneci/`、`scripts/ci/` 的 PR，避免外部变更改写导入、检查或晋级机制。元数据不符、敏感路径、merge commit、空提交清单或 cherry-pick 冲突均失败即停止，冲突会立即 abort，以上情况都不会推送分支。导入阶段不运行外部 PR 的构建、测试或仓库脚本。

重跑具有幂等性：远端分支的提交记录和内容一致时跳过推送，已有同分支打开 MR 时复用原链接；内容不一致则拒绝覆盖。`.ci-results/github-pr-import/` 中的元数据、提交清单和 diffstat 作为 Aone Artifact 保留 365 天。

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

内网 MR 必须经过对应 SDK 所有者评审，并通过 Aone 多语言聚合准入和 YY 扫描。合并到内网 `master` 后，按正常流程人工运行 `.aoneci/promote-github.yml`；机器人会把包含该贡献的完整审计快照创建为新的 GitHub 晋级 PR。不要在原外部 PR 上点击 Merge。

晋级 PR 合并后，在原外部 PR 留言关联最终的公开晋级 PR 和公开 commit，然后以“已通过内网评审并完成晋级”为原因关闭原 PR。由于公开仓采用快照晋级，外部 commit SHA 不会直接成为 GitHub `main` 的 commit；贡献归属通过原 PR、内网 cherry-pick 的 Author/`-x` 来源以及最终公开结果之间的关联保留。若内网评审拒绝该变更，也应在原 PR 说明可公开的原因后关闭，不能让 GitHub 与 GitLab 长期存在两套未说明的实现。

## 正式发布

正式发布仍被以下条件阻塞：

- 项目与法务确认根 LICENSE/NOTICE。
- 各 SDK 所有者确认支持版本、公开包名、Maven/Go/npm 坐标、版本策略和维护责任。
- Node/CLI 配置 npm trusted publishing/OIDC；Java 补齐 release POM、签名和 Central Portal；Go 解决 monorepo 与既有 module path 的独立仓库同步。

版本必须通过内网 MR 更新并随快照晋级。未来发布任务只验证并发布该版本，不在流水线中执行 `npm version`、Maven versions plugin 或其他源码回写。
