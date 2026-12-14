# wuying-sdk AI-first CI/CD 与人工 Release CR

> 状态：Release CR 已落地；本阶段收口 Certification 主动晋级、GitHub 机器门禁和 npm/GitHub Release 自动发布。

## 1. 目标

把现有多层审批卡、手工参数和 Draft Release 审查身份收敛为一条容易解释的链路：AI 做重复劳动，确定性程序做版本和证据，人只在业务合入与正式发布内容两个关键节点决策。

非目标：本次不修改 SDK API、包名、版本算法、运行行为或公开范围策略；不让 Agent 直接发包；不为无业务变化制造版本。

## 2. 最终流程

```mermaid
sequenceDiagram
  participant Dev as 开发者
  participant Code as 内网 Code/Aone
  participant Agent as Aone Agentic
  participant Human as 发布维护者
  participant GH as GitHub
  participant npm as npm

  Dev->>Code: 业务 MR + change fragment
  Code->>Human: 选择性 CI 结果
  Human->>Code: 审批并合入（节点 1）
  Code->>Agent: master push
  Agent->>Agent: deterministic discover/prepare
  alt 全部 bump=none
    Agent-->>Code: no-op summary
  else 存在 publishRequired
    Agent->>Code: 创建 Release CR
    Code->>Human: 版本、文案、计划和摘要
    Human->>Code: 编辑/审批并合入（节点 2）
    Code->>Code: Certification(S) + 授权证据 + 原制品
    Code->>GH: 公开投影 PR(P)
    GH->>GH: 原生 checks/rules/auto-merge => Q
    GH->>npm: OIDC 发布固定原包
    npm-->>GH: 无写凭据消费验收
    GH->>GH: 创建正式 Release + Assets
  end
```

## 3. 信任边界

- 内网 `master` 是源码和发布决策的唯一事实源；GitHub 是不含排除路径的公开投影。
- `release-plan.mjs` 是版本、批次、包选择和生成文件的唯一算法实现。Agent 和流水线不得复制算法。
- Release CR 合并是生产发布授权；Certification 是机器合格证，不是第三次人工点击。
- Promotion App 只能创建分支/PR并请求 auto-merge，不能管理规则或绕过保护。
- GitHub Actions 只分发 Certification 对应的原制品，不从公开源码重建发布包。
- Certification 成功后通过同步 Aone `use-pipeline` 主动调用晋级；GitHub `CI` 成功通过 `workflow_run` 自动级联发布。两处都只复用上游固定提交和制品，不增加人工审批。
- GitHub 投影 PR 不设人工 Approval；所有 PR 都运行 `Promotion eligibility`，普通 PR 必须导入内网。npm Environment 也不设 Reviewer。

## 4. Release CR 契约

Release CR 必须展示：来源提交、批次、每包旧/新版本、bump、用户说明、迁移说明、片段路径与 SHA-256、Release Plan SHA-256 和生成文件列表。

Release CR 合并后生成内部 `release-authorization.json`，绑定 CR 编号/URL、reviewer、批准/合并时间、approved head、`internalCommit`/`internalTree`、batch、plan digest、fragment digests、正式单元、版本和渠道。

授权文件只作为内网 CI Artifact，不进入 GitHub。批准 head 必须是合并提交父节点；计划或片段的任意字节变化使验证失败。相同授权/制品重试不新增人工审批。

## 5. Agentic Pipeline 与 Skill

- Pipeline：`.aoneci/agentic/release-prep.md`。
- Skill 源码：`.aoneci/skills/wuying-sdk-release/SKILL.md`；当前以个人 SkillHub 包 `liangxinyi-lxy-wuying-sdk-release` 发布，由 Pipeline 安装。团队平台建立后的无前缀包迁移步骤见 [SkillHub 团队 Skill 迁移方案](skillhub-organization-migration-plan.md)。
- 无额外 MCP/Plugin：基础 `a1`、仓库工作区和 `cr` side effect 已满足需求，减少安装失败与权限面。
- Agent 最多生成一个 CR；无发布变化或旧批次未完成属于成功的 no-op/blocker，只写 summary；证据不一致、非法输入或工具异常才失败。
- 私有目录、GitHub、npm 和生产凭据不在 Agent 工作区/网络权限内。

## 6. 不部署 GitHub Agentic Workflows

GitHub 不拥有完整内网上下文，无法看到公开排除内容，也不是版本决策源。部署第二套 Agent 会造成双控制面、决策漂移、额外模型与凭据成本，以及公开文本提示注入风险。GitHub 侧任务均为确定性动作，Actions、CodeQL、Dependabot 和仓库规则已经足够。

允许的未来用途仅限无生产权限的公开 Issue/PR 辅助，不得决定版本、修改 Release Plan、晋级或发布。

## 7. 迁移

1. 合入 `discover`、授权契约、Agentic Pipeline、Skill 和文档。
2. 发布 SkillHub 版本并验证 Agentic no-op、blocker 和单 CR 三条路径。
3. 退役旧 Release Control 和独立 evidence check；旧首发 publish workflow 只保留到 `1.0.0` 完成验收。
4. `1.0.0` 完成后从活动配置中移除 `WUYING_ARCHIVE_GH_READ_TOKEN`、Draft Release 和运行时保护规则复刻。
5. 保留 Promotion App，由 Certification 通过同步 `use-pipeline` 主动调用，不再重跑全量 CI 或等待晋级审批卡；合并只依赖 GitHub 原生 checks/rules/auto-merge。
6. 用真实待发布片段跑 Release CR；若旧批次尚未完成，先恢复/验收/归档旧批次，不得跳过。
7. 合并 Release CR 后完成 Certification → automatic promotion → GitHub CI → automatic npm → consumer → formal Release 的真实验收。JS SDK 公开完成只要求 npm 和 GitHub Release；anpm 不再是必需渠道。

过渡边界：旧首发使用单仓库、24 小时、只读用途身份回读既有 Draft 和附件，不能写 Git、规则或 Release；`1.0.0` 验收后立即撤销。最后一个旧保护规则下的晋级 PR 在六项机器检查通过后，删除 GitHub Required Approval，让已请求的 auto-merge 生效。随后以独立内网 MR 删除首发入口并把保护契约收紧为“不允许人工 Review 要求”，避免过渡前后的契约互锁。

公开投影回归边界：公共 CI 不读取被排除的 Agentic/Skill 源码；内网 CI 单独验证这些配置，并物化真实公开快照运行公共 CI 与文档检查。GitHub API 只读回读有界重试；auto-merge 仅在权威回读明确确认未生效且对象未变化时重放。

## 8. 验收

- 全部 `none`：Agentic 成功 no-op，无分支、CR、tag、包或 Release。
- 真实业务片段：只选择需要发布的单元；JS 更新按既有规则联动已发布 CLI。
- 人可在 Release CR 中看见并修正文案；生成字段变化使旧批准失效。
- Certification 精确绑定授权、S/tree、工具链和每份原制品。
- `project(S)=tree(P)=tree(Q)`；排除目录和内网 Agentic 文件不在 GitHub。
- 物化公开快照内 `make check-ci-public` 与 `make check-docs` 均通过。
- npm OIDC 发布后先做无写凭据安装，再创建非 Draft GitHub Release；Assets 摘要与原制品一致。
- `1.0.0` 归档后的全仓活动配置不再引用 `wuying-sdk-release-auditor` 或 `WUYING_ARCHIVE_GH_READ_TOKEN`。
- 失败重跑不覆盖版本、tag、Release 或附件；未知写结果先回读。

## 9. 回退

Agentic 失败时不产生写操作，维护者可人工调用同一 `discover/prepare` 程序并创建 Release CR；不得手工计算版本。Certification、晋级或发布失败时保留相同 S/plan/artifact 重跑。已经发布到不可变包仓的版本不回滚，只能通过新 Release CR 发布补丁。
