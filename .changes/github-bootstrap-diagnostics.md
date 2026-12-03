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

GitHub 首次迁移 CI 在来源检查与 App 认证前重置正式运行审计，记录固定阶段以及不含 URL、认证头或原始错误的 Git 失败分类，区分内网读取、公开读取及写入回读；失败仍停止，写入响应不确定时保留候选信息，不自动重试。

迁移审计制品采用当前 Aone 上传组件支持的 90 天保留期，修复原 365 天参数导致的上传失败。365 天长期审计留存尚待另行落实，本变更不宣称已完成。

无需发布：仅调整迁移脚本、CI 配置与离线契约测试，不修改 SDK 运行时、公开接口、依赖或版本，不放宽人工触发、审批、同树校验及残留分支门禁。
