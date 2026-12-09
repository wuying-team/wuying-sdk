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

修复 Aone `alios-8u` 基础环境中的旧版 curl 不支持 `--retry-all-errors`，使工具链候选预检可以继续下载、校验并准备固定版本的 Mintlify runtime；普通下载重试、TLS、大小和 SHA-256 校验保持不变。

无需发布：本次只调整内部 CI 候选同步入口及其回归测试，不修改 SDK 或 CLI 的运行时源码、公开接口、依赖、版本与用户行为，也不启用镜像构建或发布身份。
