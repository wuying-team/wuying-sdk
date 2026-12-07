# AgentService 逻辑文档

## 文件概述

`agent_service.go` 是 Wuying SDK 中 Agent 业务逻辑的核心服务层文件。它封装了与 Agent 相关的所有操作，包括 Agent 列表查询、状态获取、会话管理、消息发送、历史消息查询以及事件订阅等功能。

该服务采用**依赖注入**模式，通过 `Container` 接口解析路由、配置、日志等依赖。所有对外暴露的方法均内置了**重试机制**和**错误分类机制**，确保在网络抖动或临时故障时能自动恢复。

文件路径：`wuying-sdk-go/internal/service/agent_service.go`

---

## 类型定义

### AgentService

封装 Agent 业务逻辑的结构体，是所有 Agent 相关操作的入口。

| 字段 | 类型 | 说明 |
|------|------|------|
| `container` | `interfaces.Container` | 依赖注入容器，用于获取 AgentRouter、配置、日志等 |
| `retryer` | `*Retryer` | 重试器，实现指数退避 + 随机抖动的重试策略 |
| `errorHandler` | `*ErrorHandler` | 错误分类器，将原始错误转换为 SDK 标准错误类型 |
| `logger` | `*slog.Logger` | 结构化日志记录器，带有 `module=service` 标签 |

---

## 方法签名与说明

### NewAgentService

```go
func NewAgentService(c interfaces.Container) *AgentService
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `c` | `interfaces.Container` | 依赖注入容器 |

**返回值：** `*AgentService` — 新创建的 AgentService 实例

**功能描述：** 从容器中解析配置（最大重试次数、重试基础延迟、最大延迟、日志器），创建 ErrorHandler 和 Retryer，组装并返回 AgentService 实例。

---

### GetAgentList

```go
func (s *AgentService) GetAgentList(ctx context.Context, pageNum, pageSize int) ([]*model.Agent, int, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文，用于取消和超时控制 |
| `pageNum` | `int` | 页码（从 1 开始） |
| `pageSize` | `int` | 每页大小 |

**返回值：**
- `[]*model.Agent` — Agent 列表
- `int` — 总数
- `error` — 错误信息

**功能描述：** 获取 Agent 列表（分页），支持自动重试。

---

### GetAgentStatus

```go
func (s *AgentService) GetAgentStatus(ctx context.Context, agentID string) (*model.Agent, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文 |
| `agentID` | `string` | Agent 的唯一标识 |

**返回值：**
- `*model.Agent` — Agent 详情
- `error` — 错误信息

**功能描述：** 获取指定 Agent 的当前状态。

---

### CreateSession

```go
func (s *AgentService) CreateSession(ctx context.Context, agent *model.Agent) (*model.Session, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文 |
| `agent` | `*model.Agent` | Agent 对象 |

**返回值：**
- `*model.Session` — 创建的会话
- `error` — 错误信息

**功能描述：** 为指定 Agent 创建一个新的会话。

---

### ListSessions

```go
func (s *AgentService) ListSessions(ctx context.Context) ([]*model.Session, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文 |

**返回值：**
- `[]*model.Session` — 当前用户的会话列表
- `error` — 错误信息

**功能描述：** 获取当前用户的所有会话。

---

### GetGroupInfo

```go
func (s *AgentService) GetGroupInfo(ctx context.Context, groupIDs []string) ([]*model.GroupInfo, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文 |
| `groupIDs` | `[]string` | 群组 ID 列表 |

**返回值：**
- `[]*model.GroupInfo` — 群组信息列表
- `error` — 错误信息

**功能描述：** 根据群组 ID 列表批量获取群组信息。

---

### SendTextMessage

```go
func (s *AgentService) SendTextMessage(ctx context.Context, sessionID, content string) (*model.Message, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文 |
| `sessionID` | `string` | 会话 ID |
| `content` | `string` | 消息文本内容 |

**返回值：**
- `*model.Message` — 发送的消息
- `error` — 错误信息

**功能描述：** 在指定会话中发送一条文本消息。

---

### GetSessionHistoryMessageList

```go
func (s *AgentService) GetSessionHistoryMessageList(ctx context.Context, sessionID string, lastMessageID string, pageSize int) ([]*model.Message, int, string, bool, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文 |
| `sessionID` | `string` | 会话 ID |
| `lastMessageID` | `string` | 上一条消息 ID（游标分页） |
| `pageSize` | `int` | 每页大小 |

**返回值：**
- `[]*model.Message` — 消息列表
- `int` — 消息总数
- `string` — 新的 lastMessageID（用于下次分页）
- `bool` — 是否还有更多消息
- `error` — 错误信息

**功能描述：** 使用游标分页获取会话的历史消息列表。

---

### SubscribeEvent

```go
func (s *AgentService) SubscribeEvent(sessionID string, eventTypes []model.EventType, callback func(event *model.Event)) func()
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `sessionID` | `string` | 会话 ID |
| `eventTypes` | `[]model.EventType` | 订阅的事件类型列表 |
| `callback` | `func(event *model.Event)` | 事件回调函数 |

**返回值：** `func()` — 取消订阅的函数

**功能描述：** 订阅会话事件。回调函数在事件发生时异步调用。该方法内部处理了流式消息的聚合：
- `EventTypeMessage`：仅传递最终完整消息（过滤掉流式分块）
- `EventTypeStreamMessage`：实时传递增量流式消息分块

---

## 业务流程图

### 通用 CRUD 操作流程（GetAgentList / GetAgentStatus / CreateSession / ListSessions / GetGroupInfo / SendTextMessage / GetSessionHistoryMessageList）

```
调用方
  │
  ▼
[AgentService.Method()]
  │
  ▼
[Retryer.Do(ctx, fn)]
  │
  ├── 第 1 次尝试
  │    │
  │    ▼
  │  [container.AgentRouter().Method()]  ──┐
  │    │                                    │
  │    ├── 成功 ────────────────────────────► 返回结果
  │    │
  │    └── 失败
  │         │
  │         ▼
  │      [ErrorHandler.Classify(err, opName)]
  │         │
  │         ▼
  │      分类后的 SDK 错误
  │         │
  │         ▼
  │      [isRetryable(err)?]
  │         │
  │         ├── 可重试 ──► 指数退避 + 抖动 ──► 第 2 次尝试 ...
  │         │
  │         └── 不可重试 ──► 立即返回错误
  │
  └── 所有尝试失败
       │
       ▼
  [logger.Debug(...)]
       │
       ▼
  返回错误给调用方
```

### SubscribeEvent 事件订阅流程

```
调用方调用 SubscribeEvent(sessionID, eventTypes, callback)
  │
  ▼
创建 streamHandler 实例
  │
  ▼
构建 eventTypes 集合 (map[EventType]bool)
  │
  ▼
调用 container.AgentRouter().SubscribeEvent(sessionID, eventTypes, internalCallback)
  │
  ▼
返回 unsubscribe 函数给调用方
  │
  ▼
═══════════════════════════════════════════
当服务端推送事件时，internalCallback 被触发
═══════════════════════════════════════════
  │
  ▼
解析 payload 为 JSON 字符串
  │
  ▼
提取 senderNickname, clientMsgID, sendTime, groupID
  │
  ▼
确定角色 (role):
  ├── sender == "user" 或 "user_*" ──► MessageRoleUser
  └── 其他 ──► MessageRoleAssistant
  │
  ▼
提取 textElem.content 作为完整内容
  │
  ▼
解析 sendTime 为 time.Time:
  ├── sendTime > 1e12 ──► 毫秒时间戳 ──► time.UnixMilli()
  ├── sendTime > 0 ──► 秒时间戳 ──► time.Unix()
  └── sendTime == 0 ──► time.Now() (兜底)
  │
  ▼
调用 streamHandler.ProcessMessage(msgJSON)
  │
  ├── 返回 (incremental, isStreaming, isFinal, err)
  │
  ▼
根据订阅类型决定投递策略:
  │
  ├── isStreaming && subscribeStream
  │    ──► 投递 EventTypeStreamMessage 事件（增量内容）
  │
  ├── (isStreaming && subscribeMessage && isFinal)
  │    ──► 投递 EventTypeMessage 事件（最终完整内容）
  │
  └── !isStreaming && subscribeMessage
       ──► 投递 EventTypeMessage 事件（非流式完整内容）
  │
  ▼
callback(&model.Event{Type, Message})
```

---

## 重试机制说明

所有 CRUD 方法均通过 `Retryer.Do()` 包裹执行，具体行为如下：

| 配置项 | 来源 | 说明 |
|--------|------|------|
| 最大重试次数 | `cfg.MaxRetries()` | 总尝试次数（>=1） |
| 基础延迟 | `cfg.RetryBaseDelay()` | 指数退避的基数 |
| 最大延迟 | `cfg.RetryMaxDelay()` | 延迟上限 |

**重试策略：** 指数退避 + 随机抖动（+/- 25%）

```
delay = baseDelay * 2^attempt + jitter
jitter = delay * 0.25 * (2 * rand - 1)
```

**可重试错误类型：**
- `NetworkError` — 网络连接错误
- `TimeoutError` — 请求超时
- `ServerError` — 服务端 5xx 错误
- `RateLimitError` — 请求频率限制

**不可重试错误类型：**
- `AuthError` — 认证/授权错误
- `BusinessError` — 业务逻辑错误
- `SDKError` (unknown) — 未知错误

---

## 流式消息处理机制

`SubscribeEvent` 方法内部集成了 `streamHandler` 来处理流式消息：

1. **消息解析**：将原始 JSON 消息解析为 `map[string]interface{}`
2. **角色判定**：根据 `senderNickname` 判断是用户消息还是助手消息
3. **时间戳解析**：支持毫秒级和秒级时间戳，缺失时使用当前时间兜底
4. **流式聚合**：通过 `streamHandler.ProcessMessage()` 处理
   - 普通消息：直接返回完整内容
   - 流式消息：提取 `ex` 字段中的流式元数据，累积最长内容，返回增量文本
5. **事件投递**：根据订阅的事件类型决定投递流式分块还是最终消息

---

## 错误分类机制

所有操作失败时，通过 `ErrorHandler.Classify()` 将原始错误转换为 SDK 标准错误：

| 原始错误 | 分类结果 | 错误码 |
|----------|----------|--------|
| `model.APIError` (401/403) | `AuthError` | 2000 |
| `model.APIError` (429) | `RateLimitError` | 3002 |
| `model.APIError` (>=500) | `ServerError` | 3003 |
| `model.APIError` (其他) | `BusinessError` | 5999 |
| `net.OpError` | `NetworkError` | 3000 |
| 超时错误 | `TimeoutError` | 3001 |
| 上下文超时 | `TimeoutError` | 3001 |
| 其他 | `SDKError` | 9000 |

失败时还会通过 `logger.Debug()` 记录操作名称和错误信息，便于排查。

---

## 伪代码示例

```go
// ===== 初始化 =====
container := NewContainer(config)
agentService := NewAgentService(container)

// ===== 获取 Agent 列表 =====
agents, total, err := agentService.GetAgentList(ctx, 1, 20)
if err != nil {
    // 错误已自动分类，可直接类型断言
    var authErr *model.AuthError
    if errors.As(err, &authErr) {
        log.Println("认证失败:", authErr.Message)
    }
    return
}
log.Printf("获取到 %d 个 Agent，共 %d 个", len(agents), total)

// ===== 创建会话 =====
session, err := agentService.CreateSession(ctx, &model.Agent{ID: "agent-001"})
if err != nil {
    log.Println("创建会话失败:", err)
    return
}

// ===== 发送文本消息 =====
msg, err := agentService.SendTextMessage(ctx, session.ID, "你好！")
if err != nil {
    log.Println("发送消息失败:", err)
    return
}

// ===== 订阅事件（流式消息） =====
unsubscribe := agentService.SubscribeEvent(
    session.ID,
    []model.EventType{
        model.EventTypeMessage,       // 完整消息
        model.EventTypeStreamMessage, // 流式分块
    },
    func(event *model.Event) {
        switch event.Type {
        case model.EventTypeStreamMessage:
            // 实时增量文本
            fmt.Print(event.Message.Content)
            if event.Message.IsFinal {
                fmt.Println() // 流式结束换行
            }
        case model.EventTypeMessage:
            // 最终完整消息
            fmt.Println("[最终消息]", event.Message.Content)
        }
    },
)

// 使用完毕后取消订阅
defer unsubscribe()
```

---

## 注意事项

1. **上下文取消**：所有方法均接受 `context.Context` 参数，调用方可以通过 cancel 随时取消操作。重试过程中如果上下文被取消，`Retryer.Do()` 会立即返回 `ctx.Err()`。

2. **流式事件互斥**：对于同一条流式消息，`EventTypeStreamMessage` 和 `EventTypeMessage` 不会同时投递。流式分块仅在订阅了 `EventTypeStreamMessage` 时投递；最终消息仅在订阅了 `EventTypeMessage` 且流式结束时投递。

3. **时间戳兜底**：当消息缺少 `sendTime` 字段时，使用 `time.Now()` 作为兜底。这在使用某些服务端实现的流式完成标记时可能发生，SDK 选择不丢弃消息。

4. **内存管理**：`streamHandler` 在流式完成后会自动清理对应的 `streamState`，避免内存泄漏。

5. **角色判定规则**：`senderNickname` 为 `"user"`、非空、长度 >= 5 且前缀不为 `"user_"` 的消息被判定为 `MessageRoleAssistant`，否则为 `MessageRoleUser`。

6. **游标分页**：`GetSessionHistoryMessageList` 使用游标分页（基于 `lastMessageID`），而非传统的 offset/limit 分页。调用方需要使用返回的 `newLastMessageID` 进行下一次请求。
