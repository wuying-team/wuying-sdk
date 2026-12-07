> 当前定位：SDK 内部协议维护参考，不是公开接入指南。JS 只支持包根入口；原 `/ag-message`、`/relay`、`/mindcenter` 子路径已移除。低层示例需使用仓库源码和 tsx/Vite，不能用于 npm 制品。公开接入见 [SDK 目录与导出](SDK-目录与导出.md)。下文旧发布说明仅作历史记录。当前 SDK 支持 Node `>=22.12.0`；文中的 Node 18+ 是旧版本范围，不作为当前支持承诺。原生 WebSocket 优先及内置适配器回退实现保留。

# 中继内部历史资料（旧独立 `@wuying-team/wuying-sdk/relay` 入口已移除）

> 新接入方不要照本文创建独立 RelayClient。统一业务入口为 [`@wuying-team/wuying-sdk/ag-message` 的 Client](AGMessage.md)；本页只保留原实现细节供 SDK 内部维护参考。

中继链路用于「真人 IM 身份 ↔ 云电脑 `agi-*` IM 身份」之间的独立长连接通信。本入口是
**自包含**的：不导入旧 Client、不触发旧鉴权/发现流程、不依赖 IndexedDB，也不会被包根入口
重新导出。

- Node 18+ 与浏览器可用：浏览器包不使用 Node 内建模块；Node 18 没有全局 `WebSocket`
  时会使用包内置的最小 WebSocket 适配器，不需要额外安装 `ws`。
- 与 Go SDK（`wuying-sdk/agent-im-client-go/relay`）协议、状态、错误码、默认值完全对等。

## 1. 构造与凭据

Token 由**接入方**取得与刷新，通过 `credentials` 回调在每次连接/重连时交给 SDK：

```ts
import { RelayClient } from '@wuying-team/wuying-sdk/relay';

const relay = new RelayClient({
  url: 'wss://<relay-host>/relay/v1/ws',
  peerKind: 'human', // 云电脑侧填 'desktop'
  credentials: async (signal) => {
    // 接入方自己的登录/管控流程；示意函数不是本 SDK 提供的方法。
    const credential = await loadExistingIMCredential(signal);
    return { token: credential.imToken };
  },
  // clientInstanceId: 'sdk-instance-001', // 默认每实例生成一次，重连保持
  // acceptTimeoutMs: 10_000,
  // handlerConcurrency: 8,
  // allowInsecureLoopback: false,          // 仅本地回环调试
});

await relay.connect(); // 收到 IM 的 welcome 才算成功
```

要点：

- token **不放在 URL**、不进入 `data`、不写入请求 hash 或 retry envelope，也不出现在日志与错误里。
- 重连时会重新调用 `credentials`；provider 失败即连接失败，**不会匿名连接**，也不会借用其他身份。
- IM 在验签后从 Token claims 确定 `userId/platformId`，并在 `welcome.userId` 告知 SDK。旧接入方仍可附带这两个字段；若附带，IM 会校验其与 Token 一致。
- 重连可刷新同一用户的 Token；若新 Token 属于另一用户，当前客户端拒绝切换身份，应为新用户创建新的 `RelayClient`。
- `peerKind` 只是配对元数据（用于选路与校验），不是权限凭据，也不能证明云电脑归属。

## 2. 生命周期与事件

状态：`idle → connecting → authenticating → connected → reconnecting → connected`；显式 `close()`
之后为 `closed` 终态，需要新实例才能再次使用。

```ts
relay.onConnectionState((state) => { /* ConnectionState */ });
relay.onError((error: RelayError) => { /* 接收端处理失败、迟到发送失败等本地错误 */ });
relay.onLateResponse((response) => { /* 已超时调用的迟到业务结果，不会二次完成原调用 */ });
```

- `connect()` 成功只表示本客户端 ready，**不代表对端在线**。
- `close()` 幂等；关闭后任何操作返回 `CLIENT_CLOSED`。
- 业务处理器与观察者是分开的：观察者返回值不影响业务响应。

## 3. 业务处理器

```ts
relay.onRequest(async (request, context) => {
  // request.data 业务输入；context.signal 协作取消信号
  return { ok: true }; // 返回值成为响应 data；抛错则回失败响应
});

relay.onMessage(async (message) => {
  await handleEvent(message.data); // 异步：只有本地成功/失败，不发业务响应
});
```

每个 client 只能注册**一个** `onRequest` 与一个 `onMessage`，重复注册会显式报错（避免同一动作被执行两次）。

- 没有注册同步处理器时，对端收到 `REMOTE_HANDLER_NOT_FOUND`。
- 处理器抛错不影响读循环与其他请求；入站容量在处理器结束后归还。
- `continue` 策略下处理器不会被业务等待期限自动取消；`cancel` 策略下收到 IM 取消信号会触发
  `signal`。只有处理器明确结束为取消，SDK 才发送 `cancel_result=cancelled`，且**不承诺回滚已产生的副作用**。

## 4. 发起调用

```ts
// 同步：等到业务结果（不是等到受理 ACK）
const result = await relay.request({
  targetUserId: 'agi-xxx',
  data: { action: 'getStatus' },
  timeoutMs: 30_000,        // 1000..120000，默认 30000
  timeoutPolicy: 'cancel',  // 或 'continue'
  persist: false,
  allowHistoryPull: false,  // 需同时 persist=true
});

// 异步：仅等到 IM 受理 ACK
const receipt = await relay.send({ targetUserId: 'agi-xxx', data: { event: 'refresh' } });
```

- 同步与异步都先取得受理事实：`result`/`receipt` 上的 `persisted` 只描述该报文自身；
  请求是否被受理请查 `getRequest`。
- 异步 `accepted` **不等于**对端收到或执行成功；对端后续失败不会追溯修改受理凭证。
- `false`/`0`/`""`/`null` 都是合法 `data`，不会被当成缺失；缺失 `data` 会被拒绝。
- 同一发送者的同一 `requestId` 只能对应一份不可变内容；异内容返回 `REQUEST_CONFLICT`。

## 5. 超时、取消与重试

| 参数 | 语义 |
|---|---|
| `acceptTimeoutMs` | 等待受理 ACK 的网络期限（同步与异步都适用），超时返回 `ACCEPT_TIMEOUT`，`acceptance=unknown` |
| `timeoutMs` | 同步业务总期限，由 IM 从首次收到请求起算，重试不重新计时 |

- 超时后：`continue` 让对端继续执行，调用方通过 `onLateResponse` 或 `getRequest` 观察结果；
  `cancel` 会停止尚未投递的请求或发送协作取消。
- `cancel(requestId)` 返回 `cancelAck`（`requested`/`not_started`/`already_finished`/`unknown`）：
  `requested` 只是意图，**不是**已取消；确认取消通过 `cancel_result=cancelled` 反映到状态。
- 结果不确定时 SDK **不会**自动换 ID 重发。请先用 `retry(envelope)` 或 `getRequest` 恢复原状态：

```ts
import { isRelayError } from '@wuying-team/wuying-sdk/relay';

try {
  await relay.request({ targetUserId: 'agi-xxx', data: { action: 'apply' } });
} catch (error) {
  if (isRelayError(error) && error.retryEnvelope) {
    // 保存 envelope；下次用同一 requestId 提交并查询/恢复原状态
    const recovered = await relay.retry(error.retryEnvelope);
  }
}
```

- retry envelope 含原 `requestId`、`issuedAt`、`dedupEpoch`、目标与不可变参数，**不含 token**。
- 只有确认 `not_accepted`/`not_started` 时，接入方才可把原请求当作新业务尝试、生成新 ID。
- 有副作用的接入方仍需按 `requestId` 做业务幂等：IM 不提供跨业务事务的 exactly-once 承诺。

## 6. 状态查询

```ts
const state = await relay.getRequest(requestId);
// state.lookup: 'found' | 'unknown_or_expired'
// state.acceptance / execution / waiterState / cancelState / dedupExpiresAt / result
```

- 未查到是**查询成功但事实未知**（`unknown_or_expired`），不等于“从未执行”。
- `waiterState` 与 `execution` 相互独立：同步调用可能 `timed_out`，而业务后来 `succeeded`。
- 查询无副作用；只能查询本认证身份发送过的请求。

## 7. 历史查询

```ts
const page = await relay.getHistory({ groupId, cursor: null, limit: 20 });
```

- 只有 `persist=true` 且 `allowHistoryPull=true` 的请求及其响应会出现在历史里。
- 只读：补拉**不会**触发 `onRequest`/`onMessage`，不会重新执行旧请求。
- **空 `records` 且 `nextCursor` 非 null 表示“继续翻页”，不是结束**；只有 `nextCursor === null`
  才是最后一页。可用 `shouldContinueHistory`/`isHistoryEnd` 判断。
- Node 的 `getHistory` 每次返回一页，由调用方循环；Go SDK 的 `GetHistory` 会自动跟随 cursor 并合并全部页。
- 查询者必须是该中继群的两位成员之一；对端离线不影响历史读取。
- 历史保留 7 天；请求状态保留 24 小时，两者独立。

## 8. 错误对象

`RelayError` 保留完整结构化信息：

```ts
error.code        // 协议错误码（23 个闭集）
error.message     // 可读信息
error.remoteCode  // 对端业务错误码
error.requestId / error.groupId
error.data        // 业务失败数据
error.acceptance  // not_accepted | accepted | unknown
error.execution   // not_started | succeeded | failed | cancelled | unknown
error.retryEnvelope
```

错误码：`LOCAL_OFFLINE`、`PEER_OFFLINE`、`UNAUTHORIZED`、`INVALID_ARGUMENT`、`DATA_TOO_LARGE`、
`REQUEST_CONFLICT`、`BUSY`、`ACCEPT_TIMEOUT`、`RESPONSE_TIMEOUT`、`CONNECTION_LOST`、
`REMOTE_HANDLER_NOT_FOUND`、`REMOTE_ERROR`、`INTERNAL_ERROR`、`UNSUPPORTED_VERSION`、
`PROTOCOL_ERROR`、`TARGET_NOT_FOUND`、`FORBIDDEN`、`REQUEST_EXPIRED`、`REQUEST_STATE_LOST`、
`REQUEST_IN_PROGRESS`、`CANCELLED`、`CLIENT_CLOSED`、`STORAGE_UNAVAILABLE`。

注意区分：`PEER_OFFLINE` 是“确认对端无有效中继连接”，路由存储不可用属于服务错误，不会被伪报成离线。

## 9. 默认限制（与 IM、Go SDK 一致）

| 项 | 值 |
|---|---|
| data 上限 | 131072 字节（规范化 JSON UTF-8） |
| 完整帧上限 | 262144 字节 |
| 同步超时 | 默认 30000ms，范围 1000—120000 |
| 受理超时 | 默认 10000ms |
| 历史分页 | 默认 20，最大 100；cursor 15 分钟有效 |
| 心跳 / 重连退避 | 15s / 500ms 起、指数到 30s、full jitter |
| 每身份会话数 | 默认 4（多端由 IM 确定性选一个连接，响应只回原连接） |

## 10. 相关文件

- 协议合同与向量：`ai-im-service_sub3/test/relay/protocol/`（本包 `src/internal/integrate/agentim/relay/testdata/protocol/` 是
  hash 校验的只读副本，不要手改）。
- 示例：`examples/relay/human-side.mjs`（需要可用的中继服务端点）。
- 产物冒烟：`node scripts/test-relay-artifacts.mjs`（CJS/ESM/d.ts 子路径消费，禁真实网络）。

## 11. 可直接运行的双向接入示例

同一个 `RelayClient` 既能发，也能收。人和云电脑分别用自己的 IM 用户身份、Token 建立连接；`peerKind` 分别填 `human` 和 `desktop`。双方都在线后，再调用 `request` 或 `send`。

以下 Node 18+ 示例从环境变量取凭据，不在命令参数中携带 Token。若在云电脑侧使用 Node SDK，将 `peerKind` 改为 `desktop`，并使用该云电脑的 `agi-*` IM 用户身份。

```js
import { RelayClient, isRelayError, isHistoryEnd } from '@wuying-team/wuying-sdk/relay';

const relay = new RelayClient({
  url: process.env.RELAY_WS_URL,
  peerKind: 'human',
  credentials: async () => ({
    token: process.env.RELAY_IM_TOKEN,
  }),
});

relay.onRequest(async (request, context) => {
  if (context.signal.aborted) throw new Error('request cancelled');
  return { action: 'reply', echo: request.data };
});
relay.onMessage(async (message) => {
  console.log('received', message.requestId, message.data);
});
relay.onError((error) => console.error('relay', error.code, error.requestId));

try {
  await relay.connect(); // 收到 welcome；此时仍不代表目标在线

  const result = await relay.request({
    targetUserId: process.env.RELAY_TARGET_USER_ID,
    data: { action: 'getStatus' },
    timeoutMs: 30_000,
    timeoutPolicy: 'continue',
    persist: true,
    allowHistoryPull: true,
  });
  console.log(result.status, result.requestId, result.groupId, result.data);

  const receipt = await relay.send({
    targetUserId: process.env.RELAY_TARGET_USER_ID,
    data: { event: 'refresh' },
  });
  console.log(receipt.requestId, receipt.acceptedAt); // 仅证明 IM 受理

  const state = await relay.getRequest(result.requestId);
  console.log(state.lookup, state.acceptance, state.execution, state.result?.data);

  if (!result.groupId) throw new Error('IM did not return a relay groupId');
  let cursor = null;
  do {
    const page = await relay.getHistory({ groupId: result.groupId, cursor, limit: 20 });
    for (const record of page.records) console.log(record.recordType, record.data);
    cursor = page.nextCursor;
    if (isHistoryEnd(page)) break;
  } while (true);
} catch (error) {
  if (isRelayError(error)) {
    console.error(error.code, error.acceptance, error.execution, error.requestId);
    // 结果未知时保存 error.retryEnvelope，再使用原 envelope 恢复。
  } else {
    throw error;
  }
} finally {
  await relay.close();
}
```

`credentials` 必须从当前有效凭据源取值，并在重连时提供新快照。不要把 Token 放到日志、URL、`data`、`retryEnvelope`、浏览器本地持久存储或命令行参数中。SDK 不要求接入方解析 JWT；旧客户端若仍传 `platformId`，必须与 Token 声明一致。

接收端应先注册 `onRequest` 和 `onMessage`，再 `connect()`。发送方不需要注册业务处理器也能主动发送。`request` 成功返回 `RelayResult`；对端业务失败会以结构化 `RelayError` 拒绝 Promise，检查 `remoteCode` 和 `data`。`send` 成功仅返回 IM 的受理凭证。

## 12. 预发联调

企业版预发中继地址：

```text
wss://jvs-im-ws-enterprise-test0.wuyinggw.com/relay/v1/ws
```

预发联调时，使用 `~/.ag-im/client.env` 中已有的 human/agi Token。该文件应保持 `0600`；SDK 只需 Token。文件中的 `IM_V2_HUMAN_TOKEN` 对应 human 身份，`IM_V2_AGENT_GATEWAY_BOT_TOKEN` 对应 `agi-*` 身份。先启动接收端并等待 `connect()` 完成，再启动发送端；双向测试时互换发送方和接收方。预发 `openim-msggateway:v3.6.wuying.merge.0923.6b8daa9` 已支持 token-only hello。

本地 Node 调试驱动也可通过环境变量运行（它属于 IM 仓库的旧声明格式测试工具，不是 SDK 公共 API）：

```bash
cd /Users/pangdou/project/wuying/im-team/ai-im-service_sub3
set -a; source ~/.ag-im/client.env; set +a
RELAY_IM_TOKEN="$IM_V2_HUMAN_TOKEN" node test/relay/clients/node-client.mjs \
  --url wss://jvs-im-ws-enterprise-test0.wuyinggw.com/relay/v1/ws \
  --user "$IM_V2_HUMAN_USER_ID" --platform 1 --peer-kind human \
  --action sync --target "$IM_V2_AGENT_GATEWAY_BOT_USER_ID" \
  --data '{"action":"getStatus"}'
```

预发 2026-09-23 冒烟已验证：Node/Go 凭据提供者仅返回 Token，双向同步、Go→Node 异步、`persist=true` 的完整 `result.data` 与历史读回均通过；旧格式附带 userId/platformId 的 hello 仍可连接。该结果只证明这些场景，取消、超时和故障恢复仍按各自门禁验证。

## 13. 常见问题与排查顺序

| 现象 | 先检查 |
|---|---|
| `connect()` 失败或服务端拒绝握手 | `wss://` 地址和 `/relay/v1/ws` 路径；服务端 `/relay/readyz`；TLS 终止配置 |
| `UNAUTHORIZED` | Token 是否有效、被踢；旧客户端若声明 `userId/platformId`，再检查是否与 Token 一致 |
| `PEER_OFFLINE` | 对端是否真的用中继 SDK 收到 `welcome`；普通 IM 在线状态不等于中继在线 |
| `TARGET_NOT_FOUND` | 目标 IM 用户 ID 是否真实存在、是否用正确 `agi-*` 或 human ID |
| `ACCEPT_TIMEOUT` / `CONNECTION_LOST` | 读取 `acceptance/execution`；未知状态保留原 `retryEnvelope`，查询或同字节重试 |
| `RESPONSE_TIMEOUT` | 核对 `timeoutPolicy`；业务可能继续执行，用 `getRequest` 或 `onLateResponse` 观察 |
| `STORAGE_UNAVAILABLE` / `BUSY` | 查看中继 ready、Kafka worker 状态和 lag；不能解释为对端离线 |
| 历史记录为空 | 请求需同时设置 `persist:true` 和 `allowHistoryPull:true`；分页结束只看 `nextCursor === null` |

在生产代码中只根据结构化字段分支处理，不解析 `error.message`。不要把 `unknown_or_expired` 当作“从未执行”，也不要因为 ACK 丢失就换新 `requestId` 重发有副作用的业务。

### 连接等待与物理重连的边界

源码内部 RelayClient 的 connect() 只在当前物理连接已收到并验证 welcome 后完成。首次连接的已完成 Promise 不表示后续重连就绪；断线窗口中的并发调用共享新的等待任务，复用原 transport 的自动重连，不创建第二个 transport。Abort 仅取消本调用方的等待；close 拒绝等待并停止重连。新 welcome 的身份校验、旧 socket/旧授权代际围栏保持原样。此修复不重发旧 request、不改原执行未知结论；恢复旧命令仍按原 key 只读查询。连接状态/原错误已由现有观察入口提供，不新增正文缓存、逐帧日志、持久化 owner 或 SLS 投递。

JS业务层对心跳收到的可信REQUEST_IN_PROGRESS与RESPONSE_TIMEOUT、ACCEPT_TIMEOUT、BUSY一样，仅保留仍相同的既有Target；不因此认定peer健康或ping执行状态，不重试、重放或续授权租约。错误仍按原requestId及wire事实处理；后续明确撤权、离线和控制连接关闭继续撤销。该业务心跳分类不修改Relay错误协议，也不改变Gateway Go控制端的ping/关闭合同。服务端为什么返回REQUEST_IN_PROGRESS需另行取证。
