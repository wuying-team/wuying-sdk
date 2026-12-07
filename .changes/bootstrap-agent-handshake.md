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

首次迁移 GitHub 时支持经过显式授权的 Aone AGENT 运行，新增默认关闭的授权参数并记录真实触发方式；保留人工入口、提交锁定、完整准入、公开审核、预演和凭据隔离。

修复 Java 模拟测试夹具在两条链路独立握手时过早推送通知的竞态，加入有界等待及延迟握手、超时失败回归。不修改生产 SDK 行为，不重试未知结果或跳过检查。

无需发布：仅调整迁移工具和测试夹具，不修改运行源码、公开接口、依赖、版本或旧首发批次。
