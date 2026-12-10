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

修复 GitHub Node 制品在晋级合并提交上无法恢复内网来源映射的问题：制品构建保留足够的 Git 父提交深度，并由 CI 策略检查防止该契约退化。

无需发布：本次只修复发布制品的来源审计信息和流水线校验，不改变 SDK、CLI 的公开 API、运行行为、包内容或版本。
