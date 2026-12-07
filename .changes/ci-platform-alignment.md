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

对齐 AoneCI 与 GitHub 的 Node/Go 精确版本覆盖，将兼容检查纳入所有构建、迁移和发布准入入口，保留原基线制品与凭据隔离。补齐 GitHub CLI 原生 SQLite 源码编译、Android 非零测试与 Java 报告断言、文档 Python 和明确空白基线；Aone 基线增加移动同源源码归档。

公开晋级申请、main Push 和手动运行全量检查，汇总任务拒绝已选中却跳过。补充配置漂移、遗漏命令、错误状态映射及失败阻断回归；macOS 与 GitHub 安全能力仍需真实平台验收。

无需发布：不修改运行源码、公开接口、依赖版本、支持声明或旧首发批次，不重发已发布版本。
