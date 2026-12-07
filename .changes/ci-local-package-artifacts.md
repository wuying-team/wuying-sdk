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

CI 复用现有构建，收集 Node/CLI npm 安装包、Java JAR/POM 交付包及 Go 模块源码包，增加独立消费者验证、来源清单和 SHA-256 校验。Aone 增加四个仅依赖对应语言的私有 OSS 分发任务，运行开关默认开启，仅允许 master 与 refactor/from-gateway-im-optimzie 的推送或手动运行在门禁满足后分发；分发脚本按官方压缩包及固定二进制摘要校验后，在私有临时目录安装 ossutil 1.7.19；GitHub 保留原生归档。

无需发布：不改变 SDK 运行时源码、接口、依赖、包名、坐标和版本，不触发 npm/Maven/Go 正式发布。项目负责人已接受项目级密钥可被其他分支引用的风险，新增 OSS_PROJECT_SECRETS_RISK_ACCEPTED 门禁记录，不声称密钥隔离；旧 OSS_TRUSTED_CONTEXT_VERIFIED 保留 false 且不再引用。OSS 真实分发仍需核实私有摘要、30 天生命周期及固定工具校验并另行获准，脚本未在本地读取真实凭据或上传对象。
