> 当前定位：SDK 内部协议维护参考，不是公开接入指南。JS 只支持包根入口；原 `/ag-message`、`/relay`、`/mindcenter` 子路径已移除。低层示例需使用仓库源码和 tsx/Vite，不能用于 npm 制品。公开接入见 [SDK 目录与导出](SDK-目录与导出.md)。下文旧发布说明仅作历史记录。

# 在线中继接入（统一 Client）

新中继与虚拟群消息共用 `@wuying-team/wuying-sdk/ag-message` 的一个 `Client`。内部仍有 `/relay/v1/ws` 和 `/agmsg/v1/ws` 两条独立长连接，但业务方不再创建 `RelayClient`。详见 [AG 消息统一接入指南](AGMessage.md)。

```ts
import { Client } from '@wuying-team/wuying-sdk/ag-message';

const client = new Client({
  gateway: 'https://jvs-im-ws-enterprise-test0.wuyinggw.com',
  credentials: async () => ({ token: await loadExistingIMToken() }),
});
client.onRelayRequest(async (request, context) => {
  return await handleControlRequest(request.data, context.signal);
});
await client.connect(); // 群消息 ready；中继有自己的连接状态

const result = await client.relayRequest({
  targetUserId: targetIMUserID,
  data: { action: 'create_conversation' },
  timeoutMs: 30_000,
});
const receipt = await client.relaySend({
  targetUserId: targetIMUserID,
  data: { event: 'refresh' },
});
// result 是同步业务结果；receipt 仅证明异步请求被 IM 受理。
```

`loadExistingIMToken`、`handleControlRequest` 和 `targetIMUserID` 是接入方自己的逻辑。中继 `data` 是任意 JSON；虚拟群 durable 消息另须包含业务 `data.type`。两条链路的回执、超时和重试语义不能混用。需要具体错误、群列表与 durable 示例时看 [完整指南](AGMessage.md)。


## 中继内部受理凭据与接收端回收（session_seq_v1）

业务方的发送、接收接口和构造参数保持不变。SDK 自动在 hello 声明两个内部能力：

- `deliveryDedupMode: "server_once_v1"`：同一 delivery 最多投递到冻结目标会话一次。
- `requestFenceMode: "session_seq_v1"`：同一来源会话按序号持有受理凭据，旧凭据不能因请求摘要被回收而重新变为新执行。

只有 welcome 明确确认两个能力，SDK 才为新请求增加内部 `requestFence = {sessionId, sequence}`。sessionId 使用 IM 签发的当前连接 ID；序号在同一发送队列入口按 1、2、3……递增，真正的新 session 才重新从 1 开始。入队失败允许留下跳号，但不能回退或重用序号。凭据不放进业务 data，不改变原业务消息的语义指纹。

### 未知结果恢复

`RetryEnvelope` 增加可选内部 `requestFence`。接入方仍原样保存并恢复整个信封，无需自行生成这些字段。

- `client.retry(envelope)` 必须保留原 requestId、issuedAt、epoch、参数及 requestFence；即使已重连，也不能自动换成新 session 的凭据。
- 旧信封没有 requestFence 时，SDK 保持字段缺省。新服务端只查询原状态，不凭该旧信封发起新的执行。
- 原信封已有 requestFence，但当前服务器未确认两个能力时，SDK 明确返回 `UNSUPPORTED_VERSION`，不会剥掉凭据降级重发。
- `unknown` 不能通过换凭据重新执行。只有明确 `not_accepted`，业务方才可决定发起新的尝试；它是新的调用身份，不是对旧调用执行结果的承诺。

源凭据的保护范围是同一原始凭据的重试。它不承诺业务方新建 session/新凭据后，任意复用旧 requestId 仍具有永久 exactly-once 语义。

### 接收端完成记录

一个已完成握手的接收连接仍可能收到旧来源投递，因此必须逐条判断：双能力确认且 delivery 自身携带 requestFence 时，才允许回收已完成记录。只有旧 `server_once_v1` 确认、没有新模式确认，或者该条 delivery 没有源凭据，都继续保留原来的本地防重窗口。

SDK 保留排队、执行中及等待 response_ack 的记录。同步响应收到当前连接、当前 delivery 的有效 ACK 后回收；确认丢失时按既有预算重传相同响应，预算耗尽只报告未知，不重新执行业务。异步处理完成可回收，delivery_release 仅归还流控额度，不是业务成功确认。旧连接回调不会把结果或额度写进重连后的新会话。

受保护来源的完成数不再累计占用 1,024 个名额；旧来源记录单独计数，旧缓存满不会阻断受保护的新来源。真实排队、执行及未确认容量仍共用有界限制，真实过载仍可能 BUSY。

### 上线与兼容边界

先完成 IM Gateway 的双能力版本升级，再更新 SDK。新 SDK 配旧服务端时不启用回收；若当前物理握手收到明确的未知 deliveryDedupMode 或 requestFenceMode 字段错误，SDK 仅回退一次并同时去掉两个能力。错误类型、非法取值、错 frameId、非法 welcome 和普通网络/鉴权错误不会触发降级。

IM 最终投递节点复用既有请求状态，以不可逆 CAS 控制一次投递；不存在/过期/未知的旧状态不会被内部转发重新创建。投递权已取得但真正送达前崩溃，结果可能保持 unknown，不能靠自动重执掩盖不确定性。广播按每个冻结目标分别判定，不合并各端合法回复。

本能力只作用于新中继，不改变普通 IM、agMessage 消息同步、流式消息或热点群初始化，不要求 AG 新增存储或业务字段。

## Node 发送窗口与回包等待预算（2026-11-16）

Node 已补齐独立的未确认窗口与回包数量/字节预算；同步 ACK 释放发送额度但不提前完成业务调用。正常接入接口不变，达到保护上限会返回已有 BUSY；断线、未知受理、超时和显式重试保持原 Node 语义。实现与本地验证边界见 [Node 中继发送与回包独立预算 V1.0](Node中继发送与回包独立预算-V1.0.md)。本地候选不代表业务方已升级制品。

内存投递、回包端点恢复、接收执行槽与确认解耦及最终验收边界见 [Node 中继内存投递接入与验证 V1.0](./Node中继内存投递接入与验证-V1.0.md)。旧 SDK 不会被服务端开关自动切换模式。
