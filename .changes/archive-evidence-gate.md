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

普通变更 MR 只执行确定性静态校验，master Certification 在晋级前使用隔离只读身份复核历史发布证据；`releases/archive/` 不再进入公开投影。该维护变更不改变 SDK、CLI 接口、包版本或实际发布渠道，因此无需发布新版本。
