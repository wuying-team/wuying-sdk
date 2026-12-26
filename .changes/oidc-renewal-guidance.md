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

修复混合批次重新授权时对根目录晋级操作说明的误判，保留原有停写、人工审批、包内容及工具链校验，并在拒绝时标出范围外路径。仅涉及发布维护，不改变 SDK、CLI 行为与版本，无需发布。
