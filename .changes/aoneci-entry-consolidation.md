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

将 Code 平台的 Aone CI 从十六个用户入口收敛为八个稳定入口：Change CI 内置 YY，GitHub Promote 消费 Certification 并生成审批卡，Release Control 统一版本准备、计划和结果归档，Toolchain Maintenance 统一候选构建和验收。

无需发布：本次只调整内部 CI 编排、审批材料和平台任务生命周期，不修改 SDK/CLI 运行时源码、公开接口、依赖、版本或分发坐标，也不自动执行公开晋级和正式发布。
