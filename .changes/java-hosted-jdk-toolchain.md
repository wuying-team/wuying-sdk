---
schema: 1
packages:
  cli: none
  java-sdk: none
category: internal
breaking: false
---

固定 GitHub Java 检查使用含 JDK 8/11 的 Ubuntu 24.04 预装工具链，验证运行时和编译器后设置构建路径，保留双运行时测试和 Maven 缓存，避免 Adoptium API 故障阻断公共 CI。

无需发布：仅修复 CI 工具链选择，不修改 SDK/CLI 代码、公开接口、包依赖、版本或已审核的发布计划；已有发布仍须遵守原制品和来源授权门禁。
