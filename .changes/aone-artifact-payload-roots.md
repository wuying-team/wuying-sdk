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

Aone CI 制品从各自内容根目录归档，下载后直接看到安装包、清单、日志或审计文件，不再包含内部工作目录前缀；多版本日志保留版本子目录。同步适配认证、晋级和候选包的下载路径，历史认证基线继续按唯一证书读取。

无需发布：仅调整 CI 外层 ZIP 布局、任务间下载路径和维护文档，不改变 SDK/CLI 运行时行为、公开 API、原生包内容、依赖、包版本或发布算法。
