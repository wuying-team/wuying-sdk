> 内部工程说明，不属于客户 API。下面的旧公开入口已移除，仅保留实现与协议背景。

# 流式消息接入指南 v1：Node.js / Web 接收端

更新：2026-10-16。适用代码基线：`71c56ec` 及包含该修复的后续版本。协议能力为 `replay_v1`；npm 包版本仍以制品为准，不能仅凭 `1.0.0` 判断是否包含能力。

## 1. 这次新增的是什么

这是**原始流式消息的接收和短期补拉能力**。SDK 原样交付 `data`，业务负责解释和展示。它与现有接口的区别如下：

| 接口/消息 | 用途 | 接入边界 |
| --- | --- | --- |
| `ConversationManager.sendMessageStream()` | 发送业务消息并观察 Turn/业务投影 | 原接口语义不变；不会因为启用新配置就自动成为原始流包发送器 |
| `Client.subscribeStreamEvents()` | 观察原始流包和流生命周期 | 本文新增能力，需显式启用；不负责 AG 正文解析 |
| durable 群消息 | 需要历史恢复的业务事实 | 保留原 Inbox 和接收/应用游标 |
| transient + stream | 实时增量与有限窗口回放 | 不写 OTS 消息历史，不能代替 durable 最终结果 |
| 控制中继 | 请求/响应控制调用 | 10 MiB / persist=true 1 MiB 是另一条链路的限制，不能用于流包 |

流包由 Go 宿主使用公开 `transport/agmessage` 发送。Node **只有包根入口** `@wuying-team/wuying-sdk`；根 Client 没有 `publishStream/streamList/streamState/streamHistory` 方法，不要导入旧 `/ag-message`、`/relay`、`/mindcenter` 或 `internal` 路径。

## 2. 接入前提

1. 配套 IM 已支持并启用流式能力，入口与消费资源可用。SDK 在握手中协商 `streamMode=replay_v1`；仅升级 SDK 不会启用服务端。先升级 IM，再升级接收端，最后开启发送端。
2. AG 和人是合法 IM 用户，处于**同一目标 IM 实例**，并是现有虚拟群成员。SDK 不注册用户，也不修复身份映射。业务 Runtime/Conversation ID 与传输 `groupId` 不可混用。
3. 浏览器须具备可写 IndexedDB、WebSocket、Web Crypto、fetch、AbortController、structuredClone 等依赖。纯 Node.js 需自行提供兼容的全局存储和传输能力；`fake-indexeddb` 只用于测试，不是生产持久化方案。
4. 服务端和 AG 发送接线、真实浏览器 UI、故障恢复及性能须按部署环境验收。本文的本地通过结果不表示任意预发/生产环境已经启用，也不承诺 2 秒延迟 SLA。

## 3. 配置与最小接收示例

`Client.create(loginOptions, userConfig)` 的登录参数不变。`streaming` 缺省关闭；应在第一次创建 Client 时明确配置。不能在已有单例上动态改变流式策略，需关闭后重建。

| 参数/方法 | 说明 |
| --- | --- |
| `streaming.enabled` | `true` 才协商流式；不配置或 false 不启用 |
| `streaming.onEvent` | 可选的原始事件回调 |
| `client.subscribeStreamEvents(handler)` | 增加订阅，返回 Subscription，调用 unsubscribe() 退订；支持多个订阅者 |
| `client.close()` | 关闭 Client、连接和订阅；不是取消远端任务 |

配置回调与订阅回调都会被调用。同一个业务消费者选一种即可，避免自己重复展示。未启用时调用 `subscribeStreamEvents` 会报 `UNSUPPORTED`；协商失败不得当成流式可用。构建 Manager 或注册回调本身不等于已经连接和同步完成。

下面示例使用已存在、已授权的业务会话，先注册回调，再按需打开该会话。不要在 `ready` 之后才开始注册流事件。

```ts
import { Client } from '@wuying-team/wuying-sdk';
import type { ClientOptions, ConversationRef, StreamEvent } from '@wuying-team/wuying-sdk';

export async function openStreamView(
  login: ClientOptions,
  target: ConversationRef,
  consume: (event: StreamEvent) => void,
): Promise<() => Promise<void>> {
  const client = Client.create(login, {
    clientId: 'your-product',
    streaming: { enabled: true },
  });
  const stopStream = client.subscribeStreamEvents(consume);
  try {
    const conversations = await client.buildConversationManager({});
    // target 是业务 runtimeId + conversationId，不是 IM groupId。
    await conversations.syncConversation({}, target);
    return async () => {
      stopStream.unsubscribe();
      await client.close();
    };
  } catch (error) {
    stopStream.unsubscribe();
    await client.close();
    throw error;
  }
}
```

此函数适用于拥有 Client 生命周期的应用入口。如果多个页面共享 Client，页面退出只退订自己的回调，由应用统一调用 `close()`。传入真实登录流程得到的凭据；不要在代码、事件正文或日志中打印 Token。

## 4. 事件字段与处理

```ts
import type { StreamEvent } from '@wuying-team/wuying-sdk';

export function handleStream(event: StreamEvent): void {
  if (event.type === 'packet') {
    const packet = event.packet;
    // 按 groupId + senderUserId + streamId 区分独立流。
    // packet.data 原样交付，按接入方与 AG 约定的业务协议处理。
    // packet.seq 是十进制字符串，replayed 区分实时和补拉。
    void packet;
    return;
  }
  switch (event.status) {
    case 'closed':
      // 已连续交付到已知结束水位；不是 AG 业务执行成功的证明。
      break;
    case 'truncated':
      // 回放窗口已截断，明确展示“流不完整”；不能冒充完整结果。
      break;
    case 'not_found':
      // 服务端已无可回放记录；通过现有 durable/业务恢复机制取最终状态。
      break;
  }
}
```

| packet 字段 | 类型/含义 |
| --- | --- |
| `groupId / senderUserId / streamId` | 流的接收范围；事件不直接携带业务 runtimeId/conversationId |
| `seq` | 从 1 开始的流内连续十进制字符串；不是群 durable seq |
| `phase` | 可选 `start/delta/end` |
| `issuedAtMs` | 可选，发送 SDK 冻结的毫秒时间，不是接收时间 |
| `messageId / clientMessageId` | 服务端消息标识 / 调用方逻辑消息标识 |
| `data` | 原样 JSON 业务对象；SDK 不拼文本、不识别模型 token |
| `replayed` | true 表示从短期回放补齐，false 表示实时投递 |

生命周期事件直接携带 `groupId/senderUserId/streamId/status`，没有 `packet.data`。回调应快速返回，不能长时间同步阻塞；多个订阅者异常相互隔离。需要异步渲染时由业务维护有界队列，并明确处理队列满的情况。

回调是 Client 级的。页面要根据授权群映射和业务约定筛选目标，不能把所有流写进当前会话。可通过 `ConversationManager.listGroupSyncStates()` 查询当前 Runtime 对应的群映射；不要从 hash 或流 ID 猜所属会话。

## 5. 顺序、结束和断线补拉

- SDK 在同一 `(groupId, senderUserId, streamId)` 内按 seq 连续交付、去重；不同流之间没有全局顺序保证。同 seq 内容/身份冲突会明确报错。
- 服务端状态 `closed` 与客户端补齐是两件事。收到 seq=1，再查到 `closed/maxSeq=3`，SDK 仍须补到 2、3 后才通知接收侧 `closed`。缺尾包时，即使乱序缓冲为空也继续补拉。
- 同一个 Client 断线重连保留内存流游标，已有接收流无需等新 Push 才能尝试补拉。补拉有次数/分页预算，无进展会明确报错，不会无限空转；后续重连可再次恢复。
- `truncated` 表示部分早期包已经丢失，SDK 通知后尝试读取仍保留的尾部。之后出现 `closed` 也不会撤销已报告的丢失事实。
- 新 Client、页面刷新、进程重启没有旧流接收游标，不承诺恢复完整流式过程；durable 最终事实仍走原消息同步链路。
- 仅查询到的历史流不会被自动全部下载；新能力不自动激活所有非热点群，不以“流结束”作为冷启动 Ready 条件。
- 内部流目录查询只返回元数据，不为陌生历史流创建接收游标，避免大目录挤掉正在收流的跟踪；已知流继续补拉，底层主动状态/历史查询的观察语义不变。包根 Client 不新增流目录 API。

发送回执 `accepted` 只表示 IM 已接手，不等于接收端已展示。服务器可能在 end 在线写完后清除短期正文，网关写成功也不是应用处理 ACK，因此有限回放不能作为永久可靠历史。

## 6. 限制与升级

| 项目 | 当前合同 |
| --- | --- |
| 单包 data | 规范 JSON UTF-8 最多 32 KiB，必须是带非空 `type` 的对象 |
| streamId | 1–128 位，`[A-Za-z0-9._:-]`；同一流重试不变，结束后的新流用新 ID |
| seq | SDK 自动冻结，最大 9007199254740991；调用方不要填写或自行递增 |
| 服务端回放窗口 | 每流最多 2000 包 / 8 MiB；是保留窗口，不是整条流累计发送上限 |
| 缓存保留 | 新保留策略镜像发布后：未结束流最后一个有效新包写入后空闲 **1分钟**；有效end写入后 **30秒**。读取和重复包不续期；无接收者也不会延长窗口 |
| 手动补拉上限 | 底层协议每页最多 100 条；不是 durable 冷启动的 500 条分页 |
| 中继大小参数 | `relayMaxDataBytes` 对流包无效 |

IndexedDB 发送状态库版本从 1 升为 2。即使不启用 streaming，也要关注新 SDK 的库版本升级；升级时关闭旧标签页，旧 SDK 不能直接降级打开 v2 库。不要删库来处理未知发送结果。消费者必须更新实际 npm/浏览器制品，不能只更新源码依赖声明。

## 7. 联调验收与排错

至少验证：1→2→3 正常顺序、丢 2 后补齐、只收到 1 再查询 closed/maxSeq=3、同 Client 断线无新 Push 恢复、重复包不重复展示、窗口截断/过期明确提示、关闭订阅后不再收到回调、普通 durable 同步不受影响。

排查记录使用 `groupId + senderUserId + streamId`，单包再加 `clientMessageId/messageId/seq`、SDK 版本/构建号和本地接收时间。不记录 Token 或完整正文。

- `subscribeStreamEvents is not a function`：检查实际加载的浏览器/npm 包是否包含新版本。
- `UNSUPPORTED/UNSUPPORTED_VERSION`：核对本地配置、服务端版本和握手能力；不要静默当成功。
- durable receipt 的 `seq=null` 与流包的 `stream.seq` 不冲突；不能要求流式回执 `persisted=true`。
- 没有事件：先确认 Runtime/群已接入、AG 实际使用新流包发送、身份/群成员与目标环境一致，再查链路。

本地基线：`71c56ec` 已通过源码、补拉回归、类型、Node/浏览器产物与离线包验收；真实服务联调、浏览器 UI 及性能结果需另附环境、版本与证据。


### 2026-10-27 保留窗口调整

以上1分钟/30秒规则须由IM新保留策略镜像发布后生效，de3f1bb仍使用此前窗口。两端SDK调用参数无需改变；以服务端返回的expiresAtMs和状态为准。连续发包的流可以运行超过1分钟，空闲超过1分钟后不能再用旧streamId继续，需新ID和start。end超过30秒不保证恢复过程包。正文到期不代表AG本地Outbox可以删除unknown原包；服务端保留轻量防重放凭据也不等于保留了正文。
