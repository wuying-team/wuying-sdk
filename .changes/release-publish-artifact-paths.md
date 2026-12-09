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

修复 Aone Release Publish 下载同次运行制品时重复拼接 `_output` 路径的问题，并统一候选、发布审计和消费者审计的固定目录契约；不改变 SDK 功能、包版本或发布审批规则。
