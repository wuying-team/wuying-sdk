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

移除内网主干认证和 GitHub 晋级申请对未配置专用 Runner 的依赖，保留发布申请预览、人工归档和显式晋级。仅修复 CI 启动，不改变软件包的运行行为，无需发布。
