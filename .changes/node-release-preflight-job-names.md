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

同步 Node 公共发布预检与重构后的 GitHub CI 作业名称，避免已通过的 `CI / Quality` 和 `Promotion eligibility` 被旧名称误判为失败。

本次仅修复发布门禁契约、测试和文档，不改变 SDK、CLI 或 npm 分发制品内容，因此无需发布新的版本。
