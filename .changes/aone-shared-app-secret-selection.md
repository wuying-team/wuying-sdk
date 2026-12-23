---
schema: 1
packages:
  js-sdk: none
  cli: none
category: internal
breaking: false
---

简化 Aone 共享 App 凭据选择条件，确保未启用共享身份时继续注入现有 SDK App，启用后才读取独立共享 Secret。

无需发布：只修正 CI 配置表达式，不改变 SDK、CLI 运行时行为、公开 API、包版本或发布计划。
