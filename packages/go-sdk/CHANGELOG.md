# CHANGELOG

## 0.1.0

### 本批发布范围

本批计划发布 github.com/aliyun/wuying-sdk-go 0.1.0；正式渠道：githubRelease。

以下为本批选中变更片段的历史记录；文中的“当前”“暂时”等时间限定属于片段编写时背景，不替代本批的包、版本、渠道和发布授权。

### added (agmsg-256k-drain-stream-batch-relay-memory-mode)

Go 与 JS/Node SDK 新增 AG 消息单条 256 KiB 协商扩容（`256k_v1`）、流式有序合批（`streamBatchMode: "ordered_v1"`）、网关平滑排空错峰重连（`drainMode: "v1"` 与 WS 1001）与流尾 8s/16s/32s 静默探测补拉；Go SDK 机器端同步新增 `PublishDurableBatch` / `PublishStreamBatch` 原生保序批量提交接口（含 `ConfirmedPrefix` 连续前缀确认游标语义），补齐 Relay `memory_wait_v1` 内存直通及 `resumeToken` 断连无损恢复，并在 `agmessage.Client` 上恢复 `OnStreamEvent` / `OnGroupSyncState` 兼容转发别名（指向 `SubscribeStreamEvents` / `SubscribeGroupSyncStates`）以兼容存量宿主的运行时接口断言。

所有新能力均通过握手协商自动启用且不改变现有公开业务接口签名，面向老网关自动执行 0ms 同连接兼容降级，现有接入代码无需迁移即可升级。

本文件记录 `github.com/aliyun/wuying-sdk-go` 及首期 `go-mobile` 兼容性发布组的用户变化。Go module 尚未建立正式发布版本线；版本、独立仓标签和源码映射由经过评审的 Release Plan 确定，不在此虚构历史版本。

首个 Release MR 生成版本条目后，变更按 Added、Changed、Deprecated、Removed、Fixed、Security 分类，破坏性变化增加 Migration 小节，不设置永久 Unreleased 手工编辑区。

## 记录范围

### Mobile bindings

Android 和 iOS 的用户变化在对应 Go 版本条目下使用 `Mobile bindings` 子节，并与 Go SDK 版本、固定源码提交及生成工具版本共同记录。独立分发坐标和版本政策建立前，不为 Android 或 iOS 伪造独立版本线。
