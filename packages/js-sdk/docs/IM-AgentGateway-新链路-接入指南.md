# IM-AgentGateway 新链路接入指南

> **已退役（2026-10-07），仅供历史追溯。**独立 `@wuying/agent-im-v2` Node/Web 私有包及专属本地 relay 示例、预发脚本均已移除；下文 import、构建和联调命令不可执行，也不能作为当前接入指南。当前业务接入请查阅同目录的 `AGMessage.md` 和 SDK 根包文档。

## Agent IM V2 SDK 使用手册

### 1. 适用范围

`wuying-sdk-nodejs/packages/agent-im-v2` 是新移动端、Web/H5 与移动容器使用的独立 V2 SDK：

- 只访问 `/agent/v2/**`；
- 不依赖旧 IM SDK、旧消息缓存或旧会话管理器；
- IM 下发的九表数据写入 SDK 自己的 IndexedDB；
- UI 只查询 SDK 公开 View，不直接渲染 HTTP/WS payload；
- WebSocket 只是低延迟通知，IndexedDB 事务提交后的查询结果才是 UI 输入；
- Relay 是 online-only RPC，不是消息、历史或建群接口。

当前 package 已合入 `feature/gateway-im-optimzie`，但仍是 `private: true`，根 workspace、统一 lockfile、CI 和发布渠道尚待集成 owner 接线。接线完成后统一从包名导入：

```typescript
import {
  AgentIMError,
  createAgentIMClient,
  type AgentIMClient,
  type AgentIMEvent,
  type AuthenticatedWebSocketProvider,
} from '@wuying/agent-im-v2';
```

接线前可在仓库内直接构建验证：

```bash
cd wuying-sdk-nodejs/packages/agent-im-v2
npm install
npm run verify
```

### 2. 初始化依赖

宿主至少提供人的身份凭证和 IM V2 地址：

```typescript
const credentialProvider = {
  getUserID: () => currentUser.wyUserID,
  getAccessToken: async () => authService.getValidHumanToken(),
  refresh: async () => authService.refreshHumanToken(),
};

const endpointProvider = {
  getV2HttpURL: () => 'https://im.example.com',
  getV2WsURL: () => 'wss://im.example.com/agent/v2/ws',
};
```

`getAccessToken()` 复用 manage-api/Auth RPC 已签发的当前 IM 人类 token，不存在第二套 V2 JWT。SDK 不调用 manage-api 签发接口、不接触服务端 secret、不接受 body 自报 user ID，也不能拿 Agent/Endpoint 凭证调用公共接口。V2 HTTP 固定使用 `Authorization: Bearer`；Legacy `token` header 只留给旧链。

`deviceInstanceID` 必须在一次安装内稳定保存，不能每次刷新页面随机变化；重装、清数据或强制撤销后提升 `deviceGeneration`。

### 3. HTTP-only 模式

公共 WebSocket 已冻结为“一次性 ticket”方案，但 IM/SDK 实现合入前仍使用 HTTP-only 模式完成页面查询和联调：

```typescript
const client = createAgentIMClient({
  credentialProvider,
  endpointProvider,
  deviceInstanceID: deviceStorage.getStableDeviceID(),
  deviceGeneration: '1',
  platform: 'web',

  // 移动容器/具备推送能力的宿主传入真实值。
  devicePush: {
    provider: hostPush.provider,
    token: hostPush.token,
    capabilities: hostPush.capabilities,
  },
});

await client.connect();
```

合同已固定纯 Web/H5 使用 `push_provider=none`、空 push token。当前 SDK 分支尚未完成该改动，过渡期只有本地开发和 mock 联调可用原显式开关：

```typescript
const client = createAgentIMClient({
  credentialProvider,
  endpointProvider,
  deviceInstanceID: deviceStorage.getStableDeviceID(),
  platform: 'web',
  allowUnresolvedPushRegistrationForDevelopment: true,
});
```

该开关不得用于生产。开发整改后，platform=web 且未注入 devicePush 将自动编码 provider=none/token空；移动容器声明真实 provider 时仍必须传非空 token。

HTTP-only 模式没有实时 WS hint。页面进入前台、打开会话或用户手动刷新时调用 `refreshConversation()`；周期刷新频率由产品与服务端容量共同配置，禁止 UI 自行高频轮询。

### 4. 一次性 Ticket WebSocket 模式

目标生产链路固定为：

```text
现有 human token
→ HTTPS POST /agent/v2/ws-tickets（Authorization: Bearer）
→ IM 校验 token、Origin 与 durable device generation
→ 返回约30秒有效、一次性 ticket
→ new WebSocket(wss://.../agent/v2/ws?ticket=...)
→ 首帧 device handshake
→ agent.session.established.v2
```

长期 access token 不能进入 WS URL、首帧、IndexedDB 或日志。ticket 被使用、过期或建连失败后不能复用，必须重新申请。

当前代码中的 `AuthenticatedWebSocketProvider` 只是实现冻结前的临时安全边界；鉴权整改将其改为异步 override，默认浏览器由 SDK 自己换票建连。在整改合入前，只有宿主已经具备等价一次性票据能力时才临时注入：

```typescript
const authenticatedWebSocketProvider: AuthenticatedWebSocketProvider = {
  openAuthenticated(url) {
    // 过渡接口：url 必须已经携带短期、一次性连接 ticket。
    return new WebSocket(url);
  },
};

const client = createAgentIMClient({
  credentialProvider,
  endpointProvider,
  deviceInstanceID: deviceStorage.getStableDeviceID(),
  devicePush: hostPush,
  authenticatedWebSocketProvider,
});
```

禁止把长期 access token 拼到普通 URL。没有该 provider 时当前版本会禁用 WS 并继续使用 HTTP，不会建立匿名连接。鉴权实现完成后，ticket 服务暂时不可用也只降级为 V2 HTTP，不得 fallback 到旧消息链。

### 5. 连接与初始同步

```typescript
await client.connect();

const health = client.getHealth();
const diagnostics = client.exportDiagnostics();
```

`connect()` 会完成：

1. 获取 human identity 和既有 IM token；
2. 打开 V2 IndexedDB；
3. 注册 device；
4. 选举当前浏览器 origin 的唯一 network owner；
5. 同步群列表；
6. 同步最近会话的九表、消息和当前流状态；
7. 鉴权整改后由 network owner 换取一次性 ticket 并建立 WS；当前版本有安全 provider 才建立，否则保持 HTTP 模式。

注册或首次群同步失败时 `connect()` 会 reject，同一个 Client 修复外部状态后可以重试。业务方不能在 `connect()` 失败后继续调用查询方法并假定数据已就绪。

默认初始同步最近 5 个会话。打开具体会话前建议显式刷新：

```typescript
await client.refreshConversation(groupID);

const state = await client.getSyncState(groupID);
if (state.needsReplicaSnapshot || state.needsMessageSnapshot) {
  // 展示同步中状态，不直接读取网络 payload。
}
```

`refreshAll()` 可用于前台恢复后的批量同步。当前 `refreshAll({recentLimit})` 的参数尚未生效，接入方暂时调用无参版本。

### 6. 查询接口

#### 6.1 会话列表

```typescript
const conversations = await client.listConversations({
  includeArchived: false,
});

for (const conversation of conversations) {
  renderConversation({
    id: conversation.groupID,
    title: conversation.name,
    lastMessage: conversation.lastMessage,
    unreadCount: conversation.userState.unreadCount,
    pinned: conversation.userState.isPinned,
    archived: conversation.userState.archived,
    canSend: conversation.canSend,
  });
}
```

列表只返回 canonical conversation，不把多 AG 的 source conversation 渲染成多个顶级会话。当前 `ConversationListQuery.limit` 尚未生效，不要用它实现 UI 分页。

#### 6.2 会话详情和 source conversations

```typescript
const detail = await client.getConversation(groupID);
if (!detail) return;

console.log(detail.summary);
console.log(detail.canonical);
console.log(detail.sourceConversations); // 多 AG 的来源会话，只用于详情/诊断
```

#### 6.3 群成员

```typescript
const members = await client.listConversationMembers(groupID);

const mentionTargets = members.filter(
  (member) => member.targetable && member.membershipStatus === 'active',
);
```

发送 mention 时必须同时提交 `groupMemberID + agentIdentityID`。显示名只能用于 UI，不能作为执行目标。

#### 6.4 消息时间线

```typescript
const rows = await client.listConversationMessages(groupID, { limit: 50 });

for (const row of rows) {
  switch (row.kind) {
    case 'message':
      renderFormalMessage(row.message);
      break;
    case 'sending':
      renderOptimisticMessage(row);
      break;
    case 'live':
      renderStreamingOverlay(row);
      break;
  }
}
```

正式消息按 IM `messagePosition` 排序。`sending` 是本机乐观发送状态，`live` 是可丢的临时流；两者都不是第二份历史消息。

本地时间线当前只使用`beforePosition + limit`；不要把`MessagePageQuery.cursor`当作UI本地分页游标。服务端opaque cursor由SDK同步层引擎内部持有。

#### 6.5 单条消息详情

```typescript
const detail = await client.getConversationMessageDetail(groupID, messageID);
if (!detail) return;

renderMessage(detail.message);
renderTurn(detail.turn);
renderTurnItems(detail.items);
renderPermissions(detail.permissions);
renderArtifacts(detail.artifacts);
renderAttachments(detail.attachments);

if (!detail.complete) {
  showPartialDetailWarning();
}
```

详情查询通过 message/turn/item 的明确锚点关联数据，不按时间或文本猜测。多锚点存在歧义或本地扫描达到安全上限时，`complete=false`。

### 7. 九表查询覆盖

SDK 已完整恢复九表，但公开查询层当前按 UI 场景提供聚合 View：

| 数据 | 当前公开入口 |
|---|---|
| conversations | `listConversations`、`getConversation` |
| conversation_member | `listConversationMembers` |
| conversation_message | `listConversationMessages`、`getConversationMessageDetail` |
| turns | `getConversationMessageDetail().turn` |
| turn_items | `getConversationMessageDetail().items` |
| permissions | `getConversationMessageDetail().permissions` |
| conversation_artifacts | `getConversationMessageDetail().artifacts` |
| attachments | `getConversationMessageDetail().attachments` |
| agent_session | 已落 IndexedDB，尚无独立公开查询方法 |

接入方不得 import `src/store/**`、不得直接打开 SDK IndexedDB，也不得把底层 Record 当公共合同。需要会话级独立查询 AgentSession、Turn、Permission、Artifact 或 Attachment 时，应由 SDK 增加公开 Query Facade。

### 8. 订阅与重新查询

通知只表示“本地事务已经提交，可以重新查询”，不携带供 UI 直接渲染的权威 payload：

```typescript
const subscription = client.observeConversationMessages(groupID, async () => {
  const rows = await client.listConversationMessages(groupID, { limit: 50 });
  renderTimeline(rows);
});

const detailSubscription = client.observeConversationMessageDetail(
  groupID,
  messageID,
  async () => {
    renderDetail(await client.getConversationMessageDetail(groupID, messageID));
  },
);

// 页面卸载
subscription.unsubscribe();
detailSubscription.unsubscribe();
```

也可以订阅全局状态事件：

```typescript
const allEvents = client.subscribe((event: AgentIMEvent) => {
  if (event.type === 'connection.state_changed') {
    renderConnectionState(event.state);
  }
});
```

### 9. 创建群和等待可对话

创建会话必须调用群接口，禁止使用 Relay：

```typescript
const created = await client.createGroup({
  name: '数据核对群',
  masterGatewayEndpointID: selectedComputerGatewayEndpointID,
  historyPolicy: 'since_join',
  members: [
    { agentIdentityID: agentAIdentityID },
    { agentIdentityID: agentBIdentityID },
  ],
});

const active = await client.waitUntilGroupActive(created.groupID, {
  timeoutMs: 60_000,
});
```

`pending_ag_binding` 或 `master_offline` 阶段不可发送。`waitUntilGroupActive()` 返回前，页面可以展示“正在连接云电脑”。

### 10. 发送消息

```typescript
const result = await client.sendMessage({
  groupID,
  clientMessageID: crypto.randomUUID(),
  contentType: 'text',
  content: '@B1 请完成数据核对',
  dataJson: {},
  mentions: [
    {
      groupMemberID: selectedMember.groupMemberID,
      agentIdentityID: selectedMember.agentIdentityID,
    },
  ],
});

switch (result.sendState) {
  case 'sent':
    break;
  case 'processing':
    scheduleSendResultQuery(result.clientMessageID, result.retryAfterMs);
    break;
  case 'unconfirmed':
    await client.resolveUnconfirmed(groupID, result.clientMessageID);
    break;
  case 'failed':
    showSendFailure(result.errorCode);
    break;
}
```

公开消息始终全群可见；`mentions` 只决定 ExecutionDelivery 的目标 Agent。没有 mention 时，由主管理 AG 决定执行者。

`unconfirmed` 表示网络结果未知，必须用相同 `clientMessageID` 查询，不能立即生成新 ID 重发。只有明确 `failed` 后用户主动重发，才使用新的 clientMessageID：

```typescript
await client.resendFailed(groupID, failedClientMessageID, {
  contentType: 'text',
  content: '重新发送的内容',
});
```

仅重试 Agent 执行而不创建第二条消息：

```typescript
await client.retryExecution(groupID, {
  messageID,
  targets: [{ groupMemberID, agentIdentityID }],
});
```

### 11. 用户态、权限和附件

```typescript
await client.updateGroupUserState(groupID, {
  lastReadPosition: latestVisiblePosition,
  isPinned: true,
  archived: false,
});

await client.resolvePermission(groupID, {
  kind: permissionReceiptKind,
  idempotencyKey: crypto.randomUUID(),
  dataJson: permissionReceiptData,
});

const handle = await client.resolveAttachmentContent(groupID, attachmentID);
await fetch(handle.contentURL, { method: handle.method });
```

`permissionReceiptKind/permissionReceiptData`必须来自业务方与IM冻结的receipt合同，SDK不会根据按钮文字猜字段。附件 URL 是短时句柄，只能临时使用，不能写入 IndexedDB、业务数据库、日志或长期缓存。权限提交成功不代表本地 permission row 已终态，仍等待 ReplicaChange 更新后重新查询详情。

### 12. Relay

同步调用：

```typescript
const result = await client.relaySync({
  namespace: 'conversation.config',
  action: 'query',
  target: { groupID, groupMemberID, agentIdentityID },
  payloadJson: {},
  timeoutMs: '3000',
});
```

异步回调：

```typescript
const handle = await client.relayAsync(
  {
    namespace: 'conversation.config',
    action: 'update',
    target: { groupID, groupMemberID, agentIdentityID },
    payloadJson: { mode: 'compact' },
  },
  (result) => consumeRelayResult(result),
);

// 只取消本地等待，不撤销 AG 已接受的业务。
handle.cancelWait();
```

Relay 不得用于：

- 创建群或会话；
- 发送普通 prompt/聊天消息；
- provision、membership、topology、cutover；
- 需要离线可靠投递或写入历史的业务。

### 13. 错误处理

```typescript
try {
  await client.refreshConversation(groupID);
} catch (error) {
  if (!(error instanceof AgentIMError)) throw error;

  switch (error.code) {
    case 'MASTER_GATEWAY_OFFLINE':
      showReadOnly('主管理云电脑离线');
      break;
    case 'GROUP_NOT_READY':
      showReadOnly('群组正在初始化');
      break;
    case 'CURSOR_EXPIRED':
      // SDK 同步层会按合同执行完整重建；UI 只显示同步中。
      showSyncing();
      break;
    default:
      showError(error.message);
  }
}
```

不要根据错误文本做逻辑判断，只识别稳定 `error.code`。`NETWORK_UNCERTAIN` 不能当作服务端明确失败。

### 14. 页面和登录生命周期

```typescript
// 前台恢复
await client.refreshAll();

// 退出登录或切换用户
await client.close();
```

切换用户必须销毁旧 Client 并创建新实例，不能复用旧 user namespace。多 Tab 场景由 SDK 选举一个 network owner，其他 Tab 只接收本地失效通知并重新查询 IndexedDB。

## 附录：已退役的 302/303 气泡验证方案

以下方案在 2026-09-04～09-09 用于本地/预发方案验证，未成为对外正式链路。其 `/agent/*`、8 张 `agent_*` 表和根 SDK `native-im` 实现已从代码退役；本节仅作设计归档，不得用于新接入或运行时容错。

### 概述

二期多 Agent 的消息展示分两层：**流式帧（302）管实时过程，气泡帧（303）管消息列表**。

- **302 流式帧**：turn_item 级 delta（text_delta/tool_call 等），打字机效果、过程展示
- **303 气泡帧**：气泡级终态（completed/folded/failed/interrupted），消息列表更新、折叠/完成渲染

**气泡模型**：一条气泡 = AG 侧一个 conversation_messages 行的 IM 镜像。同一气泡可能先推 running 版（进行中），后推 completed 版（终态）——SDK 按 position upsert 覆盖，不需要区分"新消息"还是"更新"。

### 类型定义

```typescript
// 气泡状态（镜像 AG execution_status）
type BubbleStatus = 'pending' | 'running' | 'folded' | 'completed' | 'failed' | 'interrupted';

// 气泡类型
type BubbleKind = 'user' | 'assistant' | 'system';

// 气泡消息
interface AgentConversationMessage {
  position: number;              // IM 分配，首插定锚永不变
  gatewayMessageID: string;      // 实体键（cmsg_xxx），SDK 端 dedup
  sourceConversationID?: string; // 归属 child 会话追溯
  turnID?: string;               // 所属 turn
  startItemPosition?: number;    // 展开详情的 turn_item 区间起点
  endItemPosition?: number;      // 展开详情的 turn_item 区间终点
  kind: BubbleKind;              // user/assistant/system
  sender: string;                // 翻译后 IM 身份（agi-/wyId/__user__）
  content: string;               // 气泡摘要文本（空为合法态）
  dataJSON: string;              // AG summary_output_json 原样（含 item_stats/artifacts）
  status: BubbleStatus;          // 当前状态
  createdAt: number;             // 毫秒时间戳
  updatedAt: number;             // 最后更新时间
}
```

### facade 方法

```typescript
// AgentManager 新增（通过 client.buildAgentManager({}) 获取）

/** 气泡时间线一页（本地缓存优先，后台补拉；返回 position 升序） */
async getConversationBubbles(
  ctx: ExecutionContext,
  sessionID: string,           // groupID（纯数字）
  options?: { limit?: number }, // 默认 50
  ...opts: CallOption[]
): Promise<AgentConversationMessage[] | null>;

/** 展开气泡详情（气泡 + 区间 turn_items，含思考过程/工具调用/正文） */
async getAgentBubbleDetail(
  ctx: ExecutionContext,
  sessionID: string,           // groupID（纯数字）
  position: number,            // 气泡行的 position
  ...opts: CallOption[]
): Promise<AgentBubbleDetail | null>;

// AgentBubbleDetail 结构
interface AgentBubbleDetail {
  bubble: AgentConversationMessage;  // 权威气泡行
  items: AgentTurnItem[];            // 展开区间内的 turn_item（position 升序）
  incomplete: boolean;               // true = 区间有缺口（补拉中/失败）
}
```

> **装配前置**：这两个方法依赖 BubbleManager（M8 装配时挂到 container）。装配完成前调用会抛 `SDKError(ErrCodeInvalidParameter)`。

### 渲染指南

#### 消息列表

按 position 升序渲染气泡。

| status | 渲染方式 |
|--------|----------|
| `completed` | 正常渲染 |
| `folded` | 折叠块（可展开旧段） |
| `failed` / `interrupted` | 正常渲染 + 状态样式 |
| `running` / `pending` | 通常不直接出现在列表（在流式帧通道实时展示）；断线重连拉到时显示"生成中" |

#### 发送者显示

`sender` 字段是翻译后的 IM 身份（`agi-*` 为 agent，`wy-*` 为人类）。从群成员列表解析显示名和头像。

#### 内容为空

`content` 为空是合法态（AG 侧 1MB 字节帽清空摘要时会产生空 content）。按 `kind` 做回退渲染：

- `user` → 显示原文
- `assistant` → 显示"已生成回复"占位
- `system` → 显示"系统通知"占位

#### 展开详情

点击气泡时调 `getAgentBubbleDetail`，用返回的 `items` 渲染：

| turn_item kind | 渲染 |
|----------------|------|
| `reasoning` / thinking 类 | 思考过程块（可折叠） |
| `tool_call` | 工具调用卡（名称/入参/结果从 dataJSON 取） |
| assistant 正文 | 正文 markdown |
| `question` / `interaction` | 权限/提问卡（沿用现有 AgentPermission 事件的渲染约定） |

#### 折叠段展开

`folded` 气泡的 `dataJSON` 里有完整的 sealed 摘要（text + item_stats + artifacts），可直接展示；也可以进一步展开看区间内的 turn_items。

### 数据流

```
AG 侧产生气泡（conversation_messages 行）
  → push_outbox → im_consumer → transformer → Kafka → agenttransfer
  → IM-Server 落库 agent_conversation_message
  → 终态时 303 push 通知全群成员
  → SDK 收到 303 → BubbleManager.handlePush → 按 (conversationID, position) upsert 本地
  → SDK 断线重连 → /agent/sync?layer=messages 补拉 → 拿到 OTS 覆盖后最新版
```

### 注意事项

1. **upsert 不是 insert**：同 `(conversationID, position)` 可反复覆盖（running → completed）。push 与 sync 双到达时后到者覆盖先到者。
2. **双游标独立**：气泡游标（bubble_max_position）与 turn_item 游标（max_position）独立推进，互不引用。
3. **303 不推进 turn_item 游标**：303 帧只影响气泡层，不影响 turn_item 层的同步状态。
4. **发送确认**：用户消息发送后，权威行通过 303 回推确认（`ex.client_msg_id` 匹配乐观行）。
