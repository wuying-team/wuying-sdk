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

文档站完整严格验证固定使用可下载的 Mintlify framework 0.0.4475，避免动态 latest 下载地址拒绝访问阻塞内网准入和公开晋级。每次验证使用独立临时缓存，要求 JSON 报告证明完整构建已执行且通过；下载、构建或报告失败仍阻塞准入，不允许关闭检查。

Aone、GitHub 与本地使用同一验证入口，不改变 SDK 功能、公开接口、包名、版本或依赖；无需发布 SDK 或 CLI 制品。
