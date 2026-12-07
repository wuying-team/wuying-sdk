> 状态更新（2026-10-15）：旧 OpenIM 与 Legacy/SingleAgent/Session 接口已经退役。本页相关旧接口描述只作历史对照；当前入口及云 API 迁移见 [JS OpenIM 退役与迁移](JS-OpenIM退役与迁移.md)。

> 当前版本只导出 `@wuying-team/wuying-sdk` 根入口。原 `/ag-message` 和 `/mindcenter` 导入已移除；业务流程保持不变，参见 [SDK 目录与导出](SDK-目录与导出.md)。

# MindCenter Web SDK 新增接口使用指南

2026-10-14 冷启动扩展：根入口支持 `Client.create(options, {clientId, initialSync: {readyGroupLimit:10, waitForAllGroups:false}})`。默认先补齐最近10群后消息链路 Ready，其余历史后台同步；0同默认，合法1–100。依赖全量初始历史时设 `waitForAllGroups:true`。这是新群消息链路的配置，不改变登录参数或普通 IM。首次创建后不能在同一单例上切换该策略，需先 close。细节见 [AGMessage 冷启动说明](AGMessage.md#冷启动与同步完成)。

更新日期：2026-09-24。实现基线：`7bb7e1f + 本次未发布改动` 加本地统一根 Client 改动（未发布），分支 `feature/gateway-im-optimzie`。
本文面向 Web 业务接入者，沿用原对外文档的“初始化 → Agent → 会话 → 消息 → 错误处理”顺序，描述当前代码，而非未交付的设计目标。示例不会包含真实凭据。

## 1. 选择正确入口

| 入口 | 用途 |
| --- | --- |
| `@wuying-team/wuying-sdk` | 本文统一入口：设备、Agent、会话、消息及本地查询。应用只需要这个统一入口 |

MindCenter 内部已经使用统一 ag-message Client，对外应用无需再创建底层 Client，也不需要自行拼装 `gateway.*` RPC、创建 IM 虚拟群或管理同步检查点。当前包不再导出独立 `/relay` 入口。

接入前确认拿到的 SDK 制品确实包含本版根 Client 的新 Manager；不能假定已安装的旧版本或公共 npm 包具有这些接口。浏览器需支持 WebSocket、Web Crypto 和可写 IndexedDB。纯 Node.js 没有默认 IndexedDB，测试注入 fake IndexedDB 不代表生产 Node 持久化方案。

### 与之前文档的差异

| 旧用法/设计 | 当前新入口用法 |
| --- | --- |
| 从独立 `/mindcenter` 导入业务 Client | 统一从包根导入 |
| 独立业务 Client 初始化 | 推荐 `Client.create(options, { clientId })`；根 Client 保留构造器，但同页面推荐工厂单例 |
| 凭据选择 | 沿用根 Client：有效 loginToken 优先，需同时提供 sessionId/endUserId；否则使用 authCode |
| `businessDataMode` | 仅影响 Legacy 试验版下游；默认新 Manager 始终走真实链路，不受该模拟开关影响 |
| `subscribeConversation` | 按数据使用 `subscribeMessages`、`subscribeTurn` 等 |
| 通用 `updateConversation` | `renameConversation`、`updateConversationConfig` 等具体方法 |
| 查询直接返回数组 | 通常返回 `Snapshot<T>`；分页数据为 `snapshot.data.items` |
| 仅使用 conversationId | 会话引用同时包含 `runtimeId` 和 `conversationId` |

[13 号早期接口合同](mindcenter-development/13-公开接口合同-初始化Agent与Conversation.md)及[旧业务测试版说明](NodeJS-业务测试版接入.md)用于理解历史，不应直接复制其示例到新入口。根 Client 默认 `buildAgentManager/buildConversationManager/buildAttachmentManager` 返回新接口；旧试验版通过 `buildLegacyAgentManager/buildLegacyConversationManager` 使用，其参数和返回保持旧版本约定。旧 Session、Skill、Model、ASP 等能力仍保留原链路；显式使用 Legacy IM 功能可能启动旧 OpenIM，新会话功能本身不启动它。

同名导出同步调整：根入口 `AgentManager/ConversationManager/Message/ConversationRef/BusinessError` 指向新合同；旧类型以 `LegacyAgentManager/LegacyConversationManager/LegacyMessage/LegacyConversationRef/LegacyBusinessError` 导出。其他既有产品类型不变；新配置类型导出名为 `ConversationSettings`，新错误码类型为 `BusinessErrorCode`，避免与根入口原有 Config/ErrorCode 混淆。

当前公开类型以 [model.ts](../src/model/business.ts) 为准。

## 2. 初始化、鉴权和生命周期

```ts
import { Client } from '@wuying-team/wuying-sdk';

export function fromAuthCode(authCode: string, clientId: string) {
  return Client.create({ authCode }, { clientId });
}

export function fromLogin(
  loginToken: string, sessionId: string, endUserId: string, clientId: string,
) {
  return Client.create({ loginToken, sessionId, endUserId }, { clientId });
}
```

| 参数 | 说明 |
| --- | --- |
| `authCode` | 由应用登录入口取得；SDK 完成登录换票 |
| `loginToken/sessionId/endUserId` | 已有登录态模式，三个字段均必填；sessionId 是登录会话标识，不是 AG conversationId |
| `clientId` | 应用配置的 Client ID，不是设备 ID、Agent ID 或 IM groupId |

AK/SK 获取 authCode 属于应用登录服务职责，不是新 Client 的参数。SDK 内部获取人的 IM Token、发现授权设备并连接中继；被控 AG 使用机器身份。不要把机器 IM Token 传作 loginToken，也不要把凭据写入日志、业务消息或浏览器持久配置。

根 Client 初始化会沿用既有登录初始化/刷新机制；`build*Manager` 不代表中继已就绪。首次目录调用会等待共享登录态、IM 换票和设备发现，首次设备业务调用才连接目标 Runtime。每个页面/账号生命周期维护一个 Client；切换账号先 `await client.close()` 再重新创建。logout 后旧实例与 Manager 不可继续使用，应重新 Client.create；页面刷新需要重新提供登录参数，不能假定凭据随 IndexedDB 自动恢复。

本次新增/调整的 Client 方法：`buildAgentManager(ctx)`、`buildConversationManager(ctx)`、`buildAttachmentManager(ctx)`、`close()`。Manager 构建方法返回 Promise；`close()` 停止连接、订阅和本地任务，不代表取消远端正在执行的 Turn。

## 3. 通用参数和返回结构

所有 Manager 方法第一个参数为 `Context`，无参数需求时传 `{}`：

```ts
import type { Context } from '@wuying-team/wuying-sdk';
const ctx: Context = { timeout: 30_000, traceId: crypto.randomUUID() };
```

- `timeout` 单位毫秒。普通调用默认 30 秒，允许 1–120 秒；流句柄默认 10 分钟，允许 1 秒–1 小时。
- `signal` 取消当前等待/订阅，不保证撤销已受理写操作。要停止 Agent 执行，调用 `cancelTurn`。
- `traceId` 用于诊断关联，不是请求重试凭据。
- `Int64` 使用十进制字符串，包括 revision、position 和部分时间字段；不要直接转 Number 后比较。
- `RuntimeRef = { runtimeId }`；`ConversationRef = { runtimeId, conversationId }`。

查询返回 `Snapshot<T> = { data, projection }`，其中 `projection.phase` 为 `initializing/ready/stale/resyncing/unavailable`，`coverage` 为 `partial/complete`。`ready` 不自动表示完整历史已经恢复，要同时看 coverage。数据为空或详情 undefined 不证明远端实体不存在。

订阅参数固定为 `{ onSnapshot(snapshot), onError(error) }`，两个回调都需提供；返回 `Promise<Subscription>`，使用 `unsubscribe()` 释放。通知是当前查询结果快照，不是“只新增一条”的事件。

## 4. 最小接入：发现设备、建群、发送、订阅

下面两个函数组成一个页面的基本接入。应用展示设备和 Agent 列表，让用户选择目标，再调用 `openGroup`；不要固定选列表第一项。

```ts
import { Client } from '@wuying-team/wuying-sdk';
import type { Snapshot, Page, Message } from '@wuying-team/wuying-sdk';

export async function discover(client: Client, runtimeId?: string) {
  const manager = await client.buildAgentManager({});
  const runtimes = await manager.listRuntimes({});
  const agents = runtimeId
    ? await manager.listAgents({}, { runtimeId }) : undefined;
  return { runtimes, agents };
}

export async function openGroup(
  client: Client, runtimeId: string, coordinatorAgentId: string,
  render: (snapshot: Snapshot<Page<Message>>) => void,
  reportError: (error: unknown) => void,
) {
  const api = await client.buildConversationManager({});
  const ref = await api.createConversation({ timeout: 30_000 }, {
    runtimeId, name: '远程协作群', mode: 'group', coordinatorAgentId,
    members: [{ agentId: coordinatorAgentId }],
  });
  const sub = await api.subscribeMessages({}, { ...ref, limit: 50 }, {
    onSnapshot: render, onError: reportError,
  });
  return {
    ref,
    send: (text: string) => api.sendMessage(
      { timeout: 30_000, traceId: crypto.randomUUID() }, { ...ref, text },
    ),
    dispose: () => sub.unsubscribe(),
  };
}
```

`openGroup` 本身只建群和订阅，用户点击发送时调用返回对象的 `send(text)`。页面销毁先 dispose，应用退出时 close。`sendMessage` 返回 `{ runtimeId, conversationId, clientMessageId, messageId, turnId }`，表示请求受理，不是 Agent 最终回复。

创建响应与数据同步独立：建群成功后 `getConversation` 可能暂时 undefined；等待会话订阅收到记录，不要为此重复创建。无需 Web 再调用建虚拟群接口，虚拟群由 AG 按会话同步流程创建。

### AgentManager 全部接口

| 方法 | req / 返回 data | 说明 |
| --- | --- | --- |
| `listRuntimes(ctx, options?)` | `Page<Runtime>` | 管控设备目录；state=unknown 不等于不可用 |
| `subscribeRuntimes(ctx, observer)` | 同上 | 目录及状态变化 |
| `listAgents(ctx, { runtimeId })` | `Agent[]` | 目标设备 Agent 目录 |
| `subscribeAgents(ctx, { runtimeId }, observer)` | 同上 | 目录订阅 |
| `listAgentModels(ctx, { runtimeId, agentId })` | `Model[]` | 未同步时可能 `SYNC_NOT_READY` |

选择 Agent 时结合 enabled、availability、capabilities；模型选择保留 SDK 返回的完整 modelId，不拆掉 provider 前缀。

## 5. 会话、成员与配置接口

下表的 `ref` 都指 `{ runtimeId, conversationId }`。除 create、订阅及查询外，写操作均经中继执行；“已接线”不等同于所有组合已完成生产验收。

| 方法 | 关键入参 | 返回值 / 当前范围 |
| --- | --- | --- |
| `createConversation` | 单聊：`{ runtimeId, name, mode:'single', agentId, config? }`；群聊：`{ runtimeId, name, mode:'group', coordinatorAgentId?, members, config? }` | `ConversationRef`；members 为非空 `{ agentId, displayName? }[]`，不可重复 Agent |
| `listConversations` | `{ runtimeId, archive?, agentId?, limit?, cursor? }` | `Snapshot<Page<Conversation>>`；archive 为 active（默认）/archived/all |
| `getConversation` | ref | `Snapshot<Conversation \| undefined>` |
| `subscribeConversations` | 与列表相同，再传 observer | `Subscription` |
| `renameConversation` | `{ ...ref, name }` | `ConversationRef` |
| `archiveConversation / unarchiveConversation` | ref | `ConversationRef`；归档不等于删除 |
| `getConversationConfig / subscribeConversationConfig` | ref，订阅另传 observer | `EffectiveConfig` 的快照/订阅 |
| `updateConversationConfig` | `{ ...ref, config, expectedVersion }` | `ConversationRef`；已接线，但当前 configure 能力标记仍保守关闭 |
| `listMembers / subscribeMembers` | `{ ...ref, includeRemoved? }`，订阅另传 observer | `Member[]` 的快照/订阅 |
| `addMember` | `{ ...ref, agentId, displayName?, modelId? }` | `{ ...ref, memberId }` |
| `updateMember` | `{ ...ref, memberId, expectedVersion, displayName?, modelId? }` | `{ ...ref, memberId }`；至少修改一个字段 |
| `removeMember` | `{ ...ref, memberId, expectedVersion }` | `{ ...ref, memberId }` |

`Config` 支持 `modelId` 和 `permissionPreset: 'ask' | 'approve-for-me' | 'full-access'`。EffectiveConfig 区分 desired、applied、application；desired 不证明底层 Agent 已应用。当前可能只返回 desired 和 application=unknown。

修改成员或配置时，把查询返回的 **writeVersion** 原样传入 expectedVersion，不要用 revision 替代。版本缺失时不构造猜测值；CONFLICT 后重新查询，让用户确认再修改。能力标记为 supported=false 时页面应关闭对应入口；当前资源、配置等保守标记不应被示例绕过。

## 6. 消息、分页、流式和取消

| 方法 | 关键入参 | 返回 |
| --- | --- | --- |
| `sendMessage` | `{ ...ref, text, targetMemberId?, attachmentIds? }` | `MessageAccepted`；当前支持文本及指定成员，非空 attachmentIds 尚不支持 |
| `sendMessageStream` | 同上 | 同步返回 `MessageStream`，不是 Promise |
| `listMessages / subscribeMessages` | `{ ...ref, limit?, cursor? }` | `Page<Message>` 快照/订阅 |
| `getMessageDetail` | `{ ...ref, messageId, itemCursor?, limit? }` | `Snapshot<MessageDetail \| undefined>`；含 message、items、complete、nextItemCursor |
| `getTurn / subscribeTurn` | `{ ...ref, turnId }` | `Turn \| undefined` 快照/订阅 |
| `cancelTurn` | `{ ...ref, turnId }` | `{ state: 'requested' \| 'cancelled' \| 'already_finished' }` |

limit 默认 50、范围 1–100。消息首屏取最新一页，页内按时间线顺序返回；nextCursor 用于更早的一页。加载历史时按 messageId 去重、合并对应页，不把所有页无条件追加。会话列表按置顶和最近活动排序。

cursor 是 SDK 的本地分页凭据，绑定查询范围和数据代次；不要解析、修改、跨会话/账号复用。CURSOR_EXPIRED 时从第一页重查。详情 complete=false 说明覆盖尚不完整，不等同于“没有更多 Item”。

### 页面如何防止重复气泡

- `subscribeMessages` 每次给的是当前页完整快照，同一页应整体替换；不要每次 `push(...items)`。
- Hub 临时消息可能以 `live:` 标识展示，Store 到达后会替换为权威消息 ID。若页面只 upsert 而从不移除旧 ID，会残留气泡。
- 多页缓存分别管理；当前页替换不能误删已经加载的历史页。不要同时用 observe 和 stream 对同一轮正文做追加。
- SDK 已按 Hub 源事件序号去重，Store 摘要与完整 Hub 文本不会再次拼接。缺少 Item 跨度证据时等待同步，不猜测生成额外消息。

### 单次发送的流句柄

下面是上一节 send + observe 的替代方案；不要为了监听同一条消息再发送一次。

```ts
import type { ConversationManager, SendRequest, StreamChunk } from '@wuying-team/wuying-sdk';

export async function sendWithStream(
  api: ConversationManager, request: SendRequest,
  render: (chunk: StreamChunk) => void,
) {
  const stream = api.sendMessageStream({ timeout: 600_000 }, request);
  // 如需取消执行，可在 UI 按钮中调用 stream.cancel()。
  const accepted = await stream.accepted;
  for await (const chunk of stream) render(chunk);
  const terminal = await stream.result;
  return { accepted, terminal };
}
```

当前 Stream 实际产出 `kind:'message'` 和 `kind:'turn'`。类型保留了 text.delta/text.replace，但当前实现没有输出它们，不要只监听这两类事件。message 是完整快照，应替换正文而非追加。Store Turn 的权威终态才兑现 result；Hub TEXT_MESSAGE_END 不能证明整轮执行成功。

result 成功终态为 completed/cancelled/interrupted；failed 会 reject。调用方应捕获整个异步流程的错误。break/iterator.return、AbortSignal 及等待超时只停止本地消费，不自动取消远端；`stream.cancel()` / `cancelTurn()` 才请求业务取消，返回 requested 时仍应观察 Turn。

## 7. 已公开但未完整接通的接口

| 接口 | 入参概要 | 当前限制 |
| --- | --- | --- |
| `listInteractions / subscribeInteractions` | `{ ...ref, state?:'pending'\|'all' }` | 当前缺少授权交互投影，返回 UNSUPPORTED |
| `respondPermission` | `{ ...ref, interactionId, optionId, expectedVersion }` | 生产命令适配未接通 |
| `respondQuestion` | `{ ...ref, interactionId, expectedVersion, answer }` | answer 为 `{ answers:[{questionId, optionIds, text?}] }` 或 `{ skip:true }`；生产适配未接通 |
| `stageAttachment` | `{ ...ref, file: Blob, name }` | 上传接线未完成 |
| `getAttachmentAccess` | `{ ...ref, attachmentId, purpose:'preview'\|'download' }` | 访问接线未完成 |

这些是公开类型合同的一部分，不要因方法存在就开放功能按钮。当前没有对外的通用 SQL、原始表写入、原始 Hub 订阅或 Store/Hub 独立拉取 API。

## 8. 数据来源、恢复和游标

```text
写：应用 → Manager → ag-message 内部控制中继 → AG → Agent
读：AG push_outbox → agMessage 虚拟群 → SDK IndexedDB → 查询/订阅
```

Store 是 AG 表变更的事实来源。Hub 保留在 native_outbox 原始归档，供查询实时合并；它不反写 Store 表记录。设备目录、Agent 和模型目录还有管控/初始化查询来源，因此不能说所有接口都是纯离线查询。

当前网络层按 groupId 拉取混合 Store/Hub 消息，共用群级 receivedSeq（连续入收件箱）与 appliedSeq（连续业务应用）；本地业务检查点按 `agmsg:<groupId>:store` / `agmsg:<groupId>:hub` 分开，值是 AG Outbox ID。IM seq 与 Outbox ID 不是同一编号。当前尚未实现 Store/Hub 独立网络补拉；某条消息处理失败可能阻塞该群后续业务应用。

SDK 管理入收件箱、业务落库、检查点和重放去重，应用只使用业务分页 cursor。刷新后重新鉴权并建立授权设备连接，SDK继续本地恢复和远端补拉；不要通过清空数据库修复暂时不同步。

当前无法仅凭增量保证 AG 全库逐表完整恢复：首次接入所需快照/历史、字段覆盖和服务端保留范围仍需单独验收。coverage=partial 时尤其不能宣称已完整同步。账号切换需关闭旧 Client，多标签页并行协调与完整离线登录并非本指南承诺的能力。

## 9. 错误处理

```ts
import { BusinessError } from '@wuying-team/wuying-sdk';
export function explainFailure(error: unknown): string {
  if (!(error instanceof BusinessError)) return '发生未识别错误';
  if (error.outcome === 'unknown') return `结果待确认，请勿重复提交（${error.code}）`;
  if (error.code === 'CONFLICT') return '数据版本已变化，请刷新后确认';
  if (error.code === 'UNAUTHENTICATED') return '请重新登录';
  return `${error.code}${error.traceId ? `，追踪号 ${error.traceId}` : ''}`;
}
```

| 错误 | 建议 |
| --- | --- |
| INVALID_ARGUMENT | 检查签名、登录凭据配套字段、必填字段和分页范围 |
| UNAUTHENTICATED / FORBIDDEN | 重新登录或检查目标授权，不换身份绕过 |
| SYNC_NOT_READY / RUNTIME_OFFLINE | 展示未就绪；检查设备和同步状态 |
| STORAGE_UNAVAILABLE | 提示浏览器持久化异常；不能伪造同步完成 |
| UNSUPPORTED | 关闭该能力入口，核对本版能力表 |
| CONFLICT / CURSOR_EXPIRED | 分别重新获取 writeVersion 或重新分页 |
| TIMEOUT / CANCELLED / OUTCOME_UNKNOWN | 结合 outcome 判断；unknown 不能当未执行后自动重发 |
| PROTOCOL_ERROR / BUSINESS_REJECTED | 保留 code 和 traceId，排查协议或 AG 拒绝原因 |
| NOT_FOUND / CLIENT_CLOSED | 检查引用或创建新 Client 生命周期 |

outcome 为 not_started/confirmed/unknown；retryable 是 SDK 提示，不是允许业务盲目重发的幂等保证。当前 AG 某些同时带 result:null 与 error 的响应可能被归类为 PROTOCOL_ERROR，命令跟踪也可能最终呈现结果未知；不要据此认定 AG 未收到。跨刷新未决请求恢复仍有限，SDK 不自动重放写入正文。

## 10. Demo 与验证范围

现有 [MindCenter Workspace Demo](../examples/mindcenter-workspace/README.md) 展示上述 Manager 的使用。本机 AgentShell 登录态入口是 Demo 配套开发服务功能，不是 SDK 对外生产认证接口。

- 当前源代码及签名依据：[Client](../src/client.ts)、[Manager](../src/manager/conversation-manager.ts)、[公开类型](../src/model/business.ts)。
- 当前实现与限制：[17 实现清单](mindcenter-development/17-SDK内部实现与接入清单.md)。
- 已记录的真实环境局部验收：[18 本地链路验收](mindcenter-development/18-20260924本地链路验收.md)，不能推广为全部接口验收。
- 本文新增文档及示例校验不执行真实建群、发送或取消操作，不代表新增端到端验收。

## 用户级会话查询与搜索

```ts
const conversations = await client.buildConversationManager({});
// 当前租户/用户全部已缓存运行端，未连接的运行端不会被自动连接。
const all = await conversations.listConversations({}, { archive: 'all', limit: 50 });
const matches = await conversations.listConversations({}, { search: '项目', archive: 'all' });
// 可选运行端筛选；此路径维持已有连接与流式状态语义。
const device = await conversations.listConversations({}, { runtimeId, archive: 'all' });
```

`subscribeConversations` 接受相同筛选；省略 runtimeId 时监听账号内的副本提交。search 当前只匹配会话名称，不搜索消息正文。渲染列表和持有引用时使用 runtimeId + conversationId，发送、重命名、读取会话明细时传回原记录的 runtimeId。账号汇总为本地 stale/partial 视图，不保证所有远端历史均已下载。历史实例冲突返回 CONFLICT，不静默使用较大的 Outbox 序号。详见 [IndexedDB 迁移](./MindCenter-IndexedDB表结构与迁移.md)。
