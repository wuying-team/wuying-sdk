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

修复 Node.js 首次公开发布在正式写入、远端验收及 Release 收尾阶段误用冻结发布提交旧控制规则的问题。

无需发布：本次仅修复发布控制面切换，不修改 SDK、CLI、包内容、版本或运行行为。
