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

新增多语言版本准备、逐片段单元去重、正式验收后原文归档及批次下载发布的受控脚本与流水线入口，发布版本和说明仍须人工审核，默认预演，不自动合并。

本次不改变 SDK 运行时接口、依赖或调用行为，无需单独发布 SDK。Node/CLI 安装包、Java 8/11 验证后的 JAR 归档、Go 与移动端源码按同一公开提交和清单分发；移动端源码不代表 AAR 或 XCFramework 验收。

旧 Node 首发保留原批次、js/v1.0.0 标签及三附件。新增固定 master 的独立申请证据复核入口，重新生成允许文件并只读核对候选提交，不执行业务分支脚本；GitHub 共享检查覆盖发布脚本、计划和变更片段。anpm 官方非交互认证、受控团队身份、平台门禁接入和真实流水线验收尚未完成；入口存在和离线测试通过不表示已启用或完成真实发布。
