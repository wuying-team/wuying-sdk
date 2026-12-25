# AG 消息 256 KiB 扩容与传输优化接入指南 V1

日期：2026-12-21。适用于 Go SDK（`github.com/aliyun/wuying-sdk-go`）本轮 AG 消息传输与业务展示层优化；V1 是文档版本，不改变现有模块公开 API 签名。

**公开根业务接口零破坏。** `wuying.NewClient`、`ConversationManager`、`SendMessage`、`SendMessageStream` 及订阅接口均保持不变；所有新能力通过 `hello`/`welcome` 握手自动协商生效。

## 一、本轮新增与升级能力一览

| 能力 | 握手协商 / 协议 | 生效行为 | 兼容与降级 |
| --- | --- | --- | --- |
| 单条 Data 256 KiB 扩容 | `dataLimitMode: "256k_v1"` + `welcome.maxPublishDataBytes` | 默认 `32 KiB`（`32768` 字节）；服务端放开后自动升至最高 `256 KiB`（`262144` 字节），WS 编码帧上限 `512 KiB`（`524288` 字节） | 阶段 1/2 或未放开账号仍按 `32 KiB` 拦截返回 `DATA_TOO_LARGE`；老网关自动回退 `32 KiB` |
| Durable 批次动态封批与前置校验 | 随 `256k_v1` 且 `effectivePublishDataBytes() > 32768` | 默认封批上限由 `192 KiB` 放宽至 `480 KiB`（最多 32 条）；`PublishDurable` 在落盘 BoltDB 前前置校验 `effectivePublishDataBytes()`，超限直接返回 `DATA_TOO_LARGE` 而不锁死整群队列 | 阶段 1/2 保持 `192 KiB`；显式传入更小的 `DurableBatchConfig.MaxBytes` 时仍保留调用方上限 |
| 流式有序合批 | `streamBatchMode: "ordered_v1"` / `stream_batch_publish_v1` | 单流自动合批最多 32 帧；`32 KiB` 阶段截断 `160 KiB`，`256 KiB` 阶段截断 `448 KiB`；`phase=end` 同入有序队列并在批尾封批 | 单条调用方 `ctx` 取消不影响同批其他健康调用方；`SettleStreamPacket` 使用独立短超时 context 确保已受理状态必落盘 |
| 网关平滑排空与错峰重连 | `drainMode: "v1"` + WS `1001`（`StatusGoingAway`） | `readLoop` 保留 `drain` 帧与 `1001` 关闭码，AG 与 Relay 双通道按均匀随机抖动（默认 `200..3000ms` 或服务端 `jitterMinMs..jitterMaxMs`）重连；`supervise` 在握手成功后重置退避计数 `attempt = 0` | 长驻进程经历多次网关发布不再累积退避延迟 |
| 短断连快恢复 | 客户端自动判断 | 断连耗时 `< 15s` 时跳过阻塞式全量群目录同步，先增量补拉本地已知群，并将全量目录对账随机延后 `15..45s` | 断连耗时 ≥ `15s` 或首次冷启动仍走完整同步 |
| 流尾静默探测补拉 | 自动复用 `stream_history` | 活动流长期未收到终态包时，按 `8s / 16s / 32s` 三档指数退避触发 `stream_history` 补拉 `end` 帧 | 仅在 `replay_v1` 协商成功后启用 |
| 老网关 0ms 同连接降级 | 固定顺序 `hello` 字段 | 依次携带 `drainMode`、`streamBatchMode`、`dataLimitMode`；握手期收到 `INVALID_ARGUMENT` / `UNSUPPORTED_VERSION` 时，按报错字段剥离不支持后缀并在同一条 WS 连接上补发 1 次兼容 `hello` | 零额外重连开销，不向业务层暴露降级报错 |
| 业务展示与交互恢复预算 | 对齐 `256 KiB` | `activity_stream_preview.go` 与 `interaction_recovery.go` 单条 Payload 预算由 `32 KiB` 放宽至 `256 KiB`（`262144` UTF-8 字节） | 超预算行仍按有界策略拦截 |
| 机器端原生保序批量提交（`PublishDurableBatch` / `PublishStreamBatch`） | 复用 `durable_batch_publish_v1` / `stream_batch_publish_v1` | 单次最多提交 `256` 条有序切片（`MaxBatchPublishItems = 256`），单事务/单临界区原子按序入队（不被并发请求插队、显式批量跳过 `2ms` `MaxDelay`），自动按 `32` 条或协商字节上限拆批发送，返回 `BatchPublishResult{Items, ConfirmedPrefix}` | 保留原有单条 `PublishDurable` / `PublishStreamTransient`；未开启机器合批或服务端未协商 `streamBatchMode: "ordered_v1"` 时明确返回 `UNSUPPORTED_VERSION`（不静默降级单发） |

## 二、机器宿主与自定义 Store 适配要点

1. **原子流式合批 Store**：`*business.State` 已内置实现 `AtomicStreamBatchOutboxStore`；使用自定义持久化 Store 的直连机器宿主，若需开启 `stream_batch_publish_v1` 原子合批，需同步实现该接口，并确保不连续重发或重复 `clientMessageId` 可安全拆批。
2. **`PublishDurable` 前置长度保护**：阶段 1/2 仍限制 `32 KiB`，SDK 已在 BoltDB 落盘入队前校验协商上限，避免超限消息进入本地冻结队列导致 `PERSISTENCE_UNKNOWN` 并暂停整群。
3. **显式 `DurableBatchConfig.MaxBytes`**：未显式指定时，SDK 在阶段 1/2 使用 `192 KiB`、在阶段 3（协商 `256k_v1` 且 `maxPublishDataBytes > 32768`）自动抬升至 `480 KiB`；显式指定较小上限时尊重调用方设置。
4. **流闭合超 30s 后的重传**：服务端流结束 `30s`（`EndRetentionTTL`）后正文已回收，迟到重传返回 `CONFLICT` 属已终结收敛，无需继续重传或告警。
5. **Go 1.22 兼容**：本轮变更未引入 Go 1.23+ 标准库 API，兼容 Go `1.22.12` 及以上版本。
6. **机器宿主原生保序批量提交**：AG Outbox 与 `stream_plan` 等机器宿主应将同群连续持久消息或同流连续分片通过 `PublishDurableBatch` / `PublishStreamBatch` 一次提交，消除串行 `for` 循环逐条等待跨网 RTT 导致的 `messages: 1` 退化。回执按 `BatchPublishResult{Items, ConfirmedPrefix}` 汇总：`ConfirmedPrefix == len(items)` 时顶层 `err == nil`；部分成功（`0 <= ConfirmedPrefix < len(items)`）时顶层 `err` 返回首个未确认项错误，调用方仅可将业务游标推进过前 `ConfirmedPrefix` 条已确认记录，未确认后缀必须保留原 `ClientMessageID` 与 `Retry` 句柄按原序恢复，禁止换新 ID 或跳过未决项。
7. **历史订阅方法兼容别名**：`agmessage.Client` 的规范订阅入口为 `SubscribeStreamEvents` 与 `SubscribeGroupSyncStates`，同时保留 `OnStreamEvent` 与 `OnGroupSyncState` 作为 `Deprecated` 兼容转发别名，防止存量宿主通过运行时动态接口断言（如 `client.(interface{ OnStreamEvent(...) })`）探测能力时在装配期失败；新代码建议直接绑定 `Subscribe*` 方法并补充编译期静态接口断言 `var _ ... = (*agmessage.Client)(nil)`。

## 三、验证记录

- **预发 `enterprise-test0` 双向真实 SDK 闭环（Go SDK ↔ JS/Node SDK）**：
  - 非白名单对照组：双端 `> 32 KiB` 均返回 `DATA_TOO_LARGE`，后续 `1 KiB` 正常送达。
  - 白名单账号：`250 KiB + 20 KiB` 密集 `<>&` + `U+2028`/`U+2029` 的 Durable 混批与 `250 KiB` 流式分片（含并发 `[delta, delta, end]`）双向顺序与 SHA-256 完全一致。
- **本地边界与故障注入**：
  - 严格老网关模拟：`1` 条连接、`2` 次 `hello`、`19.72ms` 完成同连接 0ms 降级。
  - 流尾 `end(3)` 丢包：`10.01s` 自动触发 `stream_history` 静默探测补回终态帧。
- **静态检查与竞态测试**：`go build ./...`、`go vet ./...`、`go mod verify`、`go test -race`（含 `agmessage`、`relay`、`business` 与 Go-Node 桥接 `TestNodeProxyEndToEnd`）全部通过。

相关文档：[Go 中继内存投递接入与验证 V1.0](./Go中继内存投递接入与验证-V1.0.md) · [中继发送与回包等待解耦 V1](./中继发送与回包等待解耦-V1.md) · [JS 对齐说明](./JS_ALIGNMENT.md)。
