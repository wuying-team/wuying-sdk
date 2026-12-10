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

修复工具链候选准备对 Mintlify 官方归档结构的错误假设：在固定大小与 SHA-256 校验后，要求归档仅包含 `mint` 根目录，并从 `apps/client/package.json` 核验官方包名和锁定版本，再生成内部镜像使用的版本标记。

无需发布：本次只调整内部 CI 的安全解包与回归测试，不修改 SDK 或 CLI 的运行时源码、公开接口、依赖、版本与用户行为，也不启用镜像构建或发布身份。
