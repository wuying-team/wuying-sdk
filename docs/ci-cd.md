# CI/CD 与发布

本仓采用“内网单一控制面、GitHub 公开投影”的 AI-first 流程。人只做两次有业务含义的判断：是否合入业务代码，以及是否按 Release CR 中的版本和文案发布。其余步骤由确定性程序和平台原生门禁完成。

完整设计与迁移边界见 [AI-first CI/CD 与人工 Release CR](cicd-ai-first-release-plan.md)。历史 v2 方案仅供追溯，已被新方案取代。

## 主流程

```mermaid
flowchart TD
  A[开发分支] --> B[人工审核 ①<br/>内网业务 MR]
  B --> C[合入内网 master]
  C --> D[Agent 分析变更片段]
  D --> E{需要发布?}
  E -- 否 --> Z[记录 no-op]
  E -- 是 --> F[Agent 创建 Release CR<br/>版本、包、文案、摘要]
  F --> G[人工审核 ②<br/>Release CR]
  G --> H[合入即形成发布授权]
  H --> I[Aone Certification<br/>全量测试、固定制品、授权证据]
  I --> J[use-pipeline 主动调用 GitHub 晋级]
  J --> K[创建公开投影 PR]
  K --> L[机器门禁<br/>Projection eligibility + CI + Security]
  L --> M[GitHub 原生 Auto-merge]
  M --> N[公开 main CI]
  N --> O{包含新 Release Plan?}
  O -- 否 --> Z
  O -- 是 --> P[npm OIDC 自动发布]
  P --> Q[无写凭据的消费者验收]
  Q --> R[自动创建正式 GitHub Release<br/>上传 SDK 包、Manifest、SHA256SUMS]
```

## 两个人工节点

1. **业务 MR**：确认实现、兼容性、测试和 `.changes/*.md`。Change CI 只运行受影响检查；风险不清时回退全量。
2. **Release CR**：确认这次到底发布什么。CR 展示包、旧/新版本、Release Notes、来源 SHA、计划与片段摘要。维护者可以在 CR 中改文案；版本、包选择、片段或生成文件变化必须重新运行确定性生成器并重新评审。

Release CR 合并后内容不可在 GitHub 临时改写。若文案或版本需要修正，应创建新的内网 Release CR；已发布版本只能用新的补丁版本修复。

## Aone Agentic 的职责

`.aoneci/agentic/release-prep.md` 在 `master` push 后运行，加载 `wuying-sdk-release` Skill。Agent 只负责协调，不负责版本算法：

- `release-plan.mjs discover` 从未消费的合法片段发现真实发布单元；全为 `none` 时 no-op，不制造 canary 版本。
- `release-plan.mjs prepare` 计算版本、更新清单/锁文件/CHANGELOG，并生成 Release Plan、预览和精确 patch。
- Agent 最多创建一个目标为 `master` 的 Release CR，不合并、不发包、不晋级 GitHub。
- 旧批次未完成时以成功的 blocker/no-op 摘要结束，不创建 CR；证据不一致、非法输入或工具异常才失败。两种情况都不猜测、不绕过。

Agentic 配置与仓库专用 Skill 属于内网控制面，已加入 `config/github-public-excludes.txt`，不会进入 GitHub 公开投影。

## Certification

Certification 是本仓的机器发布合格证，不是另一次人工审批。它在 Release CR 合并后的固定 `S` 上执行全量测试、YY、工具链核验和原制品收集，并绑定 `internalCommit` / `internalTree`、Release CR 授权摘要、所有必需任务、原制品 SHA-256、固定工具链证据和有效期。

同一 `S`、同一计划和同一制品的失败重试可以续跑；任何内容或摘要变化都会使原授权失效。

## GitHub 晋级

`ci-certify.yml` 在 Certification 成功后使用同步 `use-pipeline` 主动调用 `.aoneci/promote-github.yml`。下游只接受 `USED`、同一提交的父 Certification 制品，并强制来源 SHA 等于当前内网 `origin/master` tip。因此晋级是 Certification 的可见同步终态，不再依赖可能丢失的 `pipeline_run` 订阅事件；故障恢复统一为重跑当前 master 的 Certification。

晋级按 `config/github-public-excludes.txt` 计算公开投影 `P`，创建 `promote/*` PR。Promotion Bot 只拥有目标仓库的 Contents/Pull requests/Workflows 最小写权限，不拥有规则管理或绕过权限。

Bot 只请求 GitHub 原生 auto-merge。`Promotion eligibility` 对所有 PR 执行，仅放行同仓 `promote/*`、精确的 Promotion Bot、单一投影提交及完整审计标记；普通 GitHub PR 必然失败，必须先导入内网走业务 MR。必需 CI/Security 检查、规则集、禁止强推/删除由 GitHub 强制，不要求 GitHub 人工 Approval。公开 `main` 的合并提交为 `Q`，必须满足：

```text
project(S) = tree(P) = tree(Q)
```

晋级仍执行防回退、防覆盖、唯一开放 promotion PR、策略摘要和内外 tree 审计。排除清单是唯一公开范围入口；它自身和内网 Agentic 配置不进入 GitHub。

GitHub Git/API 只读回读最多重试三次。分支推送和 PR 创建在结果不明时只做精确回读、不重放；auto-merge 只有在精确 PR 回读明确确认未生效且 PR/base 未变化时，才有限重放相同幂等请求。

## 正式发布

`.github/workflows/release.yml` 在公开 `main` 的 `CI` 成功后由 `workflow_run` 自动触发。它只从本次投影 diff 识别唯一新 Release Plan；没有新计划时 no-op，多个计划时失败停止。识别后绑定固定 `Q`、同提交成功 CI run 和已审核批次。`workflow_dispatch` 仅保留为同一 `Q/run/batch` 的故障恢复入口；不得换版本或计划。它不再接收 `execute`/`approved` 这类第二套人工开关，因为 Release CR 的合并就是生产发布授权。

发布顺序（JS SDK 必需渠道只有 npm 和 GitHub Release，已禁用的 anpm 不阻断公开完成）：

1. 回读 `Q`、晋级映射、Release Plan 和同一 CI attempt 的原制品，不重新构建。
2. 通过 npm trusted publishing/OIDC 发布需要发布的 Node 包；不回退长期 npm token。
3. 用无写凭据的消费者安装并核验远端精确版本与摘要。
4. 所有渠道成功后，一次性创建正式 GitHub Release 并上传全部 Assets、`release-manifest.json` 与 `SHA256SUMS`。

长期流程不再创建 Draft Release，所以不需要 release auditor 或独立 GitHub 读取身份。唯一迁移例外是尚未完成的 `1.0.0`：临时 `publish-node.yml` 使用 24 小时、单仓库、只读用途的 `WUYING_ARCHIVE_GH_READ_TOKEN` 回读既有 Draft 及附件；首发验收并归档后立即撤销身份并删除该 Workflow。未知结果时先按精确 tag/version/object 回读；只有对象不存在且输入完全相同才允许人工重跑，不覆盖既有版本或附件。

`npm-production` 只限制 `main` 并绑定 npm OIDC，不配置 Required Reviewer；Release CR 合入已是唯一生产授权。

## 为什么不在 GitHub 部署第二套 Agentic Workflows

- 内网 Aone 才拥有业务 MR、私有片段、完整仓库和发布审批上下文，是唯一控制面。
- GitHub 只有公开投影，缺少被排除内容；让两个 Agent 各自做版本或发布判断会产生漂移。
- GitHub 侧工作是确定性的投影校验、构建、包发布和 Release 上传，普通 Actions 更容易审计和复现。
- 第二套 Agent 会增加模型成本、凭据面、网络依赖和来自公开 Issue/PR 的提示注入风险，却不增加发布决策质量。

未来可以在 GitHub 使用免费能力做公开 Issue/PR 分类、Dependabot、CodeQL 和 Dependency Review，但这些能力不得持有内网或生产发布权限。

## 入口与身份

| 入口 | 作用 | 写身份 |
| --- | --- | --- |
| `.aoneci/ci-change.yml` | 业务 MR 选择性 CI | 无 |
| `.aoneci/agentic/release-prep.md` | 生成 Release CR | Code CR side effect |
| `.aoneci/ci-certify.yml` | 固定 S 的全量 Certification | 无发布写权限 |
| `.aoneci/publish-node-anpm.yml` | 内网候选/正式渠道 | 内网包仓专用身份 |
| `.aoneci/promote-github.yml` | Certification 成功后自动创建投影 PR、请求 auto-merge | Promotion GitHub App |
| `.github/workflows/release.yml` | GitHub CI 成功后自动 npm OIDC、消费验收、正式 Release | GitHub workflow token + npm OIDC |

Promotion App 是执行机器人，不是审查机器人。组织成员通过 GitHub 组织和仓库角色管理规则、查看 PR、重新运行 Actions；不共享 App 私钥，也不使用个人邮箱或个人 PAT 作为团队公共凭据。

## 本地验证

```sh
npm run change:check
make check-release
make check-ci
make check-docs
```

`make check-ci-public` 是 GitHub 公开投影可执行的公共契约；`make check-ci-internal` 验证被排除的 Agentic/Skill 配置，并生成真实公开快照再次运行公共 CI 和文档检查。`make check-ci` 同时执行二者，供内网和本地完整验收。

所有修改过的 Aone YAML/Agentic 配置还必须用 AoneCI 严格 lint；本地通过不等于平台入口、SkillHub、OIDC、GitHub App 或仓库规则已经配置成功，真实接入必须回读运行结果。
