---
schema: 1
packages:
  java-sdk: none
category: internal
breaking: false
---

Java Relay 预算模拟测试在开始被测操作的父上下文前，使用独立 setup 上下文准备请求链路并等待消息链路到达模拟后端，消除后端先发送 Group 事件时可能遇到空 socket 的测试夹具竞态。新增门闩受控的延迟消息链路回归用例，并保留失败时模拟后端的原始错误。

无需发布：仅调整模拟测试，不修改 SDK 运行时、公开接口、依赖、版本或 CI 门禁。原有 90/30、90/45、5/45 秒父预算与配置上限、wire budget 范围、单次写入及取消后不派发、不重放断言保持不变。
