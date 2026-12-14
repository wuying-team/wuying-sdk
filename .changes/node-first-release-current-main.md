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

修复一次性 Node.js 首发流程对历史发布快照与当前公开主干控制面的混淆，并将公开主干保护契约与纯机器自动晋级保持一致。

无需发布：本次只修复首发迁移门禁和测试，不修改 SDK、CLI、包内容、版本或运行行为。
