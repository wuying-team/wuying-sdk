> 此文档包含已退役的旧 Session/Legacy 接口，仅作历史参考。当前接入请使用 [JS 新版交互接入](docs/JS-新版交互接入.md)，迁移差异见 [JS OpenIM 退役与迁移](docs/JS-OpenIM退役与迁移.md)。

# 无影 SDK (JS/Node.js) 使用文档

本文保留为 V1 历史参考。新接入与测试交付请使用 [Node.js SDK API V3](docs/NodeJS-SDK-API-V3.md)，后续新版接口在新文档中持续维护；不要将本文的 Session/OpenIM 示例直接用于新版 Conversation 链路。

> 当前 JS SDK 只公开包根入口，新 IM 与中继是内部实现。参见 [SDK 目录与导出](docs/SDK-目录与导出.md)。

**SDK 版本**: wuying-sdk-nodejs | **更新时间**: 2026年9月3日

---

## 目录

- SDK 初始化
- Client 类
- AgentManager 类
- 会话解散（DismissSession）
- FOTA 升级
- 多 Agent 新链路（二期）
- SingleAgentManager 类
- SkillManager 类
- CreditManager 类
- AspManager 类
- 模型便捷方法
- 事件订阅
- 调用选项
- 基础类型
- 错误处理
- 完整使用示例
- FAQ

---

## SDK 初始化

### 全局单例模式

SDK 采用全局单例模式初始化，全局只会创建一个 Client 实例。

**浏览器环境（ESM）**：

```javascript
// 使用发布包中的 demos/wuying-sdk.mjs
import { Client } from './wuying-sdk.mjs';

// 或者使用 sdk/browser/index.mjs
import { Client } from './sdk/browser/index.mjs';
```

**Node.js 环境**：

```javascript
// ESM 模块
import { Client } from './sdk/nodejs/index.mjs';

// CommonJS 模块
const { Client } = require('./sdk/nodejs/index.js');

// 或通过 NPM 包安装后使用
import { Client } from '@wuying-team/wuying-sdk';
```

// 创建 Client（全局单例）
const client = Client.create({
  authCode: 'your-auth-code'
});

// 构建各类 Manager
const agentManager = await client.buildAgentManager({});
const skillManager = await client.buildSkillManager({});

// 清理资源（关闭 TaskPoller 等内部资源）
await client.close();     // 彻底销毁
await client.logout();    // 仅清理状态
```

---

## Client 类

### ClientOptions 接口

```typescript
interface ClientOptions {
  authCode: string;  // 必需
}
```

### UserConfig 接口

```typescript
interface UserConfig {
  timeout?: number;                    // 默认 30000ms
  maxRetries?: number;                 // 默认 3
  logger?: Logger;
  clientId?: string;                   // 默认 'sdk-client'
  imDataDir?: string;                  // 默认 '/openim_db'
  imPlatformId?: number;               // 默认 1
}
```

### 主要方法

| 方法 | 签名 | 说明 |
|------|------|------|
| `create()` | `static create(options: ClientOptions, userConfig?: UserConfig): Client` | 获取或创建全局单例 |
| `buildAgentManager()` | `async buildAgentManager(ctx: ExecutionContext): Promise<AgentManager>` | 构建多 Agent 管理器 |
| `buildSingleAgentManager()` | `async buildSingleAgentManager(ctx: ExecutionContext): Promise<SingleAgentManager>` | 构建单 Agent 管理器 |
| `buildSkillManager()` | `async buildSkillManager(ctx: ExecutionContext): Promise<SkillManager>` | 构建技能管理器 |
| `buildCreditManager()` | `async buildCreditManager(ctx: ExecutionContext): Promise<CreditManager>` | 构建积分管理器 |
| `buildAspManager()` | `async buildAspManager(ctx: ExecutionContext): Promise<AspManager>` | 构建流化管理器 |
| `subscribeEvent()` | `subscribeEvent(callback, ...opts): SubscriptionHandle` | 订阅全局事件 |
| `listSubscriptions()` | `listSubscriptions(): SubscriptionInfo[]` | 列出活跃订阅 |
| `logout()` | `async logout(): Promise<void>` | 清理状态（保留实例） |
| `close()` | `async close(): Promise<void>` | 彻底销毁实例，关闭 TaskPoller 等内部资源 |

---

## AgentManager 类

多 Agent、多会话统一管理器。

### 请求类型

```typescript
interface GetAgentListRequest {
  pageNum?: number;      // 默认 1
  pageSize?: number;     // 默认 20
  keyword?: string;
  // 是否查询 FOTA 升级信息，为 true 时 Agent 的 fotaUpdate 字段会被填充
  queryFotaUpdate?: boolean;
}

interface GetSessionListRequest {
  agentID?: string;
  offset?: number;       // 默认 0
  count?: number;        // 默认 20
  keyword?: string;
}

interface CreateSessionRequest {
  agentID: string;  // 必需
}

interface DismissSessionRequest {
  /**
   * 要解散的会话 ID（POP API GroupId）
   * 必须是纯数字，**不能带 `sg_` 前缀**
   * 可直接使用 Session.groupId，若从 OpenIM conversationId 获取需手动去除前缀
   */
  sessionID: string;
}

interface SendTextMessageRequest {
  sessionID: string;
  content: string;
}

interface SendImageMessageRequest {
  sessionID: string;
  imagePath: string;
}

interface SendFileMessageRequest {
  sessionID: string;
  filePath: string;
}

interface SendMergerMessageRequest {
  sessionID: string;
  title: string;
  summaries: string[];
}

interface SendCompositeMessageRequest {
  sessionID: string;
  title: string;
  texts?: string[];
  imagePaths?: string[];
  filePaths?: string[];
}

interface SendTextMessageWithSyncRequest {
  sessionID: string;
  content: string;
  timeoutSeconds?: number;  // 默认 60
}

interface GetSessionHistoryRequest {
  sessionID: string;
  pageSize?: number;         // 默认 20
  lastMessageID?: string;
}

interface SubscribeEventRequest {
  sessionID: string;
  eventTypes?: EventType[];
}
```

### 响应类型

```typescript
interface AgentList {
  agents: Agent[];
  total: number;
}

interface SessionList {
  sessions: Session[];
  total: number;
}

interface MessageList {
  messages: Message[];
  total: number;
  pageSize: number;
  lastMessageID: string;
  hasMore: boolean;
}
```

### 公开方法

```typescript
// Agent 操作
async listAgents(ctx, req?, ...opts): Promise<AgentList | null>
async listSessions(ctx, req?, ...opts): Promise<SessionList | null>
async createSession(ctx, req, ...opts): Promise<Session | null>
async dismissSession(ctx, req, ...opts): Promise<boolean | null>

// 消息操作
async sendTextMessage(ctx, req, ...opts): Promise<Message | null>
async sendTextMessageWithSync(ctx, req, ...opts): Promise<SyncMessageResponse | null>
async sendImageMessage(ctx, req, ...opts): Promise<Message | null>
async sendFileMessage(ctx, req, ...opts): Promise<Message | null>
async sendMergerMessage(ctx, req, ...opts): Promise<Message | null>
async sendCompositeMessage(ctx, req, ...opts): Promise<Message | null>

// 历史和订阅
async getSessionHistoryMessageList(ctx, req, ...opts): Promise<MessageList | null>
subscribeEvent(ctx, req, callback, ...opts): EventHandle

// 桌面与 FOTA 升级
async approveFotaUpdate(ctx, req, ...opts): Promise<void>

// Agent 新链路（二期多 Agent），详见「多 Agent 新链路（二期）」章节
async createAgentConversation(ctx, req, ...opts): Promise<AgentConversation | null>
async sendAgentMessage(ctx, req, ...opts): Promise<Message | null>
async sendAgentReceipt(ctx, req, ...opts): Promise<void>
async syncAgentItems(ctx, sessionID, lastSeq, ...opts): Promise<AgentSyncResponse | null>
async getAgentStreamSnapshot(ctx, sessionID, ...opts): Promise<AgentStreamSnapshot[] | null>
```

---

### 会话解散（DismissSession）

解散一个已存在的会话（底层对应 IM 群组 + POP API `DismissAgentImGroup`）。调用后该 SessionID 对应的群组将被彻底解散，**不可恢复**。

**重要：sessionID 参数格式**
- 必须传入纯数字的 POP API GroupId（例如 `"3539096907"`）
- **不能带 `sg_` 前缀**；OpenIM 的 `conversationId` 会携带 `sg_` 前缀，调用前需手动去除
- `Session.groupId` 本身即为可直接使用的数字 ID

```typescript
import { Client } from './wuying-sdk.mjs';

async function dismissSessionExample() {
  const client = Client.create({ authCode: 'code' });
  try {
    const agentMgr = await client.buildAgentManager({});

    // 1. 先拿到会话
    const list = await agentMgr.listSessions({}, { count: 10 });
    if (!list?.sessions.length) return;
    const session = list.sessions[0];

    // 2. 解散会话（使用纯数字 groupId）
    const ok = await agentMgr.dismissSession({}, {
      sessionID: session.groupId, // 纯数字，可直接使用
    });
    console.log('解散结果:', ok);

    // 错误示例：如果从 conversationId 拿到需手动去前缀
    const conversationId = session.conversationId; // 如 "sg_3539096907"
    const numericId = conversationId.replace(/^sg_/, '');
    await agentMgr.dismissSession({}, { sessionID: numericId });
  } finally {
    await client.close();
  }
}
```

---

## FOTA 升级

FOTA（Firmware Over-The-Air）升级功能通过 `AgentManager` 提供，用于为底层实例为云桌面的 Agent 执行固件升级。

### 查询 FOTA 信息

通过 `listAgents` 方法并设置 `queryFotaUpdate: true`，SDK 内部会自动查询各 Agent 的 FOTA 升级状态，结果填充在 `agent.fotaUpdate` 字段中。

### AgentFotaUpdate 类型

```typescript
interface AgentFotaUpdate {
  // 可升级的目标 FOTA 版本（来自 POP NewDcdVersion）
  newFotaVersion: string;
  // 当前 FOTA 版本（来自 POP CurrentAppVersion）
  currentFotaVersion: string;
}
```

**判断逻辑**：当 `fotaUpdate.newFotaVersion` 不为空时，表示该 Agent 存在可用的 FOTA 升级。

### ApproveFotaUpdateRequest 类型

```typescript
interface ApproveFotaUpdateRequest {
  // 目标资源 ID（来自 agent.runtimeResourceInfo.resourceId）
  resourceId: string;
  // 目标升级版本（来自 agent.fotaUpdate.newFotaVersion）
  appVersion: string;
  uuid?: string;
  targetStatus?: string;
  // 地域 ID，默认 cn-shanghai，需与 Agent 底层桌面所在地域一致
  regionId?: string;
}
```

### 完整使用示例

```typescript
import { Client } from './wuying-sdk.mjs';

async function fotaUpgradeExample() {
  const client = Client.create({ authCode: 'code' });

  try {
    const agentMgr = await client.buildAgentManager({});

    // 1. 查询 Agent 列表并获取 FOTA 信息
    const result = await agentMgr.listAgents({}, { queryFotaUpdate: true });

    for (const agent of result?.agents ?? []) {
      if (agent.fotaUpdate?.newFotaVersion) {
        console.log(
          `Agent ${agent.name} 有可用升级: ${agent.fotaUpdate.currentFotaVersion} → ${agent.fotaUpdate.newFotaVersion}`
        );

        // 2. 执行升级
        await agentMgr.approveFotaUpdate({}, {
          resourceId: agent.runtimeResourceInfo.resourceId,
          appVersion: agent.fotaUpdate.newFotaVersion,
        });
        console.log(`Agent ${agent.name} FOTA 升级已提交`);
      }
    }
  } finally {
    await client.close();
  }
}
```

### regionId 参数说明

- **默认值**：`cn-shanghai`
- **作用**：SDK 会以 `regionId` 作为 SalesClient 端点的地域后缀动态拼接 endpoint，如 `ecd.{regionId}.aliyuncs.com`
- **跨地域**：升级不在 `cn-shanghai` 的 Agent 底层桌面时，**必须显式传入正确的 regionId**

---

## 多 Agent 新链路（二期）

二期多 Agent 起，SDK 新增一组「新链路」API：**发侧走 IM 服务端 HTTP `/agent/*` 端点，收侧走 OpenIM WS push 的 Agent 帧（`content_type=302`，帧类型在 `ex.agent_frame_type`）**。新方法都挂在 `AgentManager` 上，通过 `client.buildAgentManager({})` 获取，均支持 `WithAsync` 等调用选项。

**现状说明**：本章的 5 个方法（HTTP 链路）与 `sendAgentMessage` 的乐观事件当前已可用；push 实时帧事件（AgentStreaming / AgentTyping / AgentPermission）的分发依赖 native IM 客户端装配（见 `src/internal/native-im/README.md`），装配完成前实时帧暂不会以这些事件类型派发。UI 对接建议先接通「乐观事件 + 历史补拉 / 流式快照」路径。

### ID 语义约定（最容易踩坑，先读这段）

`createAgentConversation` 一次返回三个 ID，此后**对外只需要 `groupID`**：

| ID | 形态 | 示例 | 用途 |
|----|------|------|------|
| `groupID`（= 对外的 `sessionID`） | 纯数字 | `"3539096907"` | **所有对外入参、事件 `sessionID`、订阅过滤一律用它** |
| `conversationID` | `sg_<gid>` | `"sg_3539096907"` | IM 内部锚点，即 HTTP `/agent/*` 端点的 `conversation_id`，由 SDK 内部拼接转换 |
| `gatewayGroupID` | UUID | `"1f0c8f2e-..."` | Gateway 侧群组标识，仅建群时随返回值透出 |

规则：

- HTTP 端点需要的 `sg_<gid>` 由 SDK 内部转换（`toAgentConversationID`），**调用方不要自己拼前缀**；
- **事件里的 `sessionID` 必须是 groupID（纯数字）**：事件订阅的 `SessionFilter`（`src/internal/eventcenter/filters.ts`）按 `event.sessionID` 匹配订阅时传入的 groupID，乐观事件若误用 `sg_` 前缀会被直接过滤掉，UI 收不到；
- 与老方法（`sendTextMessage` / `dismissSession` 等）的 `sessionID` 是同一约定：**纯数字，不带 `sg_` 前缀**。

### 请求类型

```typescript
interface CreateAgentConversationRequest {
  name: string;
  // 至少一个 Agent，否则抛错
  agents: Array<{
    agentId: string;
    imUserId: string;
    name?: string;
    gatewayInstance: string;
  }>;
  model?: string;
  directory?: string;
  // standard / cron / voice_call，默认 standard
  conversationKind?: string;
  // 幂等键，不传自动生成
  clientRequestID?: string;
  parentConversationID?: string;
}

interface SendAgentMessageRequest {
  // groupID（纯数字），HTTP 内部拼 sg_
  sessionID: string;
  content: string;
  // 不传自动生成
  clientMsgID?: string;
  targetAgentID?: string;
}

interface SendAgentReceiptRequest {
  sessionID: string;
  // 白名单：approval.resolved / question.reply / question.reject / survey_answer
  kind: string;
  dataJSON: Record<string, unknown>;
  clientMsgID?: string;
}
```

### 响应类型

```typescript
interface AgentConversation {
  /** sg_<gid>（IM 内部锚点） */
  conversationID: string;
  /** Gateway UUID */
  gatewayGroupID: string;
  /** IM 群 ID（纯数字），对外统一用它 */
  groupID: string;
}

interface AgentSyncResponse {
  items: AgentTurnItem[];   // AgentTurnItem 见「基础类型」章节
  maxPosition: number;
  hasMore: boolean;
}

interface AgentStreamSnapshot {
  streamGroupID: string;
  itemID: string;
  chunkIndex: number;
  /** 累计内容快照（不是增量） */
  content: string;
}
```

### 新增方法

| 方法 | 签名 | 说明 |
|------|------|------|
| `createAgentConversation()` | `async createAgentConversation(ctx, req: CreateAgentConversationRequest, ...opts): Promise<AgentConversation \| null>` | 建 Agent 会话（HTTP `POST /agent/conversations`），返回三个 ID |
| `sendAgentMessage()` | `async sendAgentMessage(ctx, req: SendAgentMessageRequest, ...opts): Promise<Message \| null>` | 发送用户消息：乐观上屏 + HTTP 写 inbox（`POST /agent/send`） |
| `sendAgentReceipt()` | `async sendAgentReceipt(ctx, req: SendAgentReceiptRequest, ...opts): Promise<void>` | 回执直写（HTTP `POST /agent/reply`），kind 白名单校验 |
| `syncAgentItems()` | `async syncAgentItems(ctx, sessionID: string, lastSeq: number, ...opts): Promise<AgentSyncResponse \| null>` | 历史补拉（HTTP `GET /agent/sync`），拉取 `position > lastSeq` 的终态行 |
| `getAgentStreamSnapshot()` | `async getAgentStreamSnapshot(ctx, sessionID: string, ...opts): Promise<AgentStreamSnapshot[] \| null>` | 进行中的流式快照（HTTP `GET /agent/stream/current`），中途重开会话用 |

#### createAgentConversation — 建 Agent 会话

- `agents` 至少一项，否则抛错；`clientRequestID` 为幂等键，不传自动生成，重试传同一个键不会重复建群；
- `conversationKind` 缺省 `standard`；
- 返回三 ID（见上表），此后对外统一使用 `groupID`。

```typescript
const conv = await agentMgr.createAgentConversation({}, {
  name: '旅行规划',
  agents: [
    { agentId: 'agent-001', imUserId: 'agi-001', name: '小影', gatewayInstance: 'gw-001' },
  ],
});
const sessionID = conv?.groupID; // 纯数字
```

#### sendAgentMessage — 发送用户消息（乐观上屏）

流程：

1. 生成 `clientMsgID`（如未传入）；
2. **先发布乐观事件**：`type=EventType.AgentCompleted`、`source='custom'`、`sessionID=groupID`，乐观 `Message` 为 `id=clientMsgID`、`role=user`、`sender='user'`、`dataJSON='{"content":"...","status":"sending"}'`；
3. 调 HTTP `POST /agent/send` 写 inbox（`conversation_id` 由 SDK 内部拼 `sg_` 前缀）；
4. 返回乐观 `Message`，**不等待权威行**；后续 push 回同 `client_msg_id` 的权威事件（`source='openim'`）由 UI 按 `message.id`（= clientMsgID）匹配替换。

注意：

- 缺 `sessionID` / `content` 抛错；
- HTTP 写 inbox 失败时方法抛错（`WithAsync` 模式经回调透出），**此时乐观事件已发出**，当前版本没有后续状态事件，UI 需自行按异常把乐观行标记为失败。

#### sendAgentReceipt — 回执直写

- `kind` 必须在白名单内（包导出的常量 `RECEIPT_KIND_WHITELIST`）：`approval.resolved` / `question.reply` / `question.reject` / `survey_answer`；
- 白名单外本地直接抛 `SDKError`（`code=INVALID_PARAMETER`）——防止伪造 `assistant_message` 冒充 Agent 发言；IM 服务端同样校验；
- `dataJSON` 必填（结构化回执内容）；返回 `Promise<void>`；
- 本方法当前**不发乐观事件**（与 `sendAgentMessage` 不同）；native 发送链路装配后，回执将与用户消息一样走乐观上屏 + 状态确认。

```typescript
await agentMgr.sendAgentReceipt({}, {
  sessionID,                    // groupID（纯数字）
  kind: 'question.reply',
  dataJSON: { answer: '同意' },
});
```

#### syncAgentItems — 历史补拉

- 参数是**位置参数** `(ctx, sessionID, lastSeq)`，不是请求对象；`sessionID` 传纯数字 groupID；
- `lastSeq` = 本地已持有的最大 position，服务端返回 `position > lastSeq` 的终态行（升序）；首次进会话传 `0`；
- 返回 camelCase 的 `{ items, maxPosition, hasMore }`；
- **没有 limit/pageSize 参数**：页大小由服务端决定（默认 100、上限 500），`hasMore=true` 时用 `maxPosition` 作为新的 `lastSeq` 继续翻页；
- 终态消息（`AgentTurnItem`）是权威数据源：页面刷新、断线重连后应先补拉再渲染。

#### getAgentStreamSnapshot — 进行中的流式快照

- 参数是**位置参数** `(ctx, sessionID)`；
- 中途重开会话（页面刷新、切会话再回来）时使用：拉取「仍在进行中的流」的最新累计内容，按 `itemID` 覆盖渲染即可续上；
- 返回 `AgentStreamSnapshot[]`，`content` 是累计快照（不是增量）；空数组表示没有进行中的流。

### 新增事件类型

`EventType` 新增 4 个值（`thinking` 帧复用 `AgentStreaming` 事件，不单独设事件类型）：

```typescript
enum EventType {
  // ...现有值...
  // Agent 新链路帧事件
  AgentStreaming = 'agent_streaming',    // 流式帧（thinking 帧也走该事件）
  AgentCompleted = 'agent_completed',    // 终态帧（定稿）
  AgentTyping = 'agent_typing',          // 输入中 keepalive
  AgentPermission = 'agent_permission',  // 权限/提问卡片
}
```

`MessageType` 新增 5 个值：

```typescript
enum MessageType {
  // ...现有值...
  AgentStreaming = 'agent_streaming',
  AgentCompleted = 'agent_completed',
  AgentTyping = 'agent_typing',
  AgentPermission = 'agent_permission',
  AgentThinking = 'agent_thinking',
}
```

`Event` 新增字段：

```typescript
interface Event {
  // ...现有字段...
  turnItem?: AgentTurnItem;     // AgentCompleted 事件用（权威行）
  typing?: { turnID: string };  // AgentTyping 事件用
}
```

渲染契约：

- **流式帧的内容是累计快照，不是增量分片**——UI 按 `message.itemID` 覆盖渲染，不要做追加拼接；
- 终态帧到达 = 定稿：用 `message.dataJSON`（AG-UI ChatItem 全量 JSON）替换该 `itemID` 的流式快照；
- 乐观消息（`sendAgentMessage` 发出）与权威消息按 `client_msg_id`（= 乐观 `Message.id`）匹配合并。

### 发送状态机语义（UI 文案必须按这个设计）

状态值位于乐观消息的 `dataJSON.status` 字段（实现见 `src/internal/native-im/send/`）。`sending` 是发送在途的瞬时初态，对外语义是三个稳定态：

| 状态 | 含义 | UI 文案建议 |
|------|------|-------------|
| `sent` | HTTP 2xx，**消息已入库（inbox），等 Gateway 执行**。GW 离线排队是正常态，可能几分钟到几小时不确认 | 「已发送 / 排队·处理中」；**绝不能显示为发送失败** |
| `unconfirmed` | 请求在途未收到响应（客户端超时 / 刷新窗口），结果未知——消息可能已在 inbox 排队 | 「确认中」；允许手动重试（同 clientMsgID 幂等安全） |
| `failed` | 明确失败：4xx/5xx/网络错误自动重试一次后仍失败，或 30s 内从未收到 2xx | 「发送失败，点击重试」 |

关键语义：

- **`sent` 永不因超时转 `failed`**：30s 守护只约束「从未收到 2xx」的阶段；消息一旦确认入库，剩下的只是等 Gateway 执行，等多久都不是失败；
- **确认** = 权威行到达（push 帧或 sync 结果，同 `client_msg_id`，先到为准）→ 乐观行从发送队列移除，UI 用权威行（带 position）替换乐观行；
- **页面刷新恢复**：发送队列里的在途消息一律按 `unconfirmed` 恢复展示（**不标 failed**、不置超时定时器），继续等双通道确认；刷新前已持久化为 `failed` 的行保持 `failed` 供手动重试；
- 手动重试复用同 `clientMsgID`，服务端按 `conversation_id + client_msg_id` 幂等覆盖，不会产生两条。

> 当前 `AgentManager.sendAgentMessage` 是「乐观事件 + HTTP 直写」的轻量实现（`dataJSON.status` 初值 `sending`）；上表完整的三态流转 / 自动重试 / 刷新恢复 / 确认事件由 `src/internal/native-im/send/` 的 `SendManager` 实现，随 native IM 客户端装配（M8）生效。UI 可先按本节语义设计文案与交互。

### 新增 model 操作注册（client.ts）

`Client.create()` 时向 `ModelOperations` 注册表（`src/model/operations.ts`）新增注册 3 个操作，内部委托 AgentManager 的同名方法：

```typescript
agentCreateConversation(ctx, req: CreateAgentConversationRequest): Promise<AgentConversation | null>
agentSyncItems(ctx, sessionID: string, lastSeq: number): Promise<AgentSyncResponse | null>
agentGetStreamSnapshot(ctx, sessionID: string): Promise<AgentStreamSnapshot[] | null>
```

说明：暂无模型便捷方法（如 `agentListSessions` 这类）消费这三个操作，它们是注册表为 Agent/Session 模型便捷方法预留的对接点。

---

## SingleAgentManager 类

简化的单 Agent 管理器，自动关联单个 Agent 和会话，无需手动指定 sessionID。

**底层链路说明（二期多 Agent 起）**：对外方法签名不变，底层已切换到新链路——

- `buildSingleAgentManager` 创建新会话时走 `agentManager.createAgentConversation`（HTTP 建群），`groupID()` 为纯数字、`conversationID()` 为 `sg_<gid>`；
- `sendTextMessage` 委托 `agentManager.sendAgentMessage`（乐观上屏 + HTTP 写 inbox），返回的是乐观 `Message`（`type=MessageType.AgentCompleted`，正文在 `dataJSON` 内），不等 Agent 响应；
- `getSessionHistoryMessageList` 委托 `agentManager.syncAgentItems`（HTTP 历史补拉）：**入参 `lastMessageId` 语义变为 position 游标**（数字字符串，拉取 `position > lastSeq` 的行，首次传空或 `"0"`）；返回的 `lastMessageId` 是 `String(maxPosition)`、`total` 为本次返回的行数，`messages` 由 `AgentTurnItem` 转换而来（`type=MessageType.AgentCompleted`，正文在 `dataJSON` 内）；分页由服务端控制（默认 100/页），`pageSize` 入参仅回填保持结构兼容。

### 方法

| 方法 | 说明 |
|------|------|
| `sendTextMessage(ctx, req, ...opts)` | 发送文本消息（无需指定会话） |
| `sendImageMessage(ctx, req, ...opts)` | 发送图片消息 |
| `sendFileMessage(ctx, req, ...opts)` | 发送文件消息 |
| `sendMergerMessage(ctx, req, ...opts)` | 发送合并消息 |
| `sendCompositeMessage(ctx, req, ...opts)` | 发送复合消息 |
| `sendTextMessageWithSync(ctx, req, ...opts)` | 发送消息并等待响应 |
| `subscribeEvent(ctx, req, callback, ...opts)` | 订阅会话事件 |
| `getSessionHistoryMessageList(ctx, req, ...opts)` | 获取历史消息 |

---

## SkillManager 类

技能管理器，提供技能分类查询、已安装技能查询、技能启用/禁用等功能。

### 请求类型

```typescript
interface ListCategoriesRequest {}

interface ListInstalledSkillsRequest {
  desktopID: string;  // 必需
  categoryID?: string;
  skillName?: string;
}

interface SetSkillEnabledRequest {
  desktopID?: string;
  skillNames: string[];  // 必需
  enabled: boolean;
}
```

### 公开方法

```typescript
async listCategories(ctx, req?): Promise<SkillCategory[]>
async listInstalledSkills(ctx, req): Promise<InstalledSkill[]>
async setSkillEnabled(ctx, req): Promise<OperationTask[]>
```

| 方法 | 说明 |
|------|------|
| `listCategories` | 获取技能分类列表 |
| `listInstalledSkills` | 获取指定桌面已安装的技能列表 |
| `setSkillEnabled` | 启用/禁用技能，调用后自动等待操作完成并返回最终结果，无需手动查询任务状态 |
| `listAgentAuthedSkills` | 查询 Agent 授权的技能列表 |
| `entInstallSkills` | 企业级技能安装，内部自动轮询等待操作完成 |
| `entUninstallSkills` | 企业级技能卸载，内部自动轮询等待操作完成 |

### 新增请求类型

```typescript
interface ListAgentAuthedSkillsRequest {
  desktopID: string;  // 必需
}

interface EntInstallSkillsRequest {
  desktopID: string;           // 必需
  skillIds: string[];          // 必需，要安装的技能 ID 列表
}

interface EntUninstallSkillsRequest {
  desktopID: string;           // 必需
  skillInfos: UninstallSkillInfo[];  // 必需，要卸载的技能信息列表
}

interface UninstallSkillInfo {
  skillId: string;
  skillName: string;
}
```

### 新增响应类型

```typescript
interface AgentAuthedSkill {
  skillId: string;
  autoInstall: boolean;
  channel: string;
  skillName: string;
  slug: string;
  displayName: string;
  description: string;
  skillIcon: string;
  skillIconUrl: string;
  skillSummary: string;
  categoryId: string;
  categoryName: string;
  categoryIcon: string;
  supplierType: string;
  author: string;
  sourceMarket: string;
  sourceLink: string;
  gmtCreated: string;
  version: string;
  adminEnabled: boolean;
  supportOSList: string[];
  identityResourceId: string;
  installed: boolean;
  userEnabled: boolean;
  gmtInstalled: string;
  taskId: string;
  operationStatus: string;
  operationType: string;
  triggerWords: string[];
  tags: SkillTag[];
}

interface ListAgentAuthedSkillsResult {
  skills: AgentAuthedSkill[];
  totalCount: number;
}
```

### 新增公开方法

```typescript
async listAgentAuthedSkills(ctx, req): Promise<ListAgentAuthedSkillsResult>
async entInstallSkills(ctx, req): Promise<OperationTask[]>
async entUninstallSkills(ctx, req): Promise<OperationTask[]>
```

**使用示例：**

```typescript
const skillMgr = await client.buildSkillManager({});

// setSkillEnabled 自动等待操作完成，返回最终的操作任务结果
const tasks = await skillMgr.setSkillEnabled({}, {
  desktopID: 'ecd-xxx',
  skillNames: ['agent-browser', 'copywriting'],
  enabled: true,
});

// tasks 中每个元素都是已完成的任务（SUCCESS 或 FAILED）
for (const task of tasks) {
  console.log(`[${new Date().toLocaleString()}] 任务 ${task.taskId}: ${task.operationStatus}`);
}

// 查询 Agent 授权的技能列表
const authedResult = await skillMgr.listAgentAuthedSkills({}, {
  desktopID: 'ecd-xxx',
});
console.log(`授权技能总数: ${authedResult.totalCount}`);
for (const skill of authedResult.skills) {
  console.log(`- ${skill.displayName} (${skill.skillName}), 已安装: ${skill.installed}`);
}

// 企业级技能安装（自动等待完成）
const installTasks = await skillMgr.entInstallSkills({}, {
  desktopID: 'ecd-xxx',
  skillIds: ['skill-id-001', 'skill-id-002'],
});
for (const task of installTasks) {
  console.log(`安装任务 ${task.taskId}: ${task.operationStatus}`);
}

// 企业级技能卸载（自动等待完成）
const uninstallTasks = await skillMgr.entUninstallSkills({}, {
  desktopID: 'ecd-xxx',
  skillInfos: [
    { skillId: 'skill-id-001', skillName: 'my-skill' },
  ],
});
for (const task of uninstallTasks) {
  console.log(`卸载任务 ${task.taskId}: ${task.operationStatus}`);
}
```

---

## CreditManager 类

积分管理器，提供积分套餐查询和积分使用信息查询功能。

### 获取方式

```typescript
const creditMgr = await client.buildCreditManager({});
```

### 请求类型

```typescript
interface DescribeCreditPackageAgentsRequest {
  agentType?: string;     // Agent 类型过滤
  agentIds?: string[];    // 指定 Agent ID 列表
  fillAgent?: boolean;    // 是否填充 Agent 详细信息
}

interface DescribeCreditUsageInfoRequest {
  usageType?: string;     // 使用类型
  instanceIds?: string[]; // 实例 ID 列表
  agentType?: string;     // Agent 类型
  agentIds?: string[];    // Agent ID 列表
  fillAgent?: boolean;    // 是否填充 Agent 详细信息
}
```

### 响应类型

```typescript
interface CreditPackageAgent {
  agentId: string;
  usedCredit: string;
  totalCredit: string;
  expiredTime: string;
}

interface CreditUsageInfo {
  usageInfoList: CreditUsageInfoItem[];
}

interface CreditUsageInfoItem {
  usageInfoKey: string;
  usageInfo: CreditUsageData;
}

interface CreditUsageData {
  totalCredit: number;
  totalUsedCredit: number;
  periodEndTime: string;
}
```

### 公开方法

```typescript
async describeCreditPackageAgents(ctx, req?): Promise<CreditPackageAgent[]>
async describeCreditUsageInfo(ctx, req?): Promise<CreditUsageInfo>
```

| 方法 | 说明 |
|------|------|
| `describeCreditPackageAgents` | 查询积分套餐绑定的 Agent 列表，支持按 Agent 类型和 ID 过滤 |
| `describeCreditUsageInfo` | 查询积分使用信息，支持按使用类型、实例、Agent 等维度过滤 |

**使用示例：**

```typescript
const creditMgr = await client.buildCreditManager({});

// 查询积分套餐绑定的 Agent 列表
const agents = await creditMgr.describeCreditPackageAgents({});
for (const agent of agents) {
  console.log(`Agent ${agent.agentId}: 已用 ${agent.usedCredit}/${agent.totalCredit}, 过期时间 ${agent.expiredTime}`);
}

// 按条件过滤查询
const filteredAgents = await creditMgr.describeCreditPackageAgents({}, {
  agentType: 'OpenClaw',
  fillAgent: true,
});

// 查询积分使用信息
const usageInfo = await creditMgr.describeCreditUsageInfo({}, {
  usageType: 'AGENT',
  agentIds: ['agent-001'],
});
for (const item of usageInfo.usageInfoList) {
  console.log(`${item.usageInfoKey}: 总积分 ${item.usageInfo.totalCredit}, 已用 ${item.usageInfo.totalUsedCredit}`);
}
```

---

## AspManager 类

流化会话管理器（云桌面/云应用）。负责管理无影云桌面/云应用的流化会话生命周期。

### 请求类型

```typescript
interface StartAspStreamRequest {
  containerElementId?: string;   // inline 模式必需
  resourceId: string;            // 必需
  streamType?: AspStreamType;    // 默认 Desktop
  regionId?: string;             // 默认 'cn-shanghai'
  openType?: AspStreamOpenType;  // 默认 'inline'
  containerUrl?: string;
  width?: string;                // 默认 '100%'
  height?: string;               // 默认 '100%'
}
```

### 枚举类型

```typescript
enum AspStreamType {
  Desktop = 'desktop',         // 云电脑
  Application = 'application', // 云应用
}

enum AspStreamStatus {
  Creating = 'creating',           // 创建中
  Connecting = 'connecting',       // 连接中
  Connected = 'connected',         // 已连接
  Disconnected = 'disconnected',   // 已断开
  Error = 'error',                 // 错误
}
```

### 公开方法

| 方法 | 签名 | 说明 |
|------|------|------|
| `getAspStreamSession()` | `getAspStreamSession(): AspStreamSession \| null` | 获取当前流化会话信息 |
| `startAspStream()` | `async startAspStream(ctx, req): Promise<void>` | 启动 ASP 流化会话（仅浏览器环境） |
| `stopAspStream()` | `async stopAspStream(): Promise<void>` | 停止流化会话并释放资源 |
| `buildAspManager()` | `static async buildAspManager(context, container, ...opts): Promise<AspManager \| null>` | 工厂方法构建 AspManager |

**说明**：AspManager 为精简版接口，仅保留流化会话的核心生命周期管理（启动/停止/查询）。WebSDK 的高级功能（输入控制、画质设置、文件传输、截图诊断等）需通过 WebSDK 原生 API 直接调用。

---

## 模型便捷方法

### Agent 便捷方法

```typescript
// 在 Agent 对象上直接调用
async agentListSessions(agent: Agent, ctx: ExecutionContext): Promise<SessionList | null>
async agentCreateSession(agent: Agent, ctx: ExecutionContext): Promise<Session | null>
async agentListInstalledSkills(agent: Agent, ctx: ExecutionContext): Promise<InstalledSkill[]>
```

使用示例：

```typescript
const agent: Agent = /* ... */;
const ctx: ExecutionContext = {};
const sessions = await agentListSessions(agent, ctx);
```

### Session 便捷方法

```typescript
async sessionSendTextMessage(session: Session, ctx: ExecutionContext, content: string): Promise<Message | null>
async sessionSendTextMessageSync(session: Session, ctx: ExecutionContext, content: string, timeout?: number): Promise<SyncMessageResponse | null>
async sessionSendImageMessage(session: Session, ctx: ExecutionContext, imagePath: string): Promise<Message | null>
async sessionSendFileMessage(session: Session, ctx: ExecutionContext, filePath: string): Promise<Message | null>
async sessionGetHistoryMessageList(session: Session, ctx: ExecutionContext): Promise<MessageList | null>
function sessionSubscribeEvent(session: Session, ctx: ExecutionContext, callback: (event: Event) => void): SubscriptionHandle
```

使用示例：

```typescript
const session: Session = /* ... */;
await sessionSendTextMessage(session, {}, "你好");
```

### InstalledSkill 便捷方法

```typescript
async skillEnable(skill: InstalledSkill, ctx: ExecutionContext): Promise<void>
async skillDisable(skill: InstalledSkill, ctx: ExecutionContext): Promise<void>
```

使用示例：

```typescript
const skill: InstalledSkill = /* ... */;
await skillEnable(skill, {});
```

---

## 事件订阅

### 全局事件订阅选项

```typescript
withEventTypes(...types: EventType[])
withSessionIDs(...ids: string[])
withSenderPattern(pattern: string)
withContentKeywords(...keywords: string[])
withTimeRange(start: Date, end: Date)
withMetadataFilter(key: string, value: string)
withCustomFilter(fn: (event: Event) => boolean)
withAsyncDelivery(async: boolean)
withCallback(callback: (event: Event) => void)
withCallbackTimeout(ms: number)
```

---

## 调用选项

### WithAsync 函数

启用异步模式，操作完成后在微任务中调用回调函数。

```typescript
export type AsyncCallback = (result: unknown, err: Error | null) => void;

export function WithAsync(callback: AsyncCallback): CallOption
```

**特点：**

- 方法立即返回 null
- 回调在微任务队列中执行
- 用于不需要等待返回值的场景

**示例：**

```typescript
const result = await agentManager.sendTextMessage(
  {},
  { sessionID: 'xxx', content: 'hello' },
  WithAsync((msg, err) => {
    if (err) console.error(err);
    else console.log('Message sent:', msg?.id);
  })
);
console.log(result);  // null
```

### CallOptionsFrom 函数

从 CallOption 列表中提取异步回调函数（内部使用）。

```typescript
export function CallOptionsFrom(opts: CallOption[]): AsyncCallback | null
```

### executeWithCallback 函数

执行异步或同步调用（内部使用）。

```typescript
export async function executeWithCallback<T>(
  callback: AsyncCallback | null,
  fn: () => Promise<T>
): Promise<T | null>
```

---

## 基础类型

### ExecutionContext

```typescript
interface ExecutionContext {
  signal?: AbortSignal;
  traceId?: string;
  timeout?: number;
}
```

### 枚举类型

```typescript
enum MessageRole {
  User = 'user',
  Assistant = 'assistant',
  System = 'system',
}

enum MessageType {
  Text = 'text',
  Image = 'image',
  File = 'file',
  // Agent 新链路帧类型（二期多 Agent，content_type=302 + ex.agent_frame_type 区分）
  AgentStreaming = 'agent_streaming',    // 流式帧
  AgentCompleted = 'agent_completed',    // 终态帧
  AgentTyping = 'agent_typing',          // 输入中
  AgentPermission = 'agent_permission',  // 权限卡片
  AgentThinking = 'agent_thinking',      // 思考过程
}

enum EventType {
  Message = 'message',
  StreamMessage = 'stream_message',
  SessionStart = 'session_start',
  SessionFinish = 'session_finish',
  SessionFailed = 'session_failed',
  AgentStatus = 'agent_status',
  SyncProgress = 'sync_progress',
  Connecting = 'connecting',
  Connected = 'connected',
  ConnectFailed = 'connect_failed',
  Status = 'status',
  Error = 'error',
  Disconnect = 'disconnect',
  TokenExpired = 'token_expired',
  KickedOffline = 'kicked_offline',
  // Agent 新链路帧事件（二期多 Agent；thinking 帧复用 AgentStreaming 事件）
  AgentStreaming = 'agent_streaming',
  AgentCompleted = 'agent_completed',
  AgentTyping = 'agent_typing',
  AgentPermission = 'agent_permission',
}

enum AgentStatus {
  Ready = 'ready',
  Building = 'building',
  Error = 'error',
  Unknown = 'unknown',
}

enum AgentOnlineStatus {
  Online = 'online',
  Offline = 'offline',
}

enum SessionStatus {
  Active = 'active',
  Closed = 'closed',
  Expired = 'expired',
}
```

### Agent & Session

```typescript
interface Agent {
  id: string;
  name: string;
  type: string;
  status: AgentStatus;
  imId: string;
  avatarUrl: string;
  description: string;
  runtimeId: string;
  runtimeType: string;
  regionId: string;
  osType: string;
  /** Agent 平台类型：ENTERPRISE / ENTERPRISE_JVS（来源于 ListAgentInstances POP API） */
  agentPlatform?: string;
  /** Agent 运行时资源信息（桌面/资源），仅 listAgents 返回填充 */
  runtimeResourceInfo?: RuntimeResourceInfo;
  /** FOTA 升级信息，仅在 listAgents({ queryFotaUpdate: true }) 时填充 */
  fotaUpdate?: AgentFotaUpdate;
  onlineStatus?: AgentOnlineStatus;
}

/**
 * Agent 运行时资源信息（桌面/云资源）
 * 来源于 ListAgentInstances POP API 返回
 */
interface RuntimeResourceInfo {
  /** 资源 ID（桌面 ID，如 "ecd-xxxxxxxx"） */
  resourceId: string;
  /** 资源状态（如 Running / Stopped） */
  resourceStatus: string;
  /** 资源名称 */
  resourceName: string;
  /** 本地设备名 */
  localDeviceName: string;
  /** FOTA 固件版本号，可用于判断是否需要升级 */
  fotaVersion: string;
}

/**
 * Agent 平台枚举
 */
enum AgentPlatform {
  ENTERPRISE = 'ENTERPRISE',           // 企业版
  ENTERPRISE_JVS = 'ENTERPRISE_JVS',   // 企业 JVS（云桌面）版
}

/**
 * Agent FOTA 升级信息
 * 仅在 listAgents({ queryFotaUpdate: true }) 时填充
 */
interface AgentFotaUpdate {
  /** 可升级的目标 FOTA 版本（来自 POP NewDcdVersion） */
  newFotaVersion: string;
  /** 当前 FOTA 版本（来自 POP CurrentAppVersion） */
  currentFotaVersion: string;
}

interface Session {
  id: string;
  agentId: string;
  userId: string;
  groupId: string;
  conversationId: string;
  status: SessionStatus;
  createdAt?: Date;
}
```

### Message & Event

```typescript
interface Message {
  id: string;
  sessionId: string;
  role: MessageRole;
  type: MessageType;
  sender: string;
  timestamp: Date;
  textElem?: TextElem;
  streamTextElem?: StreamTextElem;
  imageElem?: ImageElem;
  fileElem?: FileElem;
  content?: string;
  isFinal?: boolean;
  roundID?: string;
  // Agent 新链路字段（二期多 Agent，均可选，不影响现有调用方）
  itemID?: string;       // Agent 消息锚点（端到端不变，用于覆盖式渲染）
  chunkIndex?: number;   // 流式分片序号
  kind?: string;         // assistant_message / reasoning / tool_call / user_message / ...
  dataJSON?: string;     // AG-UI ChatItem 全量 JSON（仅 completed 帧）
  turnID?: string;       // 所属 turn
}

/**
 * Agent turn item（syncAgentItems 历史补拉返回的行，对应 IM 侧 agent_turn_item 表）
 */
interface AgentTurnItem {
  position: number;      // IM 分配的 seq
  itemID?: string;
  clientMsgID?: string;
  kind: string;
  status: string;
  dataJSON: string;
  sender?: string;
  turnID?: string;
  createdAt: number;
}

interface SyncMessageResponse {
  roundID: string;
  messages: Message[];
}

interface Event {
  type: EventType;
  message: Message | null;
  source?: EventSource;
  timestamp?: Date;
  sessionID?: string;
  metadata?: Record<string, string>;
  // Agent 新链路事件负载
  turnItem?: AgentTurnItem;     // AgentCompleted 事件用
  typing?: { turnID: string };  // AgentTyping 事件用
}
```

### Skill 类型

```typescript
interface SkillCategory {
  categoryId: string;
  categoryName: string;
}

interface SkillItem {
  skillId: string;
  skillName: string;
  slug: string;
  skillIconUrl: string;
  displayName: string;
  categoryName: string;
  tags: SkillTag[];
  supportOSList: SkillTag[];
  defaultVersion: string;
  description: string;
  supplierType: string;
  sourceMarket: string;
  enable: string;
}

interface InstalledSkill {
  skillId: string;
  skillName: string;
  slug: string;
  version: string;
  displayName: string;
  description: string;
  skillSummary: string;
  skillIcon: string;
  skillIconUrl: string;
  categoryId: string;
  categoryName: string;
  userEnabled: boolean;
  adminEnabled: boolean;
  gmtInstalled: string;
  operationStatus: string;
  operationType: string;
  supplierType: string;
  author: string;
  sourceMarket: string;
  sourceLink: string;
  gmtCreated: string;
  tags: SkillTag[];
  supportOSList: SkillTag[];
  taskId: string;
}

interface OperationTask {
  taskId: string;
  skillId: string;
  operationType: string;
  operationStatus: string;
  errorMsg: string;
  gmtComplete: string;
  skillName: string;
}
```

---

## 错误处理

### ErrorCode 枚举

```typescript
enum ErrorCode {
  NetworkError = 'NETWORK_ERROR',
  Timeout = 'TIMEOUT',
  AuthError = 'AUTH_ERROR',
  PermissionError = 'PERMISSION_ERROR',
  BusinessError = 'BUSINESS_ERROR',
  RateLimitError = 'RATE_LIMIT_ERROR',
  ServerError = 'SERVER_ERROR',
  APIError = 'API_ERROR',
}
```

### 错误类

- `SDKError` — 基础错误类
- `NetworkError` — 网络错误
- `TimeoutError` — 超时错误
- `AuthError` — 认证错误
- `PermissionError` — 权限错误
- `BusinessError` — 业务错误
- `RateLimitError` — 速率限制错误
- `ServerError` — 服务器错误
- `APIError` — API 错误（包含状态码）

### 工具函数

```typescript
function isRetryable(error: unknown): boolean
```

---

## 完整使用示例

### 示例 1：基本的多 Agent 聊天

```typescript
// 浏览器环境
import { Client, EventType } from './wuying-sdk.mjs';

// Node.js 环境
// import { Client, EventType } from './sdk/nodejs/index.mjs';

async function chatExample() {
  const client = Client.create({
    authCode: 'user-auth-code',
  });

  try {
    // 构建 Manager
    const agentMgr = await client.buildAgentManager({});

    // 获取 Agent 列表
    const agentList = await agentMgr.listAgents({}, {
      pageNum: 1,
      pageSize: 20,
    });

    if (!agentList?.agents.length) {
      console.error('No agents available');
      return;
    }

    const agent = agentList.agents[0];
    console.log(`Using agent: ${agent.name}`);

    // 创建会话
    const session = await agentMgr.createSession({}, {
      agentID: agent.id,
    });

    if (!session) {
      console.error('Failed to create session');
      return;
    }

    console.log(`Session created: ${session.id}`);

    // 发送消息
    const msg = await agentMgr.sendTextMessage({}, {
      sessionID: session.id,
      content: 'What is AI?',
    });

    console.log(`Message sent: ${msg?.id}`);

    // 订阅事件
    const handle = agentMgr.subscribeEvent(
      {},
      {
        sessionID: session.id,
        eventTypes: [EventType.Message, EventType.StreamMessage],
      },
      (event) => {
        if (event.type === EventType.Message) {
          console.log('Message:', event.message?.content);
        } else if (event.type === EventType.StreamMessage) {
          console.log('Stream:', event.message?.content);
        }
      }
    );

    // 获取历史消息
    const history = await agentMgr.getSessionHistoryMessageList({}, {
      sessionID: session.id,
      pageSize: 10,
    });

    console.log(`History: ${history?.messages.length} messages`);

    // 清理
    handle.unsubscribe();
  } finally {
    await client.close();
  }
}

chatExample().catch(console.error);
```

### 示例 2：同步消息等待响应

```typescript
import { Client } from './wuying-sdk.mjs';

async function syncMessageExample() {
  const client = Client.create({ authCode: 'code' });

  try {
    const agentMgr = await client.buildAgentManager({});
    const agents = await agentMgr.listAgents({});
    const session = await agentMgr.createSession({}, {
      agentID: agents.agents[0].id,
    });

    // 发送消息并同步等待响应
    const response = await agentMgr.sendTextMessageWithSync({}, {
      sessionID: session.id,
      content: 'Calculate 2 + 2',
      timeoutSeconds: 30,
    });

    if (response) {
      console.log(`Round ID: ${response.roundID}`);
      response.messages.forEach((msg, i) => {
        console.log(`Message ${i}: ${msg.content}`);
      });
    }
  } finally {
    await client.close();
  }
}

syncMessageExample().catch(console.error);
```

### 示例 3：SingleAgentManager 快速开发

```typescript
import { Client } from './wuying-sdk.mjs';

async function singleAgentExample() {
  const client = Client.create({ authCode: 'code' });

  try {
    const sam = await client.buildSingleAgentManager({});

    const agent = sam.agent();
    console.log(`Agent: ${agent.name}`);
    console.log(`Group ID: ${sam.groupID()}`);
    console.log(`Conversation ID: ${sam.conversationID()}`);

    // 无需指定会话 ID，直接发送消息
    const msg = await sam.sendTextMessage({}, {
      content: 'Hello from single agent!',
    });

    console.log(`Sent: ${msg?.id}`);

    // 获取历史
    const history = await sam.getSessionHistoryMessageList({}, {
      pageSize: 5,
    });

    console.log(`Total messages: ${history?.total}`);
  } finally {
    await client.close();
  }
}

singleAgentExample().catch(console.error);
```

### 示例 4：技能管理

```typescript
import { Client } from './wuying-sdk.mjs';

async function skillExample() {
  const client = Client.create({ authCode: 'code' });

  try {
    const skillMgr = await client.buildSkillManager({});

    // 获取分类
    const categories = await skillMgr.listCategories({});
    console.log('Categories:', categories.map(c => c.categoryName));

    // 获取已安装技能
    const installed = await skillMgr.listInstalledSkills({}, {
      desktopID: 'desktop-123',
      categoryID: 'cat-001',
    });

    console.log('Installed:', installed.map(s => s.skillName));

    // 启用技能（内部自动轮询等待完成）
    if (installed.length > 0) {
      const tasks = await skillMgr.setSkillEnabled({}, {
        desktopID: 'desktop-123',
        skillNames: [installed[0].skillName],
        enabled: true,
      });

      // tasks 返回的是已完成的任务结果
      for (const task of tasks) {
        console.log(`任务 ${task.taskId}: ${task.operationStatus}`);
      }
    }
  } finally {
    await client.close();
  }
}

skillExample().catch(console.error);
```

### 示例 5：积分管理

```typescript
import { Client } from './wuying-sdk.mjs';

async function creditExample() {
  const client = Client.create({ authCode: 'code' });

  try {
    const creditMgr = await client.buildCreditManager({});

    // 查询积分套餐绑定的 Agent
    const agents = await creditMgr.describeCreditPackageAgents({});
    for (const agent of agents) {
      console.log(`Agent ${agent.agentId}: ${agent.usedCredit}/${agent.totalCredit}`);
    }

    // 查询积分使用信息
    const usage = await creditMgr.describeCreditUsageInfo({}, {
      usageType: 'AGENT',
    });
    for (const item of usage.usageInfoList) {
      const data = item.usageInfo;
      console.log(`${item.usageInfoKey}: ${data.totalUsedCredit}/${data.totalCredit}, 到期 ${data.periodEndTime}`);
    }
  } finally {
    await client.close();
  }
}

creditExample().catch(console.error);
```

### 示例 7：流化会话（ASP）

```typescript
import {
  Client,
  AspStreamType,
} from './wuying-sdk.mjs';

async function aspExample() {
  const client = Client.create({ authCode: 'code' });

  try {
    const aspMgr = await client.buildAspManager({});

    // 启动流化会话（inline 模式）
    await aspMgr.startAspStream({}, {
      resourceId: 'desktop-resource-id',
      streamType: AspStreamType.Desktop,
      containerElementId: 'stream-container',
      width: '100%',
      height: '100%',
      openType: 'inline',
    });

    // 查询当前会话状态
    const session = aspMgr.getAspStreamSession();
    console.log('Stream status:', session?.status);

    // 60 秒后停止
    setTimeout(async () => {
      await aspMgr.stopAspStream();
      console.log('Stream stopped');
    }, 60000);
  } finally {
    await client.close();
  }
}

aspExample().catch(console.error);
```

### 示例 8：全局事件订阅

```typescript
import {
  Client,
  EventType,
  withEventTypes,
  withSessionIDs,
  withCallbackTimeout,
  withCustomFilter,
} from './wuying-sdk.mjs';

async function globalEventsExample() {
  const client = Client.create({ authCode: 'code' });

  try {
    // 订阅所有消息事件
    const msgHandle = client.subscribeEvent(
      (event) => {
        console.log('Message:', event.message?.content);
      },
      withEventTypes(EventType.Message, EventType.StreamMessage),
      withCallbackTimeout(5000)
    );

    // 订阅特定会话的事件
    const sessionHandle = client.subscribeEvent(
      (event) => {
        console.log('Session event:', event.type);
      },
      withSessionIDs('session-1', 'session-2')
    );

    // 自定义过滤
    const customHandle = client.subscribeEvent(
      (event) => {
        console.log('Filtered event:', event);
      },
      withCustomFilter((event) => {
        // 只接收包含特定关键字的消息
        return event.message?.content?.includes('AI') ?? false;
      })
    );

    // 列出所有订阅
    const subs = client.listSubscriptions();
    console.log(`Active subscriptions: ${subs.length}`);

    // 清理
    msgHandle.unsubscribe();
    sessionHandle.unsubscribe();
    customHandle.unsubscribe();
  } finally {
    await client.close();
  }
}

globalEventsExample().catch(console.error);
```

### 示例 9：异步调用模式

```typescript
import { Client, WithAsync } from './wuying-sdk.mjs';

async function asyncCallExample() {
  const client = Client.create({ authCode: 'code' });

  try {
    const agentMgr = await client.buildAgentManager({});

    // 异步模式：立即返回 null，结果通过回调传递
    const result = await agentMgr.listAgents(
      {},
      {},
      WithAsync((agents, err) => {
        if (err) {
          console.error('Failed:', err);
        } else {
          console.log('Success:', (agents as any)?.agents?.length);
        }
      })
    );

    console.log('Result:', result);  // null

    // 给回调时间执行
    await new Promise(resolve => setTimeout(resolve, 100));
  } finally {
    await client.close();
  }
}

asyncCallExample().catch(console.error);
```

### 示例 10：错误处理

```typescript
import {
  Client,
  TimeoutError,
  NetworkError,
  AuthError,
  BusinessError,
  isRetryable,
} from './wuying-sdk.mjs';

async function errorHandlingExample() {
  const client = Client.create({ authCode: 'invalid-code' });

  try {
    const agentMgr = await client.buildAgentManager({});
    const agents = await agentMgr.listAgents({});
  } catch (err) {
    if (err instanceof AuthError) {
      console.error('Authentication failed');
    } else if (err instanceof TimeoutError) {
      console.error('Request timeout');
    } else if (err instanceof NetworkError) {
      console.error('Network error');
    } else if (err instanceof BusinessError) {
      console.error('Business error:', err.businessCode);
    } else {
      console.error('Unknown error:', err);
    }

    // 判断是否可重试
    if (isRetryable(err)) {
      console.log('This error is retryable');
    }
  } finally {
    await client.close();
  }
}

errorHandlingExample().catch(console.error);
```

### 示例 11：模型便捷方法

```typescript
import { Client } from './wuying-sdk.mjs';
import {
  agentListSessions,
  sessionSendTextMessage,
  skillEnable,
} from './wuying-sdk.mjs';

async function modelMethodsExample() {
  const client = Client.create({ authCode: 'code' });

  try {
    const agentMgr = await client.buildAgentManager({});
    const agents = await agentMgr.listAgents({});
    const agent = agents.agents[0];

    // 使用 Agent 便捷方法
    const sessions = await agentListSessions(agent, {});
    console.log('Sessions:', sessions?.sessions.length);

    if (sessions && sessions.sessions.length > 0) {
      const session = sessions.sessions[0];

      // 使用 Session 便捷方法
      const msg = await sessionSendTextMessage(
        session,
        {},
        'Using model method!'
      );
      console.log('Sent:', msg?.id);
    }

    // 使用 InstalledSkill 便捷方法
    const skillMgr = await client.buildSkillManager({});
    const installed = await skillMgr.listInstalledSkills({}, {
      desktopID: 'desktop-id',
    });

    if (installed.length > 0) {
      await skillEnable(installed[0], {});
      console.log('Skill enabled');
    }
  } finally {
    await client.close();
  }
}

modelMethodsExample().catch(console.error);
```

### 示例 12：多 Agent 新链路（建会话 → 流式渲染 → 定稿 → 刷新补拉）

```typescript
import {
  Client,
  EventType,
  withEventTypes,
  withSessionIDs,
} from './wuying-sdk.mjs';

async function agentPipelineExample() {
  const client = Client.create({ authCode: 'code' });

  try {
    const agentMgr = await client.buildAgentManager({});

    // 1. 建 Agent 会话（返回三个 ID，此后对外只用 groupID）
    const conv = await agentMgr.createAgentConversation({}, {
      name: '旅行规划',
      agents: [
        {
          agentId: 'agent-001',
          imUserId: 'agi-001',
          name: '小影',
          gatewayInstance: 'gw-001',
        },
      ],
      conversationKind: 'standard',
    });
    if (!conv) {
      console.error('Failed to create conversation');
      return;
    }

    // sessionID = groupID（纯数字），不要自己拼 sg_ 前缀
    const sessionID = conv.groupID;
    console.log(`Conversation created: groupID=${conv.groupID}, gateway=${conv.gatewayGroupID}`);

    // 2. 订阅新链路事件（sessionID 过滤必须用 groupID，用 sg_ 前缀会被 SessionFilter 过滤掉）
    //    注：push 实时帧事件在 native IM 客户端装配后分发（见「多 Agent 新链路」章节的现状说明）；
    //    sendAgentMessage 的乐观事件（source='custom'）当前即可收到。
    const streamingItems = new Map<string, string>(); // itemID → 最新累计内容

    const handle = client.subscribeEvent(
      (event) => {
        const msg = event.message;
        switch (event.type) {
          case EventType.AgentStreaming: {
            // 流式帧内容是「累计快照」（不是增量），按 itemID 覆盖渲染
            if (msg?.itemID) {
              streamingItems.set(msg.itemID, msg.content ?? '');
              console.log(`Streaming ${msg.itemID}: chunk=${msg.chunkIndex}`);
            }
            break;
          }
          case EventType.AgentCompleted: {
            // 终态帧：定稿——用 dataJSON 全量内容替换同 itemID 的流式快照
            if (msg?.itemID) {
              streamingItems.delete(msg.itemID);
            }
            const dataJSON = msg?.dataJSON ?? event.turnItem?.dataJSON;
            console.log(`Completed [${msg?.kind ?? event.turnItem?.kind}]:`, dataJSON);
            break;
          }
          case EventType.AgentTyping:
            console.log('Agent typing...', event.typing?.turnID);
            break;
          case EventType.AgentPermission:
            // 权限/提问卡片：用户操作结果经 sendAgentReceipt 回传（见第 4 步）
            console.log('Permission card:', msg?.dataJSON);
            break;
        }
      },
      withSessionIDs(sessionID),
      withEventTypes(
        EventType.AgentStreaming,
        EventType.AgentCompleted,
        EventType.AgentTyping,
        EventType.AgentPermission
      )
    );

    // 3. 发送用户消息（乐观上屏 + HTTP 写 inbox；返回乐观 Message，不等 Agent 响应）
    const optimistic = await agentMgr.sendAgentMessage({}, {
      sessionID,
      content: '帮我规划一个杭州三日游',
    });
    // 乐观行 id=clientMsgID，dataJSON='{"content":"...","status":"sending"}'；
    // 后续 push 回同 client_msg_id 的权威事件，UI 按 message.id 匹配替换
    console.log('Optimistic message:', optimistic?.id, optimistic?.dataJSON);

    // 4. 权限/提问卡片处理后回传回执（kind 必须在白名单内，否则抛 SDKError）
    await agentMgr.sendAgentReceipt({}, {
      sessionID,
      kind: 'question.reply',
      dataJSON: { answer: '同意' },
    });

    // 5. 中途重开会话（刷新/切会话再回来）：先恢复「进行中的流」
    const snapshots = await agentMgr.getAgentStreamSnapshot({}, sessionID);
    for (const s of snapshots ?? []) {
      // content 为累计快照，按 itemID 覆盖渲染即可续上
      streamingItems.set(s.itemID, s.content);
      console.log(`Restore in-flight stream: ${s.itemID} chunk=${s.chunkIndex}`);
    }

    // 6. 历史补拉：以本地已持有的最大 position 为游标，拉 position > lastSeq 的增量
    let lastSeq = 0; // 实际场景从本地持久化读取游标，首次进入传 0
    for (;;) {
      const sync = await agentMgr.syncAgentItems({}, sessionID, lastSeq);
      if (!sync) break;
      for (const item of sync.items) {
        console.log(`History #${item.position} [${item.kind}] ${item.dataJSON}`);
      }
      lastSeq = sync.maxPosition; // hasMore=true 时用新游标继续翻页
      if (!sync.hasMore) break;
    }

    // 清理
    handle.unsubscribe();
  } finally {
    await client.close();
  }
}

agentPipelineExample().catch(console.error);
```

---

## FAQ

### Q1: Client 是单例吗？

是的。`Client.create()` 采用全局单例模式，全局只会创建一个 Client 实例。后续调用返回同一实例。

### Q2: 如何释放 Client 资源？

使用 `close()` 彻底销毁（关闭 TaskPoller 等内部资源，不可重用），或 `logout()` 仅清理状态（可重用）。

### Q3: SingleAgentManager 和 AgentManager 有什么区别？

- AgentManager：多 Agent、多会话管理，每次操作需指定 agentID 或 sessionID
- SingleAgentManager：单 Agent 快速开发，自动关联单个 Agent 和会话

### Q4: 如何实现异步调用？

使用 `WithAsync()` 函数作为调用选项：

```typescript
manager.sendTextMessage(ctx, req, WithAsync((result, err) => {
  // 处理结果
}));
```

### Q5: 如何订阅特定会话的事件？

使用 `agentManager.subscribeEvent()` 指定 sessionID，或全局 `client.subscribeEvent()` 配合 `withSessionIDs()` 过滤。

### Q6: 哪些错误可以自动重试？

NetworkError、TimeoutError、RateLimitError、ServerError。使用 `isRetryable()` 判断。

### Q7: 如何获取 Agent 的在线状态？

`listAgents()` 会自动通过 OpenIM 订阅并返回 `onlineStatus` 字段（Online 或 Offline）。

### Q8: 同步消息的 roundID 是什么？

roundID 用于跟踪一轮对话。当 `sendTextMessageWithSync()` 返回时，会包含该轮次的所有消息。

### Q9: ASP 流化会话在哪个环境运行？

仅支持浏览器环境。WebSDK 由 SDK 内部自动加载，无需手动引入。

### Q10: `sg_` 前缀的 conversationID 和纯数字的 groupID 有什么区别？

纯数字的是 OpenIM groupID，是**对外唯一**的会话 ID 形态：所有新链路方法的 `sessionID` 入参、事件里的 `sessionID`、订阅过滤（`withSessionIDs` / `subscribeEvent`）一律用它。`sg_<gid>` 是 IM 内部锚点（HTTP `/agent/*` 端点的 `conversation_id`），由 SDK 内部拼接转换，调用方不要自己拼；误用 `sg_` 前缀的事件会被 `SessionFilter` 过滤掉，UI 收不到。详见「多 Agent 新链路（二期）」章节的 ID 语义约定。
