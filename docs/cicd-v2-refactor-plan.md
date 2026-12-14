# wuying-sdk CI/CD v2 重构方案

> 已被 [AI-first CI/CD 与人工 Release CR](cicd-ai-first-release-plan.md) 取代；本文仅保留历史设计与迁移记录，不再作为当前操作手册。

> 状态：实施中；v2 机器契约、Certification 入口和无写身份晋级准备已落地，生产写入口尚未切换
>
> 实施分支：`refactor/cicd-release-v2`
>
> 基线：内网 `origin/master` 提交 `3b55dcafe7dd6f84e8a9749f8b1c37f7e8dbe360`
>
> 盘点日期：2026-12-08

## 1. 目标与边界

本方案重构仓库级 CI（Continuous Integration，持续集成）、内网到 GitHub 的晋级、版本准备和正式发布流程。目标是让开发者获得更快、更可信的反馈，让同一提交只构建一次并携带可验证证据向后流转。默认工作方式是 AI 完成分支开发、验证、MR 创建与修复、晋级准备、发布准备和全程跟踪，人只在内网合并、版本计划、公开晋级和正式发布等关键节点审批；CI 继续承担确定性的质量与发布门禁。

本次不修改 `packages/` 下 SDK 的生产行为、公开 API、依赖版本和分发坐标。各 SDK 所有者继续维护包内构建、测试和用户版本信息；CI/CD 负责人维护任务编排、Runner、制品、准入、晋级、发布和审计框架。

### 1.1 必须保留的安全边界

- 内网 GitLab/Aone 是唯一开发和版本写入源，GitHub 是公开快照与公共发布源。
- 内网提交、晋级快照和公开合并提交保持 `S → P → Q` 映射及 tree 等值校验。
- 保留防回退、防覆盖、单晋级并发、固定来源提交和超时后精确回读。
- 未受信任分支和公开 PR 不接触内网或生产写凭据。
- 预演不取得写身份；晋级、导入和发布写入都需要明确任务授权及平台保护。
- 发布只使用已经通过认证的原制品，不在发布阶段重新构建。
- 人工或独立审批不由 AI、流水线变量或同一发布人自我确认代替。

### 1.2 本次不解决的事项

- SDK 业务测试本身的正确性和包内实现缺陷。
- Java Central Portal、Go module 独立仓或移动端二进制分发的产品决策。
- 法务对根 LICENSE/NOTICE、第三方再分发和正式开源范围的确认。
- 未取得授权的 GitHub 仓库设置、Aone 入口注册、凭据配置和真实发包。

## 2. 现状盘点

当前仓库同时维护 8 个 Aone 入口、13 个 GitHub Actions workflow，以及约 1.35 万行 CI、发布脚本和回归测试。现有设计覆盖了日常 CI、首次公开迁移、常规晋级、外部 PR 导入、版本准备、独立证据复核、内网 anpm 和公共 npm/GitHub Release。

### 2.1 已具备的能力

- Aone 多语言任务片段和统一 `admission-gate`。
- GitHub 按目录选择任务，并对晋级 PR、`main` push 和手动运行执行全量检查。
- 固定版本工具链、固定 SHA 的 GitHub Action、无真实服务的离线测试。
- Node、CLI、Java、Go 安装包或源码包的独立消费者验证。
- 制品 `manifest.tsv`、`SHA256SUMS`、来源提交和运行编号绑定。
- 晋级、导入、发布和证据处理的大量离线安全回归。
- `.changes` 变更片段、独立包版本、共享发布批次和分包 CHANGELOG。

### 2.2 当前实际阻塞

- 公开晋级 PR 已能创建，但当前公开 CI 的 CLI 和 Go 检查失败；修复位于后续分支，尚未进入本方案基线。
- GitHub Dependency review 因仓库能力未正确接通而失败。
- 公开 `main` 保护、ruleset、auto-merge 和两个生产审批环境仍需授权后实时回读确认。
- anpm 官方非交互认证尚未核实，真实 `next` 和 `latest` 写入保持关闭。
- 多语言批次发布、受控团队身份和独立证据结果接入尚未完成真实平台验收。
- GitHub 尚无正式 Release；公共 npm 上不存在 `@wuying-team/wuying-sdk` 和 `@wuying-team/wuying-cli`。
- 根 LICENSE/NOTICE、npm scope ownership 和各语言正式维护责任仍未完成确认。

### 2.3 主要结构问题

1. 普通 CI、晋级和 anpm 发布重复执行同一套完整多语言检查。
2. 首次迁移和 Node 首发的临时入口与长期批次发布入口并存于主维护面。
3. GitHub 质量聚合检查依赖只允许晋级 PR 的策略检查，导致外部贡献和 Dependabot PR 天然显示红灯。
4. Aone push 分支白名单与 MR 事件类型可能漏掉 `codex/*` 等实际开发分支的后续提交，需结合平台事件语义验证。
5. 平台尚未接通的保护和身份已经形成大量活跃代码路径，维护面大于当前实际使用面。
6. CI/CD 负责人被迫处理包内测试时序、原生编译和 SDK fixture，所有权边界不清晰。

## 3. 重构原则

1. **一次构建，逐级验证**：`master` 对固定提交完整构建一次；晋级和发布消费其制品与认证记录，不在 Aone 重复构建。
2. **开发反馈与发布认证分离**：开发分支按影响范围快速检查，`master` 执行完整认证。
3. **包所有者提供稳定入口**：CI 调用包级约定命令，不在仓库级流水线复制业务测试逻辑。
4. **质量、策略、发布分离**：质量检查回答“代码是否通过”；晋级策略回答“是否允许进入公开 main”；发布门禁回答“是否允许写入分发渠道”。
5. **版本、批次、渠道分离**：版本属于包，批次关联多个包，npm/anpm/GitHub Release 是独立渠道状态。
6. **计划与结果分离**：审核后的发布计划不可变，实际发布结果单独记录。
7. **AI 默认执行，人审批关键风险**：常规开发和流程操作默认由 AI 完成；人不手填 SHA、运行编号和长参数，只审批绑定到不可变对象的一次性操作。
8. **先稳定再下线**：新链路完成真实验收前保留旧链路的只读或回退能力；验证完成后再删除重复入口。

## 4. 目标职责模型

| 角色 | 负责 | 不负责 |
| --- | --- | --- |
| SDK 所有者 | 包内构建/测试入口、公开兼容性、版本 bump、用户 CHANGELOG、发布坐标 | Aone/GitHub 编排、生产凭据和跨仓晋级实现 |
| CI/CD 负责人 | Runner、缓存、任务图、聚合门禁、制品、来源证明、晋级、发布框架和平台配置 | 修改 SDK 业务实现以让流水线通过 |
| AI Agent | 失败归因、变更范围判断、片段和 Release Notes 草稿、预演、证据汇总、获授权后的任务触发和跟踪 | 自行批准发布、修改保护规则、读取个人凭据、跳过失败 |
| 独立评审人 | 公开范围、破坏性变更、晋级和正式发布审批 | 用口头确认替代机器证据 |

CI 失败应自动归属到包所有者或 CI/CD 负责人。包内测试、API parity 和业务 fixture 失败归包所有者；Runner、缓存、制品、权限和编排失败归 CI/CD 负责人。

### 4.1 AI-first 标准工作方式

标准开发发布链路不要求人持续盯流水线或复制参数：

1. AI 从最新内网 `master` 创建任务分支，读取仓库约定并完成代码或 CI 修改。
2. AI 运行本地检查，生成用户变更片段草稿、影响范围和风险摘要。
3. AI 推送任务分支、创建内网 MR、持续读取 CI 结果并在任务授权范围内修复；无法安全修复时标记 `needs_attention`。
4. 所有检查通过后，AI 生成“开发 MR 合并审批卡”。人确认业务方案、兼容性和变更范围后点击一次批准；平台合并并自动启动 Certification。
5. 普通源码同步由 AI 根据 Certification 生成“公开晋级审批卡”。人确认公开范围、许可/安全结论和目标提交后点击一次批准；AI 触发 Promote，并跟踪 GitHub PR 到检查完成和受保护合并。
6. 需要正式发布时，AI 从已合入 `master` 的未消费片段生成准确版本、CHANGELOG、Plan 和 Release MR。人通过“版本计划审批卡”确认各包版本、breaking/Migration、渠道和 Release Notes 后合并 Release MR。
7. AI 对包含版本信息的 Release commit 重新取得 Certification，并按公开晋级审批将相同 tree 晋级到 GitHub。
8. 公开 Release commit 和原制品全部就绪后，AI 生成“正式发布审批卡”。人确认准确 Q、版本、tag、渠道和制品摘要后点击一次批准；AI 触发受保护发布并持续回读各渠道，最终提交 Result。

人处理的是四类关键决定：开发 MR 合并、版本计划、公开晋级和正式发布。普通源码同步不需要版本计划或正式发布审批；一个已经完成业务合并的常规发布批次只需要版本计划、公开晋级和正式发布三个后续审批。破坏性版本、许可变化、首次开通分发渠道和安全例外可以增加独立审批，但不能让所有日常步骤都退化成人工操作。

### 4.2 审批必须绑定不可变对象

审批不是一个可以被 AI 自行设置的布尔参数。每次审批至少绑定：

- 操作类型：`merge-internal`、`approve-release-plan`、`promote-public`、`publish-release` 或受控 `import-external`；
- 仓库、来源完整 SHA、tree SHA、目标分支和目标平台；
- Certification digest，发布时另绑定 Plan digest、版本、tag、渠道和制品摘要；
- 发起 Agent/task ID、批准人、批准时间、有效期和单次使用的 operation ID；
- 本次允许的写入范围，例如只创建 MR、允许受保护自动合并、只发布指定版本。

来源提交、Plan、制品、目标或渠道发生变化时原审批自动失效。AI 不得把旧审批移用于新提交，也不得通过重新运行任务扩大审批范围。

### 4.3 审批卡片

人看到的是结构化摘要和少量按钮，而不是流水线参数表。审批卡至少显示：

- 要执行什么、为什么现在可以执行；
- 代码/MR/Release Plan 链接及变更摘要；
- S/P/Q、tree、Certification 和制品摘要；
- 通过、失败、跳过的检查，已知限制及责任人；
- 版本、tag、目标渠道、是否 breaking、Migration 和回退方式；
- 准确权限范围和审批失效条件。

按钮只提供“批准本次操作”“拒绝”“要求修改”。所有 SHA、run ID、artifact ID、版本和渠道由 AI 从可信 API 填充并由 CI 再校验，人无需复制粘贴。

## 5. 目标流水线架构

源码开发和正式版本发布是两条相关但不同的链路。普通开发合入后可以晋级公开源码，不代表产生新包版本；只有 Release MR 才消费片段、修改版本和生成发布信息。

### 5.1 源码开发与公开同步

```text
AI 开发分支 / MR
    │
    ├─ 修改源码、测试或 CI
    ├─ 用户可感知变化提交 .changes/<id>.md
    ├─ Change CI：按影响范围快速检查，无生产身份
    ├─ [人审：开发 MR 合并]
    ▼
内网 master（开发提交 S-dev）
    │
    ├─ Certification：完整检查 + YY + 制品 + certification.json
    ├─ [人审：公开晋级]
    ▼
Promote：核验证书与 tree，创建 GitHub promote PR（P-dev）
    │
    ├─ GitHub Public CI：兼容性 + CodeQL + Dependency review
    ▼
公开 main（Q-dev，tree(S-dev)=tree(P-dev)=tree(Q-dev)）

结果：公开源码已同步；.changes 仍等待未来 Release MR 消费，不自动升版本或发包。
```

### 5.2 正式版本与发布信息

```text
AI 发起发布准备
    │
    ├─ 读取未消费的用户 .changes
    ├─ 按发布单元计算 major/minor/patch
    ├─ 更新各包版本文件和锁文件
    ├─ 生成各包 CHANGELOG
    ├─ 生成 releases/<batch>/plan.json
    ├─ 生成 releases/<batch>/notes.md
    ├─ 创建 release/<batch> 内网 MR
    ├─ [人审：准确版本、breaking/Migration、渠道和 Release Notes]
    ▼
内网 master（Release commit S-release）
    │
    ├─ Certification：全量检查 + YY + 最终版本制品
    ├─ certification.json 绑定 S-release/tree/版本/制品摘要
    ├─ [人审：公开晋级 Release candidate]
    ▼
Promote → GitHub promote PR（P-release）
    │
    ├─ GitHub Public CI / Security
    ▼
公开 main（Q-release，tree(S-release)=tree(P-release)=tree(Q-release)）
    │
    ├─ Release preflight：核对 Q、Plan digest、版本、tag 和原制品
    ├─ [人审：正式发布到指定渠道]
    ▼
按渠道发布
    ├─ npm / anpm / GitHub Release 独立写入和回读
    ├─ 创建包级 tag 与批次 tag
    ├─ 生成 releases/<batch>/result.json
    └─ AI 创建只含 Result 的归档 MR，将 S/P/Q、URL、摘要和渠道状态写回内网

结果：Plan 表示批准发布什么，Result 表示实际上在哪些渠道发布成功。
Result 归档 MR 仅允许修改当前批次的 `result.json`，平台复核 schema、Plan digest、远端回读和文件白名单后由可信机器人自动合并，不新增业务审批；校验失败或出现非白名单修改时才转人工。Result 随下一次普通源码晋级同步到 GitHub，不回写或改动已经发布的 Q。
```

### 5.3 Change CI：开发快速反馈

触发：开发分支 push、MR 创建、MR 更新和重新打开。平台不支持可靠 MR 更新事件时，对所有存在 MR 的来源分支触发，不依赖 `feature/*` 等命名约定。

- 根据变更路径选择 Node、Go、Java、CLI、Android、iOS、文档和契约任务。
- `.github/`、`.aoneci/`、`scripts/ci/`、`scripts/release/`、根工具链和跨包清单变化触发 common 全量。
- 只生成供调试的短期制品；不生成可发布认证。
- 聚合结果只表达质量，不混入“是否允许直接合并 GitHub main”的策略判断。
- 目标反馈时间：单包变更 P50 不超过 10 分钟；具体 SLO 在取得实际运行基线后确认。

### 5.4 Certification：`master` 完整认证

触发：内网 `master` push，按提交 SHA 去重；同一 SHA 只允许一个有效认证结果。

- 执行全部语言、兼容矩阵、跨语言契约、文档、文档站、变更信息和 YY 扫描。
- 构建所有当前支持的交付制品并完成独立消费者验证。
- 输出不可变 `certification.json`，至少包含：
  - 仓库、提交 SHA、tree SHA、流水线和 attempt；
  - 每个必需任务的真实结果和工具链版本；
  - 每个制品的 artifact ID、文件清单、大小和 SHA-256；
  - YY 扫描目标、模式和结果；
  - 配置版本或 schema 版本；
  - 创建时间、失效时间和是否允许晋级。
- 认证失败只修复后生成新提交，不对失败提交签发可晋级结果。
- Aone Artifact 保留期不足以覆盖发布周期时，另行授权长期只读存储；不能用仓库变量冒充证据。

### 5.5 Promote：只做晋级，不重复构建

触发：人工或获本次任务授权的 Agent 固定已认证的 `master` 提交。

- 默认仅预演；正式步骤才获取限仓 GitHub App token。
- 校验认证记录的项目、入口、提交、tree、任务集合、状态、时效和制品摘要。
- 重新执行轻量来源检查、tree 等值、防回退、防覆盖和公开仓基线回读。
- 不再在 Aone 重新执行全部 SDK 构建；安全策略要求重新扫描时，只重跑明确要求的新鲜安全检查。
- 创建单提交 `promote/*` PR，保留 `Internal-Commit`、Aone 运行和 tree 信息。
- GitHub 仍执行公开环境检查，因为它验证的是公开 Runner、公开依赖解析和 GitHub 安全能力，不是重复发包构建。

### 5.6 GitHub Public CI：质量信号与晋级资格分离

- `CI / Quality`：外部 PR、Dependabot PR 和晋级 PR 均可获得真实绿色或红色质量结论。
- `Promotion eligibility`：仅判断同仓 `promote/*`、Bot、单一审计提交和 trailer。
- 优先通过 GitHub ruleset 的更新限制、受保护环境或可条件化的合并机制限制公开 `main` 只能接受晋级结果，而不是让外部 PR 的质量聚合故意失败。
- 若 GitHub 当前能力无法安全替代 required check，保留策略失败，但在 UI 和文档中明确区分，不让 `CI / Quality` 一同变红。
- 先启用并验证 Dependency graph/Dependency review，再把它作为正式 required check；不能通过删除安全检查取得绿色。

### 5.7 Release：只分发审核版本和原制品

- 固定公开提交 Q、对应 Certification、GitHub CI run 和已审核 Release Plan。
- 不执行项目构建，只验证、下载和分发原制品。
- 公共 npm、anpm 和 GitHub Release 分渠道执行和回读，写入前后均绑定版本、包名、摘要和来源。
- 各生产环境保留独立审批、防自批、禁止管理员绕过和唯一 `main` 来源。
- 同版本已存在且摘要不一致时停止；不覆盖 tag、附件或已发布包。
- 最终将实际结果写入经过确定性校验的 `result.json`，而不是只留在短期 Artifact；正常归档由可信机器人自动合并，异常才转人工。

### 5.8 External import：保持独立信任边界

- 公开 PR 仅运行无密钥 GitHub CI。
- 维护者或获授权 Agent 固定 PR number 和完整 head SHA，先预演再创建内网导入分支和 MR。
- 不在 GitHub Actions 中连接内网，不执行候选仓库钩子，不自动解决冲突或合并。
- 内网评审、Certification 和 Promote 完成后，机器人在原公开 PR 关联最终晋级结果并关闭原 PR。

## 6. 流水线入口收敛

### 6.1 Aone 目标入口

| 目标入口 | 触发 | 用途 |
| --- | --- | --- |
| `ci-change.yml` | push/MR | 按影响范围快速检查 |
| `ci-certify.yml` | `master` push | 全量认证、YY、发布制品和证书 |
| `promote-github.yml` | MANUAL/AGENT | 消费认证并创建公开晋级 PR |
| `import-github-pr.yml` | MANUAL/AGENT | 公开贡献受控导入 |
| `release.yml` | MANUAL/AGENT | 版本准备、anpm 渠道发布和结果归档 |
| `release-evidence-check.yml` | 可信独立入口 | 仅在平台无法让主发布入口安全回读时保留 |

迁移完成后：

- `bootstrap-github.yml` 移入历史目录或删除活跃注册；首次迁移已完成，不继续作为日常入口维护。
- `security-scan.yml` 可继续作为平台独立任务，但结果必须汇入 Certification，不再让维护者手工拼接两个成功记录。
- `publish-node-anpm.yml` 合并为 Release 的 anpm 渠道，不再重复全量 CI。
- `release-prepare.yml` 的生成能力合并进 Release，写身份仍与无凭据生成步骤隔离。

### 6.2 GitHub 目标入口

保留 `ci.yml`、`security.yml`、`release.yml` 及包级 reusable workflow。首发完成且通用批次入口真实验收后删除 `publish-node.yml`，避免两套公共 npm 状态机长期并存。

## 7. 版本、CHANGELOG 与 Release v2

### 7.1 概念分离

- **Package version**：属于 `js-sdk`、`cli`、`java-sdk` 或 `go-mobile`。
- **Batch ID**：例如 `20261208.1`，只用于关联一次协调发布，不代替包版本。
- **Channel**：npm、anpm、GitHub Release、未来 Maven/Go tag，状态独立。
- **Plan**：发布前审核的版本、片段和制品要求，批准后不可变。
- **Result**：发布后各渠道真实回读结果，可以是 `completed`、`partial` 或 `failed`。

### 7.2 建议目录

```text
releases/
└── 20261208.1/
    ├── plan.json       # 审核后的不可变计划
    ├── notes.md        # 面向评审人的批次摘要
    └── result.json     # 发布后提交的真实结果；发布前不存在
```

`plan.json` 至少记录准备基线、包版本、previous version、bump、用户片段摘要、必需渠道、包级 tag 和预期制品名。Plan 不能写入包含自身的最终 Release commit，避免自引用；合并后的 S 由 Certification 绑定。`result.json` 至少记录 S/P/Q、共同 tree、Plan digest、Certification、GitHub CI、Release URL/ID、各渠道状态、远端摘要、时间和审批引用。

### 7.3 状态机

```text
draft ──审核──> approved ──写渠道──> completed
  │                  │                 ▲
  └─> superseded     ├─> partial ──────┤
                     └─> failed ──恢复同批次
```

- `draft` 不占用版本和片段，可被更新或替代。
- `approved` 计划进入 `master` 后锁定，建立下一版本基线。
- 发生任何正式渠道写入后不得 supersede，只能恢复同批次并记录 partial/failed。
- 只有实际完成的渠道才能写入 verified；预演、preview 和上传文件不能冒充正式发布。
- 当前实现把 `planned` 直接作为已消费历史，应改为上述显式状态。

### 7.4 变更片段

活跃 `.changes/` 只保存会进入用户版本信息的变更：`major`、`minor`、`patch`，以及确实需要随正式版本告知用户的文档或弃用说明。

- CI、测试 fixture、Runner、审计脚本和内部文档变更不再为四个包创建 `none/internal` 活跃片段。
- 如需运维审计，使用独立 MR 标签或 `ops-changes`，合并后自动归档，不参与包版本计算。
- AI 可根据 diff 生成片段草稿和 bump 建议；对应 SDK 所有者批准兼容性等级和用户说明。
- Release MR 消费片段后从活跃目录删除；Plan 保存 ID、原路径、SHA-256 和渲染后的说明。Git 历史和 Plan 已足以追溯，不再复制多层相同正文。
- 安全片段只包含可公开摘要，未公开漏洞材料继续留在受控系统。

### 7.5 CHANGELOG

每个发布单元保留独立 CHANGELOG，不建立重复的全仓用户 CHANGELOG。生成器按分类聚合，不为每个片段重复标题：

```markdown
## 1.1.0

### Added
- 新增……

### Fixed
- 修复……

### Breaking changes
- 变更……

### Migration
- 迁移步骤……
```

- 只记录用户可感知的公开行为、兼容边界和迁移要求。
- CI、测试和发布基础设施细节放入 Plan 内部摘要或 MR，不进入用户 CHANGELOG。
- GitHub Release Notes 从 Plan 和各包 CHANGELOG 派生，不能从 commit 标题或 AI 猜测事实。
- AI 负责合并同类项、压缩表达和生成初稿，SDK owner 审核技术准确性。

### 7.6 标签和渠道

保留批次标签 `release/<batch>`，同时为真正发布的包创建版本标签：

- `js/v1.0.0`
- `cli/v0.1.0`
- `java/v0.1.0`
- 若未来直接支持当前 monorepo Go module：`packages/go-sdk/v0.1.0`

Node 公共完成条件为 npm 与 GitHub Release；anpm 作为独立内网渠道，不应因认证未接通而阻止公共版本完成。批次允许显示 `public-complete/internal-pending`，但不能把部分渠道成功描述为全部完成。

### 7.7 当前首发迁移

截至 2026-12-08，首发计划 `20261202.1` 仍为 `planned`，GitHub 无正式 Release，公共 npm 无对应包。执行迁移前还需只读回读 anpm stable，确认没有任何正式 `1.0.0` 写入。

若所有正式渠道均未写入：

1. 将旧计划标记为 `superseded`，保留“未发生正式写入”的可验证原因。
2. 生成新的首发 Plan，JS 仍为 `1.0.0`；未公开版本不因预发布期间提高 Node 最低版本而直接跳到 `2.0.0`。
3. 将 Node `>=22.12.0`、当前真实 API、包名和迁移要求写入首版 CHANGELOG。
4. 将 `node-first-release` 和 `node22-support` 的用户信息折叠进首版；不把 Node 22 支持边界当成从已发布 1.x 到 2.0 的变化。
5. 将现有 CI/internal `none` 片段迁出用户发布队列。
6. 首发完成后删除 `first-release.mjs` 和专用 `publish-node.yml`，后续只保留统一发布状态机。

如果任一正式渠道已经存在 `1.0.0`，立即停止上述折叠，按已发布契约重新计算下一个版本。

## 8. AI-first 工作流与机器契约

AI 是默认操作方，但不进入门禁判定和独立审批核心。流程不能依赖某次对话上下文、AI 自己记住的 SHA 或对网页文本的脆弱解析；每一步都必须有稳定的机器接口、结构化输入输出、幂等 operation ID 和可恢复状态。

### 8.1 开发阶段

- 从平台读取任务范围、仓库、基线和允许操作，不从自然语言猜测额外权限。
- 自动创建任务分支和工作区，保留基线 SHA 与任务 ID。
- 根据 diff 和所有权图判断受影响发布单元。
- 运行对应本地检查，生成 `.changes` 草稿和 bump 建议。
- 读取失败日志，输出“失败任务、首个根因、责任包、建议复现命令、是否基础设施问题”。
- 创建或更新内网 MR，响应评审意见并持续跟踪到 CI 绿色或 `needs_attention`。
- 不自动修改 SDK 业务实现，除非用户明确授权修复。

### 8.2 晋级阶段

- 查询 `master` 最新 Certification，校验提交、时效和失败项。
- 生成一页式晋级报告：S、tree、制品、YY、公开基线、预计 PR 和待人工确认项。
- 请求绑定 S/tree/Certification 的一次性公开晋级审批，不要求人填写 SHA。
- 获批后使用 operation ID 触发正式晋级，写能力只允许创建本次分支和 PR；需要受保护自动合并时审批范围必须明确包含。
- 跟踪到 PR 创建、检查完成或需要人工处理，不把“已创建 PR”描述为“已晋级完成”。

### 8.3 发布阶段

- 汇总未消费用户片段，起草版本、CHANGELOG、迁移说明和 Plan。
- 检查旧批次、远端现有版本、tag、渠道和制品摘要。
- 请求绑定 Q、Plan digest、准确版本、tag、渠道和制品摘要的一次性发布审批。
- 获批后触发正式写入；生产身份由平台按阶段短时签发，AI 不持有长期 token。
- 发布后回读各渠道，生成 `result.json` 候选和面向人的完成报告。

### 8.4 机器可读操作协议

每个长流程都使用统一状态，而不是让 AI 从日志猜进度：

```text
planned → running → awaiting_approval → approved → running
                                      └→ rejected
running → succeeded | failed | needs_attention | canceled
```

操作记录至少包含：

```json
{
  "schemaVersion": 1,
  "operationId": "immutable-idempotency-key",
  "taskId": "agent-task-id",
  "operation": "promote-public",
  "source": {"commit": "<40-hex>", "tree": "<40-hex>"},
  "target": {"repository": "wuying-team/wuying-sdk", "branch": "main"},
  "evidence": {"certificationSha256": "<64-hex>"},
  "approval": {"status": "awaiting_approval", "expiresAt": "<timestamp>"},
  "status": "awaiting_approval"
}
```

- `plan` 与 `execute` 是不同操作；execute 必须引用已审核 plan digest。
- 同一 operation ID 重试只允许回读或继续相同对象，不创建第二个分支、MR、tag、Release 或包版本。
- 读操作和明确幂等检查可自动重试；push、创建 MR、发包等写入超时必须先精确回读。
- 错误提供稳定 code、责任域、是否可重试、所需人工动作和脱敏诊断，不只输出自然语言日志。
- 平台通过事件或回调唤醒 AI；轮询只作为受限回退，并记录最后 cursor。
- AI 或工作进程重启后可仅凭 task ID、operation ID 和平台状态继续，不依赖原对话仍在内存中。

### 8.5 建议新增的机器入口

- `make ci-change`：按变更范围运行开发检查。
- `make ci-doctor`：汇总本地或下载的任务结果，不修改源码。
- `ci status --operation <id> --json`：读取统一任务、检查、审批和下一动作。
- `ci approve-request --operation <id> --json`：生成审批卡，不自行批准。
- `promote plan|execute --operation <id> --json`：预演和执行公开晋级。
- `make release-plan BATCH=...`：确定性生成 Plan/CHANGELOG 候选。
- `make release-verify BATCH=...`：验证 Plan、版本、片段、tag 和结果。
- `release execute --operation <id> --json`：按已批准 Plan 执行指定渠道并回读。

AI 只调用这些稳定入口，不把长段平台实现复制进提示词。

### 8.6 权限与审计

- AI 开发身份只能写任务分支和 MR，不能直推 `master` 或 GitHub `main`。
- 晋级和发布能力由平台在审批后按 operation ID、目标和有效期短时签发；任务结束立即失效。
- 发起 AI、批准人和实际写入身份分别记录；AI 作者不能成为独立批准人。
- 审计保存任务输入、不可变对象、审批决定、工具调用结果和外部对象映射，不保存不必要的完整提示词、原始凭据或模型内部推理。
- Agent 真实触发身份必须保留，不能把 `AGENT` 改写为 `MANUAL`；单独的 `agent_task_approved=true` 布尔值逐步替换为平台签发的一次性批准记录。
- 人可以随时拒绝、撤销尚未使用的批准或停止任务；已经公开的包、tag 和 Release 不自动删除或覆盖。

## 9. 分阶段实施

### Phase 0：稳定现有公开基线

交付：

- 将 CLI GCC Toolset 和 Go 测试性能修复合入 `master`，重新晋级并确认公开 CI 通过。
- 启用并验证 GitHub Dependency graph/Dependency review。
- 回读 main 保护、ruleset、生产环境和 App 权限，记录实际差异。
- 冻结新增首发专用入口，未完成本方案前不继续扩展双轨状态机。

退出条件：一个普通晋级 PR 的 CI、Security 和人工评审可以按现有流程完整通过。

### Phase 1：统一任务契约与所有权

交付：

- 为每个包定义稳定的 `check`、`package`、`consumer-verify` 契约及 owner。
- 建立路径到任务、任务到 owner 的机器清单。
- 定义 operation、状态、错误、审批卡和一次性批准记录 schema，让 AI 不依赖页面和手工参数。
- 修复 Aone 分支/MR 更新触发缺口。
- 将 GitHub `CI / Quality` 与 `Promotion eligibility` 分开。

退出条件：单包 MR 只运行必要任务，失败能自动归属；common 变化仍全量；AI 可以通过结构化接口创建 MR、跟踪检查并生成内网合并审批卡。

### Phase 2：Certification 与制品复用

交付：

- 新增 `ci-certify.yml` 和 `certification.json` schema。
- `master` 一次生成全量制品、YY 结果和认证记录。
- Promote 改为消费认证，不再重复 Aone 全量构建。
- 建立证据过期、attempt 替换和摘要不一致的拒绝测试。

退出条件：同一 S 只有一套可发布制品；晋级任务没有 SDK 构建步骤。

### Phase 3：Release v2

交付：

- 引入 Plan/Result 分离、显式状态机和渠道独立状态。
- 将用户片段与 ops/internal 变更分离。
- 修正 CHANGELOG 聚合、包级 tag 和 Go tag 策略。
- 按 7.7 节处理尚未正式发布的首发计划。
- 使用统一 `release.yml` 完成一次 dry-run 和一次获批真实验收。

退出条件：仅查看仓库 Plan/Result 和公开 Release 即可回答每个包在哪些渠道发布了什么版本及其来源。

### Phase 4：AI 辅助与可观测性

交付：

- `ci-doctor` 结构化结果、责任归属和复现命令。
- AI 生成变更片段、内网合并卡、晋级卡、发布卡和发布结果候选。
- 接入 operation ID、事件唤醒、暂停/恢复、一次性批准和短时能力签发。
- 失败分类、耗时、重复运行、缓存命中和制品复用指标。

退出条件：标准非破坏性开发发布链路除开发 MR 合并、版本计划、公开晋级和正式发布四类人工审批外可由 AI 连续完成；若业务变更已经合并，发布批次只剩后三类审批。维护者无需阅读全部原始日志即可判断根因和下一责任人；AI 不能越过任何生产门禁。

### Phase 5：删除旧链路

交付：

- 取消首次 bootstrap 活跃注册。
- 删除 `first-release.mjs`、`publish-node.yml` 和重复的 Node 专用发布状态机。
- 合并 anpm 与发布准备入口，删除 Promote/Publish 中重复全量构建。
- 将历史说明移入 archive，现行文档只描述 v2。

退出条件：不存在两条能发布同一包和版本的生产入口；回退只能复用相同来源和原制品，不能回到旧双轨写入。

## 10. 文件级迁移映射

| 当前文件 | 目标处理 |
| --- | --- |
| `.aoneci/pipeline-ci.yml` | 拆分或参数化为 Change CI 与 Certification |
| `.aoneci/security-scan.yml` | 保留独立执行能力，结果汇入 Certification |
| `.aoneci/promote-github.yml` | 删除重复构建，消费 Certification |
| `.aoneci/bootstrap-github.yml` | 首迁确认完成后退出活跃注册并归档 |
| `.aoneci/publish-node-anpm.yml` | 合并为 Release 的 anpm 渠道 |
| `.aoneci/release-prepare.yml` | 生成能力并入 Release，身份隔离保留 |
| `.aoneci/release-evidence-check.yml` | 视平台可信执行能力保留或简化 |
| `.github/workflows/ci.yml` | 拆分质量聚合和晋级资格 |
| `.github/workflows/security.yml` | 接通 Dependency review，保留 CodeQL |
| `.github/workflows/publish-node.yml` | 首发完成后删除 |
| `.github/workflows/release.yml` | 成为唯一公共发布入口 |
| `scripts/release/first-release.mjs` | 首发完成后删除 |
| `scripts/release/release-plan.mjs` | 升级 schema、状态、片段和 CHANGELOG renderer |
| `scripts/release/batch-release.py` | 统一渠道回读并输出 Result |
| `.changes/` | 只保留用户发布片段，内部变更移出活跃队列 |
| `releases/*.json` | 迁移为 `releases/<batch>/{plan,result}.json` |

## 11. 验收指标

- 单包开发变更不再默认运行全部语言任务。
- 标准非破坏性版本从开发到发布需要开发 MR 合并、版本计划、公开晋级和正式发布四类人工审批；业务变更已合并后，发布批次只需后三类审批，不要求人手填 SHA、run ID 或 artifact ID。
- AI/Runner 重启后能按 operation ID 恢复任务，不能重复创建分支、MR、tag、Release 或包版本。
- 所有审批都绑定不可变 commit/tree、证据摘要、目标、权限范围和有效期；对象变化后自动失效。
- `master` 每个 SHA 最多产生一套可晋级 Certification 和可发布制品。
- Promote 和 Release 中 SDK 构建次数为零。
- 所有发布制品都能追溯到 S/P/Q、CI run、artifact ID 和 SHA-256。
- 外部 PR 的质量聚合不因“不是晋级 PR”而显示伪失败。
- 任何正式发布都同时存在审核 Plan 和回读 Result。
- 用户 CHANGELOG 不包含 Runner、测试 fixture、流水线网络和审计脚本细节。
- `none/internal` 不再堆积在用户版本队列。
- 同一包和版本只有一个生产写入口。
- 无生产凭据任务可以完成全部预演、构建和验证。
- 人工等待、AI 运行、CI 运行和外部平台等待时间可以分别度量，便于优化真正的瓶颈。

## 12. 回退策略

- 每个 Phase 独立合并；没有完成远端验收前，不删除上一阶段只读能力。
- 新旧入口并存期只允许一个入口具备生产写开关，避免双写。
- 新 Certification 失败时回退到现有完整准入，但不得复用不匹配的旧制品。
- Release v2 失败时保留已写渠道和 Result，恢复同批次；不撤回、覆盖或改写公开版本。
- 任何发现版本已在远端存在、摘要不一致或来源无法证明时立即停止，由维护者决定新版本，不自动覆盖。

## 13. 本分支首批工作范围

本分支首先完成方案评审和基础 schema 设计，不在一次变更中同时切换全部生产流水线。建议首批实现按以下顺序提交：

1. 本方案及决策记录。
2. 任务/owner 清单、operation/approval schema 和 Change CI 触发修正。
3. AI 创建 MR、读取检查、生成内网合并审批卡的结构化接口。
4. Certification schema、离线生成器和回归测试。
5. Promote 消费 Certification 的预演模式及公开晋级审批卡。
6. Release v2 schema、正式发布审批卡和旧首发迁移工具。

每一步都必须先有离线回归，再进行 Aone/GitHub 预演，最后单独申请真实平台配置和写入授权。

当前实现进度：

- 已新增 `ci/tasks.json`，统一路径、任务、owner、责任域、复现命令和 Certification 制品格。
- 已新增 `.aoneci/ci-change.yml`：自动触发安全默认全量，AI 可直接传入影响分析生成的 `run_*` 参数执行受影响任务；聚合门禁拒绝选中任务跳过和未选中任务意外执行。
- 已新增 operation、approval、Certification、Release Plan/Result schema 及 `scripts/ci/cicd_v2.py` 机器入口。
- 已新增 `.aoneci/ci-certify.yml`，完整检查通过后聚合原制品并签发 `certification.json`。
- 已新增 `.aoneci/promote-github-v2.yml`，只消费固定 Certification 并生成不可变晋级审批卡，不接触 GitHub 写身份。
- 已新增 `.aoneci/release-plan-v2.yml`，验证 Release MR 中的 Plan 并生成绑定候选 commit/tree 和 Plan digest 的版本计划审批卡。
- 已将 GitHub `CI / Quality` 与 `Promotion eligibility` 分离，普通公开 PR 不再因晋级资格显示伪质量失败。
- 已将 `.changes`、`releases` 和发布脚本移入独立 `Release contracts` 检查；业务 MR 的片段不再把所有语言任务误判为 common 全量。
- 已新增 Release v2 迁移预演和 Plan/Result 验证器；旧首发计划在远端事实确认前不迁移、不覆盖。
- 已新增 `.aoneci/result-archive-v2.yml`，只接受新增当前批次 `result.json` 的 MR，并固定校验 Plan、Plan digest、S/P/Q、包版本和渠道回读状态。
- 尚待真实平台验收：Aone 新入口注册与严格 lint、Certification Artifact 跨任务下载、一次性批准记录、Promote v2 写入、Release v2 渠道执行及 Result 自动归档。
