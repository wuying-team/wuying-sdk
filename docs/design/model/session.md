# session.md - 会话模型文档

## 1. 文件概述

**文件路径**: `wuying-sdk-go/model/session.go`

本文件定义了无影 SDK 中的会话（Session）和群组信息（GroupInfo）数据模型。会话是用户与 AI Agent 之间进行对话交互的上下文载体，底层与 OpenIM 的群组（Group）和会话（Conversation）概念映射。

**核心职责**:
- 定义会话的结构，包含会话 ID、Agent ID、用户 ID、IM 群组/会话 ID 以及时间信息
- 定义 IM 群组信息结构，用于从 OpenIM 获取群组详情
- 提供会话与底层 IM 系统之间的 ID 映射关系

---

## 2. 类型定义

### 2.1 Session（会话结构体）

```go
type Session struct {
    ID             string    `json:"id"`
    AgentID        string    `json:"agent_id"`
    UserID         string    `json:"user_id,omitempty"`
    GroupID        string    `json:"group_id"`
    ConversationID string    `json:"conversation_id"`
    CreatedAt      time.Time `json:"created_at"`
    LastActiveAt   time.Time `json:"last_active_at"`
    LatestMsg      string    `json:"latest_msg,omitempty"`
}
```

表示一个对话会话。会话 ID（`ID`）与底层 IM 的群组 ID（`GroupID`）在 AuthCode 鉴权模式下是同一个值。

### 2.2 GroupInfo（群组信息结构体）

```go
type GroupInfo struct {
    GroupID   string `json:"group_id"`
    GroupName string `json:"group_name"`
    Ex        string `json:"ex"`
}
```

表示从 OpenIM 获取的群组信息。`Ex` 是扩展字段，以 JSON 字符串形式存储额外的群组属性。

---

## 3. 字段说明

### 3.1 Session 字段详情

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `ID` | `string` | `id` | 是 | 会话唯一标识符。在 AuthCode 鉴权模式下，此值与 `GroupID` 相同 |
| `AgentID` | `string` | `agent_id` | 是 | 该会话所属的 AI Agent 标识符 |
| `UserID` | `string` | `user_id,omitempty` | 否 | 用户标识符。omitempty 表示空值不序列化 |
| `GroupID` | `string` | `group_id` | 是 | IM 群组 ID，对应 OpenIM 中的 GroupID |
| `ConversationID` | `string` | `conversation_id` | 是 | IM 会话 ID，格式示例：`"sg_320038364"` |
| `CreatedAt` | `time.Time` | `created_at` | 是 | 会话创建时间 |
| `LastActiveAt` | `time.Time` | `last_active_at` | 是 | 会话最后活跃时间（最后一条消息的时间） |
| `LatestMsg` / `latestMsg` | `string` | `latest_msg,omitempty` | 否 | 最后一条消息的文本摘要，用于会话列表显示。新建会话未发送消息时为空 |

### 3.2 GroupInfo 字段详情

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `GroupID` | `string` | `group_id` | 是 | 群组唯一标识符 |
| `GroupName` | `string` | `group_name` | 是 | 群组名称 |
| `Ex` | `string` | `ex` | 否 | 扩展字段，JSON 格式字符串，可包含自定义群组属性 |

---

## 4. 便捷方法（通过函数注册表实现）

Session 模型新增了便捷操作方法，无需直接调用 Manager，通过模型实例即可完成常用操作。这些方法底层通过函数注册表（`model/operations.go` 中的 `SessionSendTextMessage` 等函数变量）委托给 AgentManager，由 Client 初始化时注册具体实现。

### Go 版本

| 方法 | 签名 | 说明 |
|------|------|------|
| `SendTextMessage` | `(s *Session) SendTextMessage(ctx context.Context, content string) (*Message, error)` | 发送文本消息 |
| `SendTextMessageWithSync` | `(s *Session) SendTextMessageWithSync(ctx context.Context, content string, timeoutSeconds int) (*SyncMessageResponse, error)` | 发送文本消息并同步等待 Agent 响应 |
| `SendImageMessage` | `(s *Session) SendImageMessage(ctx context.Context, imagePath string) (*Message, error)` | 发送图片消息 |
| `SendFileMessage` | `(s *Session) SendFileMessage(ctx context.Context, filePath string) (*Message, error)` | 发送文件消息 |
| `GetHistoryMessages` | `(s *Session) GetHistoryMessages(ctx context.Context) (*MessageList, error)` | 获取历史消息列表 |
| `SubscribeEvent` | `(s *Session) SubscribeEvent(ctx context.Context, callback func(event *Event)) (*SubscriptionHandle, error)` | 订阅会话事件 |

**使用示例**：
```go
// 发送文本消息
msg, err := session.SendTextMessage(ctx, "你好！")

// 同步发送并等待响应
response, err := session.SendTextMessageWithSync(ctx, "你好！", 60)

// 发送图片消息
msg, err := session.SendImageMessage(ctx, "/path/to/image.png")

// 发送文件消息
msg, err := session.SendFileMessage(ctx, "/path/to/file.pdf")

// 获取历史消息
history, err := session.GetHistoryMessages(ctx)

// 订阅事件
handle, err := session.SubscribeEvent(ctx, func(event *model.Event) {
    fmt.Println("收到事件:", event.Type)
})
```

**注意**：调用前必须先初始化 Client（即调用 `NewClient()`），否则返回 `ErrClientNotInitialized` 错误。

### Node.js 版本

| 方法 | 签名 | 说明 |
|------|------|------|
| `sessionSendTextMessage` | `(session: Session, ctx: ExecutionContext, content: string) => Promise<Message \| null>` | 发送文本消息 |
| `sessionSendTextMessageSync` | `(session: Session, ctx: ExecutionContext, content: string, timeout?: number) => Promise<SyncMessageResponse \| null>` | 发送文本消息并同步等待响应 |
| `sessionSendImageMessage` | `(session: Session, ctx: ExecutionContext, imagePath: string) => Promise<Message \| null>` | 发送图片消息 |
| `sessionSendFileMessage` | `(session: Session, ctx: ExecutionContext, filePath: string) => Promise<Message \| null>` | 发送文件消息 |
| `sessionGetHistory` | `(session: Session, ctx: ExecutionContext) => Promise<MessageList \| null>` | 获取历史消息列表 |
| `sessionSubscribeEvent` | `(session: Session, ctx: ExecutionContext, callback: (event: Event) => void) => SubscriptionHandle` | 订阅会话事件 |

**使用示例**：
```typescript
import { sessionSendTextMessage, sessionSubscribeEvent } from 'wuying-sdk';

const msg = await sessionSendTextMessage(session, ctx, "你好！");
const response = await sessionSendTextMessageSync(session, ctx, "你好！", 60);
const handle = sessionSubscribeEvent(session, ctx, (event) => {
    console.log("收到事件:", event.type);
});
```

**注意**：调用前必须先调用 `Client.create()`，否则抛出 `"wuying: client not initialized"` 错误。

---

## 5. 使用场景

### 场景一：创建新会话

用户首次与某个 Agent 对话时，SDK 会创建一个新会话，同时建立对应的 IM 群组。

```
[用户请求] ──► [SDK Client] ──► [创建 IM Group] ──► [生成 Session] ──► [返回给用户]
```

### 场景二：会话与消息关联

每条消息都通过 `SessionID` 与特定会话关联。

```
[消息] ──► SessionID ──► [查询 Session] ──► 获取 AgentID、GroupID 等上下文
```

### 场景三：查询群组信息

从 OpenIM 获取群组详情，用于展示或校验。

```
[SDK] ──► [OpenIM API: GetGroupInfo] ──► [GroupInfo] ──► [业务处理]
```

### 场景四：会话活跃时间追踪

通过 `LastActiveAt` 追踪会话的最后活跃时间，用于会话管理（如超时清理、排序等）。

```
[收到新消息] ──► [更新 Session.LastActiveAt = now()] ──► [持久化存储]
```

---

## 6. 数据流转图

### 6.1 会话创建流程

```
[用户] ──► [SDK Client.CreateSession(agentID)]
                │
                ▼
        [调用 CloudAPI 创建 AuthCode/Session]
                │
                ▼
        [调用 OpenIM 创建 Group]
                │
                ▼
        [组装 Session 对象]
        ┌─────────────────────────────────┐
        │ ID = GroupID                    │
        │ AgentID = 传入的 agentID         │
        │ GroupID = OpenIM 返回的 groupID  │
        │ ConversationID = OpenIM 返回     │
        │ CreatedAt = now()               │
        │ LastActiveAt = now()            │
        └─────────────────────────────────┘
                │
                ▼
        [返回 Session 给用户]
```

### 6.2 ID 映射关系

```
AuthCode 鉴权模式下:

    Session.ID  ──────────────────┐
                                  ├──► 同一个值
    Session.GroupID ──────────────┘

    Session.ConversationID ──► OpenIM 会话 ID (如 "sg_320038364")

    Session.AgentID ──► 关联的 AI Agent
```

### 6.3 会话与消息的关系

```
Session                          Message
┌──────────────┐                 ┌──────────────┐
│ ID           │◄─────────────── │ SessionID    │
│ AgentID      │                 │ Role         │
│ UserID       │                 │ Content      │
│ GroupID      │                 │ Type         │
│ ConversationID│                │ IsFinal      │
│ CreatedAt    │                 │ Timestamp    │
│ LastActiveAt │                 └──────────────┘
└──────────────┘
      │
      │ 1:N
      ▼
[多条 Message 属于一个 Session]
```

---

## 7. 伪代码示例

### 7.1 创建会话

```
FUNCTION CreateSession(agentID, userID, groupInfo):
    session = new Session
    session.ID = groupInfo.GroupID        // AuthCode 模式下 ID = GroupID
    session.AgentID = agentID
    session.UserID = userID
    session.GroupID = groupInfo.GroupID
    session.ConversationID = generateConversationID(groupInfo)
    session.CreatedAt = now()
    session.LastActiveAt = now()
    RETURN session
```

### 7.2 更新会话活跃时间

```
FUNCTION UpdateSessionLastActive(session):
    session.LastActiveAt = now()
    SAVE session TO storage
```

### 7.3 从群组信息构建会话

```
FUNCTION BuildSessionFromGroup(agentID, userID, groupInfo):
    session = new Session
    session.ID = groupInfo.GroupID
    session.AgentID = agentID
    session.UserID = userID
    session.GroupID = groupInfo.GroupID
    session.ConversationID = "sg_" + groupInfo.GroupID
    session.CreatedAt = now()
    session.LastActiveAt = now()
    RETURN session
```

### 7.4 解析群组扩展字段

```
FUNCTION ParseGroupInfoEx(groupInfo):
    IF groupInfo.Ex IS EMPTY:
        RETURN empty map

    exData = JSON_PARSE(groupInfo.Ex)
    RETURN exData  // 返回 map[string]interface{}
```

---

## 8. 注意事项和边界条件

### 8.1 ID 映射关系

1. **`Session.ID` 与 `Session.GroupID` 的关系**: 在 AuthCode 鉴权模式下，`Session.ID` 的值与 `Session.GroupID` 相同。这是因为 AuthCode 直接使用 IM 群组作为会话载体。如果使用其他鉴权模式，此映射关系可能不同。
2. **`ConversationID` 格式**: 通常以 `"sg_"` 为前缀（如 `"sg_320038364"`），具体格式由 OpenIM 决定。

### 8.2 可选字段

1. **`UserID` 的 omitempty**: `UserID` 字段带有 `omitempty` 标签，在 JSON 序列化时，如果为空字符串则不会出现在输出中。这在某些场景下（如匿名会话）是有意为之的。
2. **`GroupInfo.Ex` 字段**: 扩展字段以 JSON 字符串形式存储，使用前需要二次 JSON 解析。如果 `Ex` 不是合法的 JSON 字符串，解析会失败。

### 8.3 时间字段

1. **`CreatedAt` 与 `LastActiveAt`**: 创建时两者相等。每次会话收到新消息时，`LastActiveAt` 需要更新为当前时间。
2. **时区**: `time.Time` 类型包含时区信息，JSON 序列化时使用 RFC3339 格式。

### 8.4 会话生命周期

1. **会话创建时机**: 通常在用户首次向 Agent 发送消息时创建，或显式调用创建接口。
2. **会话清理**: 长时间不活跃的会话可能需要清理，判断依据是 `LastActiveAt` 与当前时间的差值。
3. **并发安全**: 如果多个请求同时更新同一个 Session 的 `LastActiveAt`，需要确保底层存储的并发安全性。

### 8.5 与 Message 模型的关联

1. **外键关系**: `Message.SessionID` 指向 `Session.ID`，形成 1:N 关系（一个会话包含多条消息）。
2. **数据一致性**: 消息的 `SessionID` 必须在会话创建之后才能使用，否则消息将无法正确归属。
