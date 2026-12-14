---
schema: 1
packages:
  js-sdk: none
  cli: none
  java-sdk: none
  go-mobile: none
category: internal
breaking: false
---

将发布控制面收敛为内网 AI 生成、人工审核的 Release CR：版本、批次、变更片段和制品仍由确定性程序计算，Release CR 合并后才允许 Certification、GitHub 晋级及正式发布。公共 npm 验收通过后一次性创建正式 GitHub Release 和附件，不再建立 Draft Release，也不再需要独立的 GitHub 发布审查机器人或只读 token。

无需发布：本次只重构 CI/CD 编排、授权证据、发布工具和运维文档，不修改 SDK/CLI 的运行时源码、公开 API、依赖、包名、版本或用户行为。
