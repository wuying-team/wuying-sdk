# 无影 SDK (JS/Node.js) 完整 API 参考 (第一部分)

**SDK 版本**: wuying-sdk-nodejs | **生成时间**: 2026年4月19日

---

## 快速导航

- [SDK 初始化](#sdk-初始化) 
- [Client 类](#client-类)
- [AgentManager 类](#agentmanager-类)
- [SkillManager 类](#skillmanager-类)
- [AspManager 类](#aspmanager-类)
- [基础类型](#基础类型)

---

## SDK 初始化

### 全局单例模式

SDK 采用全局单例模式初始化，全局只会创建一个 Client 实例。

```typescript
import { Client } from 'wuying-sdk-nodejs';

// 创建 Client（全局单例）
const client = Client.create({
  authCode: 'your-auth-code'
});

// 构建各类 Manager
const agentManager = await client.buildAgentManager({});
const skillManager = await client.buildSkillManager({});

// 清理资源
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
  appStreamEndpoint?: string;
  imWasmCdnUrl?: string;
  imSdkCdnVersion?: string;
  imLoadingMode?: 'cdn' | 'local';
  webSdkVersion?: string;
  webSdkCdnUrl?: string;
  webSdkLoadingMode?: 'cdn' | 'local';
}
```

### 主要方法

| 方法 | 签名 | 说明 |
|------|------|------|
| `create()` | `static create(options: ClientOptions, userConfig?: UserConfig): Client` | 获取或创建全局单例 |
| `buildAgentManager()` | `async buildAgentManager(ctx: ExecutionContext): Promise<AgentManager>` | 构建多 Agent 管理器 |
| `buildSingleAgentManager()` | `async buildSingleAgentManager(ctx: ExecutionContext): Promise<SingleAgentManager>` | 构建单 Agent 管理器 |
| `buildSkillManager()` | `async buildSkillManager(ctx: ExecutionContext): Promise<SkillManager>` | 构建技能管理器 |
| `buildAspManager()` | `async buildAspManager(ctx: ExecutionContext): Promise<AspManager>` | 构建流化管理器 |
| `subscribeEvent()` | `subscribeEvent(callback, ...opts): SubscriptionHandle` | 订阅全局事件 |
| `listSubscriptions()` | `listSubscriptions(): SubscriptionInfo[]` | 列出活跃订阅 |
| `logout()` | `async logout(): Promise<void>` | 清理状态（保留实例） |
| `switchUser()` | `async switchUser(options: ClientOptions): Promise<void>` | 热切换用户 |
| `close()` | `async close(): Promise<void>` | 彻底销毁 |

---

## AgentManager 类

多 Agent、多会话统一管理器。

### 请求类型

```typescript
interface GetAgentListRequest {
  pageNum?: number;      // 默认 1
  pageSize?: number;     // 默认 20
  keyword?: string;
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
```

---

## SingleAgentManager 类

简化的单 Agent 管理器。

### 方法

| 方法 | 说明 |
|------|------|
| `agent()` | 返回关联的 Agent |
| `groupID()` | 返回群组 ID |
| `conversationID()` | 返回会话 ID |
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

技能管理器。

### 请求类型

```typescript
interface ListCategoriesRequest {}

interface ListSkillsRequest {
  skillIDs?: string[];
  supplierType?: string;
  skillChannel?: string;
  categoryId?: string;
  filter?: string;
  pageSize?: number;        // 默认 20
  pageNumber?: number;      // 默认 1
}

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
async listSkills(ctx, req?): Promise<SkillItem[]>
async listInstalledSkills(ctx, req): Promise<InstalledSkill[]>
async setSkillEnabled(ctx, req): Promise<OperationTask[]>
```

---

## AspManager 类

流化会话管理器（云桌面/云应用）。

### 请求类型

```typescript
interface StartAspStreamRequest {
  containerElementId?: string;   // inline 模式必需
  resourceId: string;            // 必需
  streamType?: AspStreamType;    // 默认 Desktop
  regionId?: string;             // 默认 'cn-hangzhou'
  openType?: AspStreamOpenType;  // 默认 'inline'
  containerUrl?: string;
  width?: string;                // 默认 '100%'
  height?: string;               // 默认 '100%'
}
```

### 公开方法

```typescript
getSession(): AspStreamSession | null
async startAspStream(ctx, req): Promise<void>
async stopAspStream(): Promise<void>
onEvent(callback): () => void

// 功能控制（详见完整文档）
enableInput(enabled): void
setMicrophoneEnabled(enabled): void
setResolution(width, height, degree?): void
setGraphicConfig(mode): void
addHandle(name, callback): void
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
  onlineStatus?: AgentOnlineStatus;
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
  // ... 其他错误码
}
```

### 错误类

- `SDKError` - 基础错误类
- `NetworkError` - 网络错误
- `TimeoutError` - 超时错误
- `AuthError` - 认证错误
- `PermissionError` - 权限错误
- `BusinessError` - 业务错误
- `RateLimitError` - 速率限制错误
- `ServerError` - 服务器错误
- `APIError` - API 错误（包含状态码）

```typescript
function isRetryable(error: unknown): boolean
```

---

## 快速示例

### 基本聊天

```typescript
const client = Client.create({ authCode: 'code' });
const mgr = await client.buildAgentManager({});
const agents = await mgr.listAgents({});
const session = await mgr.createSession({}, { agentID: agents.agents[0].id });
const msg = await mgr.sendTextMessage({}, { 
  sessionID: session.id, 
  content: 'Hi!' 
});
await client.close();
```

### 技能管理

```typescript
const client = Client.create({ authCode: 'code' });
const mgr = await client.buildSkillManager({});
const categories = await mgr.listCategories({});
const skills = await mgr.listSkills({});
await client.close();
```

### 事件订阅

```typescript
const client = Client.create({ authCode: 'code' });
const handle = client.subscribeEvent(
  (event) => console.log(event.type),
  withEventTypes(EventType.Message),
  withCallbackTimeout(5000)
);
// ... 使用
handle.unsubscribe();
await client.close();
```

---

更详细的内容见 **API 参考第二部分**。

