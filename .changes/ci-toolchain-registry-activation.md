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

将 Aone 文档检查激活为 Registry-only 工具链：正式任务固定使用已通过双执行池验收的内部文档镜像 digest，并从镜像内读取已校验的 Mintlify framework，不再为运行时公网下载执行重试。

无需发布：本次只调整内部 CI 工具链锁、文档任务、证据与运维说明，不修改 SDK 或 CLI 的运行时源码、公开接口、依赖、版本与用户行为。私有不可变 OSS 作为未来可选升级单独记录，不在本次引入存储凭据。
