# Aone CI 入口

当前流程以 [AI-first CI/CD 与人工 Release CR](../docs/cicd-ai-first-release-plan.md) 为准。

## 活动入口

- `ci-change.yml`：业务 MR/push 的选择性检查与 YY。
- `agentic/release-prep.md`：`master` 合入后调用 `wuying-sdk-release` Skill；无发布变化 no-op，有发布变化最多创建一个 Release CR。
- `ci-certify.yml`：Release CR 合并提交的全量检查、工具链证据、原制品和 Certification；成功后同步调用 GitHub 晋级。
- `publish-node-anpm.yml`：过渡期内网 Node 分发；仍保留受控运行开关，待首次新链路验收后再改为直接消费父 Certification 制品。
- `promote-github.yml`：只接受 Certification 通过 `use-pipeline` 发起的 `USED` 子运行，不重跑全量 CI；生成公开投影、创建 GitHub PR 并请求原生 auto-merge。
- `import-github-pr.yml`：把外部贡献受控导回内网。
- `toolchain-sync.yml`：固定 CI 工具链候选与验收。

旧 `release-prepare.yml` 和 `release-evidence-check.yml` 已退役。`publish-node.yml` 仅在尚未完成的 `1.0.0` 首发迁移期间临时保留，验收并归档后立即删除；后续版本统一由 `release.yml` 处理。版本准备由 Agentic Pipeline 协调确定性 `release-plan.mjs` 完成；Release CR 是长期发布决策，不再用额外 execute/approved 参数重复审批。

## 身份边界

- Change/Certification 不持有 GitHub 或包仓写身份；只有成功父运行才能级联进入晋级写任务。
- Agentic 只能创建内网 CR，不能合并、晋级或发布；工作区和网络拒绝私有排除目录、GitHub 与 npm。
- Promotion App 只写目标 GitHub 仓库的内容、工作流和 PR，不拥有规则管理或 bypass 权限。
- GitHub 发布使用 Actions token 上传正式 Release，npm 使用 OIDC；不使用 Draft Release auditor 或长期 npm token。

## 校验

修改 YAML 后必须展开 include 并运行 `a1 ci yaml lint ... --strict`。Agentic Markdown 使用 Aone Agentic 校验接口/CLI 验证；仓库测试还会检查 side effect、工作区、排除路径、无 auditor token 和正式 Release 契约。

仓库文件存在不代表平台入口、SkillHub、Secret、OIDC 或 GitHub 规则已接通；真实切换须在合并后回读 Pipeline、CR、Certification、PR、包版本和 Release。
