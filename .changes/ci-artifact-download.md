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

CI 改为以 Aone 平台内置制品作为 Node/CLI 安装包、Java 交付包和 Go 源码包的下载入口：语言任务使用官方 upload-artifact 上传，保留期 30 天，同事在构建记录的任务「制品」中直接下载，不再需要自建 OSS 存储或密钥。

主流水线全部成功时仅保留 Node、CLI、Go 和 Java 8/11 五份交付包；仅失败且未取消的任务额外归档日志与已有测试报告，保留 7 天。文字日志在任务详情查看，不再单独上传 Node 原始成品目录、CLI 构建身份或准入记录；CLI 来源仍校验并包含在安装包中，准入提交写入任务日志，人工晋级与导入的提交映射审计保持不变。

无需发布：不改变 SDK 运行时源码、接口、依赖、包名、坐标和版本，也不触发 npm/Maven/Go 正式发布。移除仅供自建 OSS 二次上传的分发任务和脚本；打包、独立消费者验证、来源清单与 SHA-256 校验保持不变，GitHub 侧归档和保留期不变。
