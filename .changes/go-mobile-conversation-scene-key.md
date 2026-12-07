---
schema: 1
packages:
  js-sdk: none
  cli: none
  java-sdk: none
  go-mobile: minor
category: added
breaking: false
---

Go 与 Android/iOS 移动绑定新增 `conversation.subscribeConversation` 会话摘要订阅和 `runtime.generateSceneKey` 单次 SceneKey 签发，移动方法注册表由 94 项增至 96 项，与 Node SDK 对齐。

两项均为兼容新增，现有调用无需修改；使用新入口需重新构建原生制品。会话摘要不授予控制权限，SceneKey 仅以原用户身份单次签发，不写日志、不持久化，结果未知时不自动重试。CLI 在 CI 中改为从源码编译 SQLite、Node 测试时序调整，均不改变已发布 Node SDK、CLI 或 Java SDK 的行为，无需因此发布这些包。
