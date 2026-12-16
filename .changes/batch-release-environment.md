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

为 npm 发布和正式 GitHub Release 两个写入 Job 显式传递批次发布开关，修复预检成功后写入门禁因缺少环境变量而停止的问题；契约检查覆盖两处遗漏。仅修复发布工作流接线，保持固定来源、成功 CI 原包、生产开关和公开文案验收要求，不改变 SDK、发布计划、版本或依赖。
