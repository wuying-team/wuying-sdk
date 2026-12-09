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

新增无自动触发的 Toolchain 候选验收入口：固定使用已从内网 Registry 回读的文档镜像 digest，核验镜像内 Mintlify runtime 身份，并在依赖安装后以 npm 离线模式完成四项文档站检查；入口支持分别选择 `4-16Gi` 与 `8-32Gi` 资源规格并上传结构化验收证据。

无需发布：本次只增加内部候选镜像验收流水线、配置展开白名单和回归断言，不修改 SDK 或 CLI 的运行时源码、公开接口、依赖、版本与用户行为，不自动激活镜像或授予发布身份。
