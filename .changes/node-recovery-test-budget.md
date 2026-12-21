---
schema: 1
packages:
  js-sdk: none
  cli: none
category: internal
breaking: false
---

为 600 条基线恢复的 IndexedDB 重型测试设置独立的 30 秒时限，避免受限 CI 并发时误触默认 5 秒超时，导致 Node 基线和兼容检查一起失败。保留全部恢复步骤、跨批次数据量和断言。

无需发布：仅调整单个测试用例的执行时限，不改变 SDK/CLI 运行时行为、公开 API、依赖、包版本、全局测试超时或检查范围。
