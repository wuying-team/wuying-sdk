# message.md - 消息模型文档

## 1. 文件概述

**文件路径**: `wuying-sdk-go/model/message.go`

本文件定义了无影 SDK 中消息和事件相关的核心数据模型。它涵盖了消息类型、消息角色、消息实体、事件类型、事件实体以及事件订阅机制。这些模型是 SDK 实现即时通讯（IM）消息收发、流式输出和异步事件处理的基础。

**核心职责**:
- 定义消息的完整数据结构（内容、角色、类型、时间戳等）
- 区分流式消息（增量推送）与非流式消息（完整推送）
- 定义异步事件模型，支持消息事件的订阅与取消订阅

---

## 2. 类型定义

### 2.1 MessageType（消息类型枚举）

```go
type MessageType string
```

表示消息的类型。当前仅支持文本消息。

| 常量名 | 值 | 说明 |
|--------|-----|------|
| `MessageTypeText` | `"text"` | 文本消息 |

### 2.2 MessageRole（消息角色枚举）

```go
type MessageRole string
```

表示消息发送者的角色。

| 常量名 | 值 | 说明 |
|--------|-----|------|
| `MessageRoleUser` | `"user"` | 用户发送的消息 |
| `MessageRoleAssistant` | `"assistant"` | AI 助手回复的消息 |
| `MessageRoleSystem` | `"system"` | 系统消息（如提示、通知等） |

### 2.3 TextElem（普通消息文本元素）

```go
type TextElem struct {
    Content string `json:"content"`
}
```

包含普通（非流式）文本消息的内容。

### 2.4 StreamTextElem（流式消息文本元素）

```go
type StreamTextElem struct {
    Content    string `json:"content"`
    IsRunFinal bool   `json:"is_run_final"` // true 表示这是最后一个 chunk
}
```

包含流式消息的元数据，从 OpenIM 消息的 `ex` 字段解析而来。

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `Content` | `string` | 消息内容文本（增量或完整内容） |
| `IsRunFinal` | `bool` | 是否为最终 chunk |

### 2.5 EventType（事件类型枚举）

```go
type EventType string
```

表示异步事件的类型。

| 常量名 | 值 | 说明 |
|--------|-----|------|
| `EventTypeMessage` | `"message"` | 非流式消息或最终完整消息事件 |
| `EventTypeStreamMessage` | `"stream_message"` | 流式消息的增量 chunk 事件 |
| `EventTypeSessionStart` | `"session_start"` | 会话同步开始事件 |
| `EventTypeSessionFinish` | `"session_finish"` | 会话同步完成事件 |
| `EventTypeSessionFailed` | `"session_failed"` | 会话同步失败事件 |
| `EventTypeAgentStatus` | `"agent_status"` | Agent 在线状态变更事件 |

### 2.6 SessionEvent（会话同步事件）

```go
type SessionEvent struct {
    Timestamp time.Time `json:"timestamp"`
}
```

会话同步事件的载荷数据。

### 2.7 AgentStatusEvent（Agent 状态事件）

```go
type AgentStatusEvent struct {
    AgentID string `json:"agent_id"`
    Online  bool   `json:"online"`
}
```

Agent 在线状态变更事件的载荷数据。

### 2.8 Message（消息结构体）

```go
type Message struct {
    ID             string          `json:"id"`
    SessionID      string          `json:"session_id"`
    Role           MessageRole     `json:"role"`
    Type           MessageType     `json:"type"`
    Sender         string          `json:"sender,omitempty"`
    Timestamp      time.Time       `json:"timestamp"`
    TextElem       *TextElem       `json:"textElem,omitempty"`
    StreamTextElem *StreamTextElem `json:"streamTextElem,omitempty"`
}
```

表示会话中的单条消息。

**流式与非流式的区别**:
- **非流式消息**: `TextElem` 包含完整文本，`ID` 使用 `clientMsgID`
- **流式消息**: `StreamTextElem` 包含增量文本片段，`ID` 使用 `stream_group_id`

### 2.9 Event（事件结构体）

```go
type Event struct {
    Type         EventType         `json:"type"`
    Message      *Message          `json:"message"`
    SessionEvent *SessionEvent     `json:"session_event"`
    AgentStatus  *AgentStatusEvent `json:"agent_status"`
}
```

表示一个异步事件。根据 `Type` 字段，只有对应的载荷字段会有值，其他为 `nil`。

### 2.10 EventCallback（事件回调函数类型）

```go
type EventCallback func(event *Event)
```

事件处理函数的签名，接收一个 `*Event` 参数，无返回值。

### 2.11 EventHandle（事件句柄结构体）

```go
type EventHandle struct {
    unsubscribe func()
}
```

提供对事件订阅的生命周期控制，主要用于取消订阅。

---

## 3. 字段说明

### 3.1 Message 字段详情

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `ID` | `string` | `id` | 是 | 消息唯一标识符 |
| `SessionID` | `string` | `session_id` | 是 | 所属会话 ID |
| `Role` | `MessageRole` | `role` | 是 | 发送者角色（user/assistant/system） |
| `Content` | `string` | `content` | 是 | 消息内容文本 |
| `Type` | `MessageType` | `type` | 是 | 消息类型（当前仅 text） |
| `Sender` | `string` | `sender,omitempty` | 否 | 发送者标识，omitempty 表示空值不序列化 |
| `Metadata` | `map[string]string` | `metadata,omitempty` | 否 | 扩展元数据，键值对形式 |
| `IsFinal` | `bool` | `is_final` | 是 | 是否为最终消息（非流式或流式最后 chunk） |
| `Timestamp` | `time.Time` | `timestamp` | 是 | 消息创建时间戳 |

### 3.2 Event 字段详情

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `Type` | `EventType` | `type` | 是 | 事件类型（message / stream_message） |
| `Message` | `*Message` | `message` | 否 | 关联的消息对象，可能为 nil |

---

## 4. 方法签名与说明

### 4.1 NewEventHandle

```go
func NewEventHandle(unsub func()) *EventHandle
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `unsub func()` - 取消订阅的回调函数 |
| **返回值** | `*EventHandle` - 新创建的事件句柄指针 |
| **功能描述** | 创建一个新的事件句柄，封装取消订阅的逻辑。该句柄由 SDK 内部在用户注册事件监听时创建并返回给用户。 |

### 4.2 EventHandle.Unsubscribe

```go
func (h *EventHandle) Unsubscribe()
```

| 项目 | 说明 |
|------|------|
| **输入参数** | 无（接收者为 `*EventHandle`） |
| **返回值** | 无 |
| **功能描述** | 取消事件订阅。内部调用创建时传入的 `unsubscribe` 函数。如果 `unsubscribe` 为 `nil` 则不执行任何操作（幂等安全）。 |

---

## 5. 使用场景

### 场景一：发送非流式消息

用户发送一条完整消息，AI 助手一次性返回完整回复。

```
用户 -> SDK -> 服务器 -> AI 处理 -> 完整回复 -> SDK -> 用户
                                    (IsFinal=true)
```

### 场景二：流式消息输出

AI 助手以增量方式逐步输出回复内容。

```
用户 -> SDK -> 服务器 -> AI 流式输出
                         ├─ chunk1 (IsFinal=false) -> Event(stream_message)
                         ├─ chunk2 (IsFinal=false) -> Event(stream_message)
                         └─ chunk3 (IsFinal=true)  -> Event(stream_message / message)
```

### 场景三：事件订阅与取消

```go
handle := client.OnEvent(func(event *Event) {
    if event.Type == model.EventTypeStreamMessage {
        fmt.Print(event.Message.Content) // 增量输出
    }
})

// 不再需要时取消订阅
handle.Unsubscribe()
```

---

## 6. 数据流转图

### 6.1 消息接收流程

```
[服务器/IM] ──────► [SDK 接收层] ──────► [JSON 反序列化] ──────► [Event 对象]
                                              │
                                              ▼
                                    判断 EventType
                                    ┌──────────────┐
                                    │ "message"    │ ──► 完整消息事件
                                    │ "stream_msg" │ ──► 增量消息事件
                                    └──────────────┘
                                              │
                                              ▼
                                    [EventCallback 回调]
                                              │
                                              ▼
                                    [用户业务逻辑处理]
```

### 6.2 事件订阅生命周期

```
[用户调用 OnEvent] ──► [NewEventHandle] ──► [返回 *EventHandle]
        │
        ▼
[事件触发] ──► [EventCallback] ──► [用户处理]
        │
        ▼ (用户主动取消)
[handle.Unsubscribe()] ──► [unsubscribe()] ──► [移除监听]
```

---

## 7. 伪代码示例

### 7.1 创建消息对象

```
FUNCTION CreateMessage(sessionID, role, content):
    message = new Message
    message.ID = generateUUID()
    message.SessionID = sessionID
    message.Role = role          // "user" / "assistant" / "system"
    message.Content = content
    message.Type = "text"
    message.IsFinal = true       // 非流式消息始终为 true
    message.Timestamp = now()
    RETURN message
```

### 7.2 处理流式消息事件

```
FUNCTION HandleStreamEvent(event):
    IF event.Message IS nil:
        RETURN

    IF event.Type == "stream_message":
        // 增量输出，追加到已有内容
        APPEND_TO_BUFFER(event.Message.Content)

        IF event.Message.IsFinal == true:
            // 最后一个 chunk，标记完成
            MARK_STREAM_COMPLETE()
            FLUSH_BUFFER()
```

### 7.3 事件订阅机制

```
CLASS EventManager:
    listeners = list<EventCallback>

    FUNCTION Subscribe(callback):
        ADD callback TO listeners

        unsubscribeFunc = FUNCTION():
            REMOVE callback FROM listeners

        RETURN NewEventHandle(unsubscribeFunc)

    FUNCTION Emit(event):
        FOR EACH listener IN listeners:
            listener(event)
```

### 7.4 EventHandle.Unsubscribe 实现逻辑

```
FUNCTION (h *EventHandle) Unsubscribe():
    IF h.unsubscribe IS NOT nil:
        CALL h.unsubscribe()
        // 可选：将 unsubscribe 置为 nil，防止重复调用
        // h.unsubscribe = nil
    END IF
```

---

## 8. 注意事项和边界条件

### 8.1 流式消息处理

1. **`IsFinal` 标志**: 流式消息的中间 chunk `IsFinal` 为 `false`，最后一个 chunk 为 `true`。非流式消息始终为 `true`。
2. **内容拼接**: 流式消息的 `Content` 是增量文本，客户端需要自行拼接所有 chunk 的内容以获得完整回复。
3. **竞态条件**: 流式消息可能无序到达，建议依赖 `IsFinal` 而非消息顺序来判断流结束。

### 8.2 JSON 序列化

1. **`omitempty` 字段**: `Sender` 和 `Metadata` 字段带有 `omitempty` 标签，当值为零值（空字符串或 nil map）时不会出现在 JSON 输出中。
2. **时间格式**: `Timestamp` 使用 Go 的 `time.Time` 类型，JSON 序列化时默认为 RFC3339 格式（`"2006-01-02T15:04:05Z07:00"`）。

### 8.3 事件订阅

1. **内存泄漏风险**: 不再使用的事件订阅必须调用 `Unsubscribe()` 取消，否则回调函数可能持续被调用，导致内存泄漏。
2. **空安全**: `Unsubscribe()` 内部对 `unsubscribe` 函数做了 nil 检查，多次调用是安全的（幂等）。
3. **并发安全**: 如果多个 goroutine 同时调用 `Unsubscribe()`，需要确保底层的 `unsubscribe` 函数是线程安全的。

### 8.4 扩展性

1. **MessageType 扩展**: 当前仅支持 `text` 类型，未来可能扩展 `image`、`file` 等类型，代码中应预留扩展空间。
2. **Metadata 用途**: `Metadata` 字段可用于传递任意扩展信息（如消息关联的资源 ID、操作类型等），但需注意 JSON 序列化性能和大小限制。
