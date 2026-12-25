---
schema: 1
packages:
  js-sdk: minor
  go-mobile: minor
category: added
breaking: false
---

Go 与 JS/Node SDK 新增 AG 消息单条 256 KiB 协商扩容（`256k_v1`）、流式有序合批（`streamBatchMode: "ordered_v1"`）、网关平滑排空错峰重连（`drainMode: "v1"` 与 WS 1001）与流尾 8s/16s/32s 静默探测补拉；Go SDK 机器端同步新增 `PublishDurableBatch` / `PublishStreamBatch` 原生保序批量提交接口（含 `ConfirmedPrefix` 连续前缀确认游标语义），补齐 Relay `memory_wait_v1` 内存直通及 `resumeToken` 断连无损恢复，并在 `agmessage.Client` 上恢复 `OnStreamEvent` / `OnGroupSyncState` 兼容转发别名（指向 `SubscribeStreamEvents` / `SubscribeGroupSyncStates`）以兼容存量宿主的运行时接口断言。

所有新能力均通过握手协商自动启用且不改变现有公开业务接口签名，面向老网关自动执行 0ms 同连接兼容降级，现有接入代码无需迁移即可升级。
