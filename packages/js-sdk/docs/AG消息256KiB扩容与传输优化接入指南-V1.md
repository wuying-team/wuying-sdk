# AG 消息 256 KiB 扩容与传输优化接入指南 V1

日期：2026-12-21。适用于 Node.js / 浏览器 SDK（`@wuying-team/wuying-sdk`）本轮 AG 消息传输与业务展示层优化；V1 是文档版本，不是新的 npm 包版本。

**公开业务接口零破坏。** `Client.create`、`ConversationManager`、`sendMessage`、`sendMessageStream`、消息订阅与历史查询签名均保持不变；所有新能力均通过 `hello`/`welcome` 握手自动协商生效，现有接入代码无需迁移。

## 一、本轮新增与升级能力一览

| 能力 | 握手协商 / 协议 | 生效行为 | 兼容与降级 |
| --- | --- | --- | --- |
| 单条 Data 256 KiB 扩容 | `dataLimitMode: "256k_v1"` + `welcome.maxPublishDataBytes` | 默认 `32 KiB`（`32768` 字节）；服务端放开后自动升至最高 `256 KiB`（`262144` 字节），WS 编码帧上限 `512 KiB`（`524288` 字节） | 阶段 1/2 或未放开账号仍按 `32 KiB` 校验并返回 `DATA_TOO_LARGE`；老网关自动回退 `32 KiB` |
| Durable 批次动态封批上限 | 随 `256k_v1` 且 `effectivePublishDataBytes > 32768` | 机器默认封批上限由 `192 KiB` 放宽至 `480 KiB`（最多 32 条） | 阶段 1/2 保持 `192 KiB`，防止回滚或混跑拒收；调用方显式配置的更小上限仍被保留 |
| 流式有序合批 | `streamBatchMode: "ordered_v1"` / `stream_batch_publish_v1` | 单流自动合批最多 32 帧；`32 KiB` 阶段截断 `160 KiB`，`256 KiB` 阶段截断 `448 KiB` | `phase="end"` 统一进入有序队列并在批尾封批，避免 `end` 抢跑越过待发 `delta`；不连续重发包与批内重复 `clientMessageId` 自动拆批 |
| 网关平滑排空与错峰重连 | `drainMode: "v1"` + WS `1001`（`CloseGoingAway`） | AG 与 Relay WS 传输层透传关闭码；收到 `drain` 帧或 `1001` 后按均匀随机抖动（默认 `200..3000ms` 或服务端 `jitterMinMs..jitterMaxMs`）重连 | 未协商的老 SDK 仍收到 WS `1001`，不触发未知帧错误 |
| 短断连快恢复 | 客户端自动判断 | 断连耗时 `< 15s` 时跳过阻塞式全量群目录同步，先增量补拉本地已知群，并将全量目录对账随机延后 `15..45s` | 断连耗时 ≥ `15s` 或首次冷启动仍走完整同步；保证新入群最终一致 |
| 流尾静默探测补拉 | 自动复用 `stream_history` | 活动流尾包长期未到（如慢连接丢弃 `end`）时，按 `8s / 16s / 32s` 三档指数退避触发 `stream_history` 补拉终态帧 | 仅在 `replay_v1` 协商成功后启用 |
| 老网关 0ms 同连接降级 | 固定顺序 `hello` 字段 | 依次携带 `drainMode`、`streamBatchMode`、`dataLimitMode`；握手期收到 `INVALID_ARGUMENT` / `UNSUPPORTED_VERSION` 时，按报错字段剥离不支持后缀并在同一条 WS 连接上补发 1 次兼容 `hello` | 零额外重连 RTT，不向业务层抛出握手降级错误 |
| 业务展示与交互恢复预算 | 对齐 `256 KiB` | 活动流临时展示预览与 `refreshPendingInteractions` 单条详情预算由 `32 KiB` 扩至 `256 KiB`（`262144`） | 超预算行仍按有界策略拒绝/忽略，不改变原 Store 权威语义 |

## 二、256 KiB 灰度与阶段边界

1. **阶段 1/2（兼容性预热与能力上线）**：服务端回显 `dataLimitMode: "256k_v1"`，但全局 `maxPublishDataBytes` 仍为 `32768`。此时 SDK 保持 Durable 封批 `192 KiB`、流式合批截断 `160 KiB`，不会产生超出老服务端接收上限的批次。
2. **阶段 3（按账号/群主白名单或全局放开）**：仅当 `welcome.dataLimitMode === "256k_v1"` 且 `effectivePublishDataBytes > 32768` 时，SDK 自动将默认 Durable 封批提升至 `480 KiB`、流式合批截断提升至 `448 KiB`。
3. **非白名单账号行为**：单条规范化 JSON 超过 `32 KiB`（`32768` 字节）时发送前即被 SDK 拦截并返回 `DATA_TOO_LARGE`，不影响后续合法消息。
4. **流闭合超 30s 后的迟到重传**：服务端流结束 `30s`（`EndRetentionTTL`）后正文已回收，客户端若在断网超 `30s` 后重传未决流式批次，收到 `CONFLICT` 属于已终结收敛语义，不应计为发送故障告警。

## 三、普通业务与内部机器接入说明

- **普通 Web / Node 业务调用方**：只需升级 SDK 安装包或构建产物，无需修改初始化、发送、流式订阅或重连逻辑。涉及大文本或代码片段时，如目标环境已对当前账号放开 `256 KiB`，无需再做业务层手工切片（超出协商上限仍应使用附件通道）。
- **SDK 内部机器适配与自定义 Store**：
  - 启用流式合批时，自定义 `store` 须遵循“原子校验且禁止 `end` 帧之后继续入队”的约束。
  - 若业务显式传入了小于 `480 KiB` 的 Durable 批字节上限配置，SDK 会尊重显式配置而不强制放大。
  - 涉及 `<`、`>`、`&` 及 `U+2028`/`U+2029` 的正文按 RFC-8785 JCS 规范化传输与校验，服务端已对齐免 HTML 转义编码，避免 6 倍膨胀误触帧上限。

## 四、验证记录

- **预发 `enterprise-test0` 双向真实 SDK 闭环（Go SDK ↔ JS/Node SDK）**：
  - 非白名单对照组：双端 `> 32 KiB` 均返回 `DATA_TOO_LARGE`，后续 `1 KiB` 消息正常送达。
  - 白名单账号：`250 KiB + 20 KiB` 密集 `<>&` + `U+2028`/`U+2029` 的 Durable 混批双向逐字节一致（SHA-256 校验）；`250 KiB` 流式分片及并发 `[delta, delta, end]` 双向顺序与摘要完全一致。
  - Relay `memory_wait_v1` 双向中途断连 + `resumeToken` 重连零丢包恢复。
- **本地边界与故障注入**：
  - 真实 `agmsg.Server` 执行 `EvictSessionsGradually` 排空下发 `drain` + WS `1001`，JS SDK `101ms` 内收到通知并带抖动重连成功，零协议错误。
  - 严格老网关模拟：`1` 条物理连接、`2` 次 `hello`、`41ms` 完成同连接降级。
  - 流尾 `end(3)` 丢包：`8180ms` 自动触发 `stream_history` 静默探测补回终态帧。
- **全量回归**：`npm run typecheck`、`npm run build`、`npm run test:smoke`（CJS/ESM/Browser）与全量 `npm test`（137 个文件、1840 项测试）均通过。

相关文档：[消息合批升级与接入变更指南 V1](./消息合批升级与接入变更指南-V1.md) · [流式消息接入指南 v1](./流式消息接入指南-v1.md) · [Node 中继内存投递接入与验证 V1.0](./Node中继内存投递接入与验证-V1.0.md)。
