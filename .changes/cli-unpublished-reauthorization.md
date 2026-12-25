---
schema: 1
packages:
  cli: none
category: internal
breaking: false
---

为尚未完成的 CLI 单独发布批次增加确定性的换源重新授权申请：保留原计划摘要和版本，独立 Release CR 绑定新的来源与认证，发布前拒绝其他来源的不可变 npm/Release/标签对象。

无需发布：仅修复发布控制面的恢复能力，不修改 CLI/SDK 运行时、客户命令、依赖、已审核计划或原包。此能力合入本身不授权发包；仍须另行生成并审核本批重新授权申请，再使用新 Q 成功 CI 原包。
