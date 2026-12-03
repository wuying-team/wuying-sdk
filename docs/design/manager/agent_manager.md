# AgentManager 模块文档

## 文件概述

**对应源文件**: `/Users/zhaowenqiang/AI/wuying-sdk/wuying-sdk-go/manager/agent_manager.go`

`AgentManager` 提供了统一的多 Agent 和多会话管理能力。它是 SDK 的高层 API，适用于需要同时管理多个 Agent 和多个会话的场景。

与 `SingleAgentManager` 不同，`AgentManager` 不持有特定的 Agent 或 Session 状态。每个操作都需要通过请求参数指定目标 Agent 或 Session。

**核心能力**:
1. 查询 Agent 列表（支持分页和关键词搜索）
2. 查询 Session 列表（支持分页、Agent 过滤和关键词搜索）
3. 创建 Session（指定 Agent）
4. 发送消息（文本、图片、文件、聚合消息）
5. 查询 Session 历史消息（游标分页）
6. 订阅事件（消息、流式、会话同步事件）

---

## 类型定义

### AgentManager

```go
type AgentManager struct {
    container     interfaces.Container
    agentRoutes   interfaces.AgentRoutes
    sessionRoutes interfaces.SessionRoutes
    messageRoutes interfaces.MessageRoutes
    eventRoutes   interfaces.EventRoutes
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| container | interfaces.Container | 服务容器，提供所有依赖 |
| agentRoutes | interfaces.AgentRoutes | Agent 相关路由 |
| sessionRoutes | interfaces.SessionRoutes | Session 相关路由 |
| messageRoutes | interfaces.MessageRoutes | 消息相关路由 |
| eventRoutes | interfaces.EventRoutes | 事件相关路由 |

**说明**: `AgentManager` 是多 Agent 场景下的核心管理器。创建后可以直接使用，无需额外的初始化步骤。

---

## 函数说明

### BuildAgentManager()

```go
func BuildAgentManager(ctx context.Context, c interfaces.Container, opts ...CallOption) (*AgentManager, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| c | interfaces.Container | 服务容器 |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *AgentManager | 初始化完成的 Agent 管理器；异步模式下返回 nil |
| error | 初始化失败时返回错误；异步模式或成功时返回 nil |

**功能描述**: 创建并初始化 `AgentManager`。这是 Manager 的工厂函数，支持同步和异步两种模式。

**关键流程**:
1. 从容器获取所有需要的路由接口
2. 构造 AgentManager 实例
3. 如果是异步模式，在后台 goroutine 中通过回调返回结果

---

## 方法说明

### ListAgents()

```go
func (m *AgentManager) ListAgents(ctx context.Context, req *GetAgentListRequest, opts ...CallOption) (*AgentList, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *GetAgentListRequest | 查询请求（包含分页和关键词） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *AgentList | Agent 列表（包含总数）；异步模式下返回 nil |
| error | 查询失败时返回错误；异步模式或成功时返回 nil |

**功能描述**: 查询可用的 Agent 列表，支持分页和关键词搜索。当 `QueryFotaUpdate=true` 时，会自动为底层实例为云桌面的 Agent 查询 FOTA 升级信息，结果填充到 `Agent.FotaUpdate` 字段。

**关键流程**:
1. 校验请求参数，设置默认值（PageNum=1, PageSize=20）
2. 提取异步回调（如果存在）
3. **同步模式**: 调用 `AgentService().GetAgentList()` 并返回结果
4. **异步模式**: 在 goroutine 中执行，通过回调返回结果
5. 若 `QueryFotaUpdate=true`，内部自动调用 `DescribeDesktops` 查询 FOTA 信息并填充到 Agent 模型

**关键词搜索**: 当 `req.Keyword` 不为空时，会传递给底层 API 的 `AgentInstanceName` 参数进行模糊匹配。

**QueryFotaUpdate 参数**（Go: `QueryFotaUpdate` / Node.js: `queryFotaUpdate`）：设为 `true` 时，SDK 内部会自动为每个关联了云桌面的 Agent 调用 `DescribeDesktops` POP API 查询 FOTA 升级状态，并将结果填充到 `Agent.FotaUpdate`（类型为 `AgentFotaUpdate`）。详见 [model/agent.md#agentfotaupdate](../model/agent.md#agentfotaupdate)。

---

### ListSessions()

```go
func (m *AgentManager) ListSessions(ctx context.Context, req *GetSessionListRequest, opts ...CallOption) (*SessionList, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *GetSessionListRequest | 查询请求（包含分页、AgentID 过滤和关键词） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *SessionList | Session 列表（包含总数）；异步模式下返回 nil |
| error | 查询失败时返回错误；异步模式或成功时返回 nil |

**功能描述**: 查询当前用户的 Session 列表，支持分页、按 Agent 过滤和按群组名称关键词搜索。

**关键流程**:
1. 校验请求参数，设置默认值（Offset=0, Count=20）
2. 调用 `AgentService().ListSessions()` 获取会话列表
3. 如果指定了 `AgentID`，则:
   - 查询该 Agent 的 IMID
   - 获取所有会话的群组信息
   - 过滤出 `WuyingServerID` 匹配的会话
4. 如果指定了 `Keyword`，则:
   - 获取所有会话的群组信息
   - 过滤出群组名称包含关键词的会话
5. 返回过滤后的结果

---

### CreateSession()

```go
func (m *AgentManager) CreateSession(ctx context.Context, req *CreateSessionRequest, opts ...CallOption) (*model.Session, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *CreateSessionRequest | 创建请求（包含 AgentID） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *model.Session | 创建成功的会话；异步模式下返回 nil |
| error | 创建失败时返回错误；异步模式或成功时返回 nil |

**功能描述**: 为指定的 Agent 创建一个新的会话。

**关键流程**:
1. 校验请求参数（AgentID 必填）
2. 查询 Agent 列表，找到指定 ID 的 Agent
3. 验证 Agent 是否有 IMID
4. 初始化 IM 客户端（如果未初始化）
5. 调用 `AgentService().CreateSession()` 创建会话
6. 返回创建的会话信息

---

### DismissSession()

```go
func (m *AgentManager) DismissSession(ctx context.Context, req *DismissSessionRequest, opts ...CallOption) (bool, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *DismissSessionRequest | 解散请求（包含 SessionID） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| bool | 是否解散成功；异步模式下返回 false |
| error | 解散失败时返回错误；异步模式或成功时返回 nil |

**功能描述**：解散一个已存在的会话（底层对应 IM 群组 + POP API `DismissAgentImGroup`）。调用后该 SessionID 对应的群组将被彻底解散，**不可恢复**。

**SessionID 参数说明**：
- 必须传入纯数字的 POP API GroupId（例如 `"3539096907"`），**不能带 `sg_` 前缀**
- 由于 OpenIM 的 `conversationId` 会携带 `sg_` 前缀，调用前需手动去除。`Session.GroupID` 字段本身即为 POP API 可用的数字 ID、可直接使用

**关键流程**：
1. 校验请求参数（SessionID 必填）
2. 提取异步回调（如果存在）
3. **同步模式**：调用 `AgentService().DismissSession()` 并返回结果
4. **异步模式**：在 goroutine 中执行，通过回调返回结果

**使用示例**：
```go
// 同步调用
ok, err := mgr.DismissSession(ctx, &manager.DismissSessionRequest{
    SessionID: "3539096907", // 纯数字 GroupId
})
if err != nil {
    log.Printf("解散会话失败: %v", err)
}

// 异步调用
mgr.DismissSession(ctx, req, manager.WithAsync(func(result interface{}, err error) {
    success := result.(bool)
    fmt.Println("dismiss:", success, err)
}))
```

---

### SendTextMessage()

```go
func (m *AgentManager) SendTextMessage(ctx context.Context, req *SendTextMessageRequest, opts ...CallOption) (*model.Message, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *SendTextMessageRequest | 发送请求（包含 SessionID 和内容） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *model.Message | 发送成功的消息；异步模式下返回 nil |
| error | 发送失败时返回错误；异步模式或成功时返回 nil |

**功能描述**: 向指定的 Session 发送文本消息。

**关键流程**:
1. 校验请求参数（SessionID 和 Content 必填）
2. 提取异步回调（如果存在）
3. **同步模式**: 调用 `AgentService().SendTextMessage()` 并返回结果
4. **异步模式**: 在 goroutine 中执行，通过回调返回结果

---

### SendImageMessage()

```go
func (m *AgentManager) SendImageMessage(ctx context.Context, req *SendImageMessageRequest, opts ...CallOption) (*model.Message, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *SendImageMessageRequest | 发送请求（包含 SessionID 和图片路径） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *model.Message | 发送成功的消息；异步模式下返回 nil |
| error | 发送失败时返回错误；异步模式或成功时返回 nil |

**功能描述**: 向指定的 Session 发送图片消息。图片路径为本地文件路径。

---

### SendFileMessage()

```go
func (m *AgentManager) SendFileMessage(ctx context.Context, req *SendFileMessageRequest, opts ...CallOption) (*model.Message, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *SendFileMessageRequest | 发送请求（包含 SessionID 和文件路径） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *model.Message | 发送成功的消息；异步模式下返回 nil |
| error | 发送失败时返回错误；异步模式或成功时返回 nil |

**功能描述**: 向指定的 Session 发送文件消息。文件路径为本地文件路径。

---

### SendMergerMessage()

```go
func (m *AgentManager) SendMergerMessage(ctx context.Context, req *SendMergerMessageRequest, opts ...CallOption) (*model.Message, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *SendMergerMessageRequest | 发送请求（包含 SessionID、标题和摘要列表） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *model.Message | 发送成功的消息；异步模式下返回 nil |
| error | 发送失败时返回错误；异步模式或成功时返回 nil |

**功能描述**: 向指定的 Session 发送聚合消息。聚合消息包含标题和多个摘要条目，格式化为编号列表。

---

### SendCompositeMessage()

```go
func (m *AgentManager) SendCompositeMessage(ctx context.Context, req *SendCompositeMessageRequest, opts ...CallOption) (*model.Message, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *SendCompositeMessageRequest | 发送请求（包含 SessionID、标题、文本、图片路径和文件路径） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *model.Message | 发送成功的消息；异步模式下返回 nil |
| error | 发送失败时返回错误；异步模式或成功时返回 nil |

**功能描述**: 向指定的 Session 发送复合消息。复合消息可以包含文本、图片和文件，SDK 会自动发送各个内容并合并为一条消息。

**关键流程**:
1. 校验请求参数（SessionID、Title 必填，至少一个文本、图片或文件）
2. 转换为 `model.MergerMessageRequest`
3. 调用 `AgentService().SendCompositeMessage()` 发送

---

### GetSessionHistoryMessageList()

```go
func (m *AgentManager) GetSessionHistoryMessageList(ctx context.Context, req *GetSessionHistoryRequest, opts ...CallOption) (*MessageList, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *GetSessionHistoryRequest | 查询请求（包含 SessionID 和分页参数） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *MessageList | 消息列表（包含分页信息）；异步模式下返回 nil |
| error | 查询失败时返回错误；异步模式或成功时返回 nil |

**功能描述**: 获取指定 Session 的历史消息列表，使用游标分页。**原 `GetSessionHistory` 方法已重命名为 `GetSessionHistoryMessageList`**。

**关键流程**:
1. 校验请求参数（SessionID 必填，PageSize 默认 20）
2. 提取异步回调（如果存在）
3. **同步模式**: 调用 `AgentService().GetSessionHistoryMessageList()` 并返回结果
4. **异步模式**: 在 goroutine 中执行，通过回调返回结果

---

### SendTextMessageWithSync()

```go
func (m *AgentManager) SendTextMessageWithSync(ctx context.Context, req *SendTextMessageWithSyncRequest, opts ...CallOption) (*model.SyncMessageResponse, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *SendTextMessageWithSyncRequest | 发送请求（包含 SessionID、Content 和 TimeoutSeconds） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *model.SyncMessageResponse | 同步消息响应，包含 Agent 回复的所有消息；异步模式下返回 nil |
| error | 发送失败时返回错误；异步模式或成功时返回 nil |

**功能描述**: 向指定的 Session 发送文本消息，并同步等待 Agent 的响应。通过 roundId 追踪消息，当收到 `is_run_final = true` 的消息或超时后返回。

**关键流程**:
1. 校验请求参数（SessionID 和 Content 必填）
2. 调用 `AgentService().SendTextMessageWithSync()` 发送消息并等待响应
3. **同步模式**: 阻塞等待直到收到最终消息或超时，返回 `SyncMessageResponse`
4. **异步模式**: 在 goroutine 中执行，通过回调返回结果

---

### SubscribeEvent()

```go
func (m *AgentManager) SubscribeEvent(ctx context.Context, req *SubscribeEventRequest, callback model.EventCallback) (*model.EventHandle, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *SubscribeEventRequest | 订阅请求（包含 SessionID 和事件类型列表） |
| callback | model.EventCallback | 事件回调函数 |

**返回值**:

| 类型 | 说明 |
|------|------|
| *model.EventHandle | 事件句柄，可用于取消订阅 |
| error | 订阅失败时返回错误 |

**功能描述**: 订阅指定 Session 的事件。支持的事件类型：

- **EventTypeMessage**: 仅传递最终消息（非流式或流式完成后的完整消息）
- **EventTypeStreamMessage**: 实时传递增量流式消息块
- **EventTypeSessionStart**: 会话同步开始
- **EventTypeSessionFinish**: 会话同步完成
- **EventTypeSessionFailed**: 会话同步失败
- **EventTypeAgentStatus**: Agent 在线状态变化

**关键流程**:
1. 校验请求参数（SessionID 和 callback 必填）
2. 调用 `AgentService().SubscribeEvent()` 进行订阅
3. 将返回的取消订阅函数包装为 `model.EventHandle`

---

## 伪代码示例

### 创建 AgentManager（同步）

```
ctx = context.Background()
container = create_service_container()

mgr, err = manager.BuildAgentManager(ctx, container)

if err != nil {
    print("初始化失败:", err)
    return
}

print("AgentManager 初始化完成")
```

### 创建 AgentManager（异步）

```
ctx = context.Background()
container = create_service_container()

manager.BuildAgentManager(ctx, container, manager.WithAsync(func(result interface{}, err error) {
    if err != nil {
        print("初始化失败:", err)
        return
    }
    
    mgr = result.(*manager.AgentManager)
    print("AgentManager 初始化完成")
}))

print("初始化正在进行中...")
```

### 查询 Agent 列表（带搜索）

```
// 分页查询
req = &manager.GetAgentListRequest{
    PageNum:  1,
    PageSize: 20,
}

list, err = mgr.ListAgents(ctx, req)

if err != nil {
    print("查询失败:", err)
} else {
    print("共", list.Total, "个 Agent")
    for agent in list.Agents {
        print("Agent:", agent.Name, "ID:", agent.ID)
    }
}

// 带关键词搜索
req2 = &manager.GetAgentListRequest{
    PageNum:  1,
    PageSize: 20,
    Keyword:  "助手",
}

list2, err2 = mgr.ListAgents(ctx, req2)
```

### 查询 Session 列表（带过滤）

```
// 分页查询
req = &manager.GetSessionListRequest{
    Offset: 0,
    Count:  20,
}

list, err = mgr.ListSessions(ctx, req)

// 按 Agent 过滤
req2 = &manager.GetSessionListRequest{
    AgentID: "agent-123",
    Offset:  0,
    Count:   20,
}

list2, err2 = mgr.ListSessions(ctx, req2)

// 按关键词搜索
req3 = &manager.GetSessionListRequest{
    Keyword: "项目",
    Offset:  0,
    Count:   20,
}

list3, err3 = mgr.ListSessions(ctx, req3)
```

### 创建 Session

```
req = &manager.CreateSessionRequest{
    AgentID: "agent-123",
}

session, err = mgr.CreateSession(ctx, req)

if err != nil {
    print("创建失败:", err)
} else {
    print("会话已创建")
    print("会话ID:", session.ID)
    print("群组ID:", session.GroupID)
    print("会话ID(OpenIM):", session.ConversationID)
}
```

### 发送消息

```
// 发送文本消息
textReq = &manager.SendTextMessageRequest{
    SessionID: "sg_123",
    Content:   "你好，请帮我总结一下今天的新闻",
}

msg, err = mgr.SendTextMessage(ctx, textReq)

// 发送图片消息
imageReq = &manager.SendImageMessageRequest{
    SessionID: "sg_123",
    ImagePath: "/path/to/image.png",
}

msg2, err2 = mgr.SendImageMessage(ctx, imageReq)

// 发送文件消息
fileReq = &manager.SendFileMessageRequest{
    SessionID: "sg_123",
    FilePath:  "/path/to/document.pdf",
}

msg3, err3 = mgr.SendFileMessage(ctx, fileReq)
```

### 发送聚合消息

```
req = &manager.SendMergerMessageRequest{
    SessionID: "sg_123",
    Title:     "每日总结",
    Summaries: []string{
        "完成了 AgentManager 实现",
        "添加了多 Agent 支持",
        "添加了多会话管理",
    },
}

msg, err = mgr.SendMergerMessage(ctx, req)
```

### 发送复合消息

```
req = &manager.SendCompositeMessageRequest{
    SessionID:  "sg_123",
    Title:      "项目更新",
    Texts:      []string{"这是项目最新进展"},
    ImagePaths: []string{"/path/to/image.png"},
    FilePaths:  []string{"/path/to/document.pdf"},
}

msg, err = mgr.SendCompositeMessage(ctx, req)
```

### 获取历史消息

```
// 获取第一页
req = &manager.GetSessionHistoryRequest{
    SessionID:     "sg_123",
    PageSize:      20,
    LastMessageID: "",  // 空表示从最新开始
}

list, err = mgr.GetSessionHistory(ctx, req)

if err != nil {
    print("获取失败:", err)
} else {
    print("共", list.Total, "条消息")
    for msg in list.Messages {
        print("[", msg.Role, "]", msg.Sender, ":", msg.Content)
    }
    
    // 翻页
    if list.HasMore {
        req2 = &manager.GetSessionHistoryRequest{
            SessionID:     "sg_123",
            PageSize:      20,
            LastMessageID: list.LastMessageID,
        }
        list2, err2 = mgr.GetSessionHistory(ctx, req2)
    }
}
```

### 订阅事件

```
// 订阅最终消息
handle, err = mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
    SessionID:  "sg_123",
    EventTypes: []model.EventType{model.EventTypeMessage},
}, func(event *model.Event) {
    if event.Type == model.EventTypeMessage {
        msg = event.Message
        print("[", msg.Role, "]", msg.Sender, ":", msg.Content)
    }
})

// 订阅流式消息
handle2, err2 = mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
    SessionID:  "sg_123",
    EventTypes: []model.EventType{model.EventTypeStreamMessage},
}, func(event *model.Event) {
    if event.Type == model.EventTypeStreamMessage {
        msg = event.Message
        if msg.StreamTextElem != nil && msg.StreamTextElem.IsRunFinal {
            print("\n[流式完成]")
        } else if msg.StreamTextElem != nil {
            print(msg.StreamTextElem.Content)  // 增量输出
        }
    }
})

// 取消订阅
handle.Unsubscribe()
handle2.Unsubscribe()
```

### 完整使用流程

```
// 1. 创建容器
container = create_service_container()

// 2. 创建 AgentManager
mgr, err = manager.BuildAgentManager(ctx, container)
if err != nil { ... }

// 3. 查询 Agent 列表
agents, _ = mgr.ListAgents(ctx, &manager.GetAgentListRequest{
    PageNum:  1,
    PageSize: 10,
})

// 4. 创建 Session（指定 Agent）
session, _ = mgr.CreateSession(ctx, &manager.CreateSessionRequest{
    AgentID: agents[0].ID,
})

// 5. 订阅事件（在发送消息前订阅，接收回复）
handle, _ = mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
    SessionID:  session.GroupID,
    EventTypes: []model.EventType{
        model.EventTypeMessage,       // 最终消息
        model.EventTypeStreamMessage, // 流式消息
    },
}, func(event *model.Event) {
    handle_event(event)
})

// 6. 发送文本消息
mgr.SendTextMessage(ctx, &manager.SendTextMessageRequest{
    SessionID: session.GroupID,
    Content:   "你好！",
})

// 7. 事件回调中接收 Agent 回复
// (异步接收，无需额外操作)

// 8. 查询历史消息
history, _ = mgr.GetSessionHistory(ctx, &manager.GetSessionHistoryRequest{
    SessionID: session.GroupID,
    PageSize:  20,
})

// 9. 清理
handle.Unsubscribe()
```

---

## 积分与 Agent 实例管理方法

### DescribeCreditPackageAgents()

```go
func (m *AgentManager) DescribeCreditPackageAgents(ctx context.Context, req *DescribeCreditPackageAgentsRequest, opts ...CallOption) ([]*model.CreditPackageAgent, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *DescribeCreditPackageAgentsRequest | 查询请求（可为 nil） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**请求字段说明**（`DescribeCreditPackageAgentsRequest`）：

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|------|------|------|--------|------|
| AgentType / agentType | string | 否 | - | Agent 类型过滤 |
| AgentIds / agentIds | []string | 否 | - | 指定 Agent ID 列表 |
| FillAgent / fillAgent | bool | 否 | false | 是否填充 Agent 详情 |

**返回值**：

| 类型 | 说明 |
|------|------|
| []*model.CreditPackageAgent | 积分套餐绑定的 Agent 列表；异步模式下返回 nil |
| error | 查询失败时返回错误；异步模式或成功时返回 nil |

**功能描述**：查询当前积分套餐下绑定的 Agent 列表。支持传入 nil 请求，此时使用默认参数。底层委托给 `CreditService().DescribeCreditPackageAgents()`。

**使用示例**：
```go
// 同步调用
agents, err := mgr.DescribeCreditPackageAgents(ctx, &manager.DescribeCreditPackageAgentsRequest{
    FillAgent: true,
})

// 异步调用
mgr.DescribeCreditPackageAgents(ctx, nil, manager.WithAsync(func(result interface{}, err error) {
    list := result.([]*model.CreditPackageAgent)
    fmt.Println("套餐 Agent 总数:", len(list))
}))
```

---

### DescribeCreditUsageInfo()

```go
func (m *AgentManager) DescribeCreditUsageInfo(ctx context.Context, req *DescribeCreditUsageInfoRequest, opts ...CallOption) (*model.CreditUsageInfo, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *DescribeCreditUsageInfoRequest | 查询请求（可为 nil） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**请求字段说明**（`DescribeCreditUsageInfoRequest`）：

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|------|------|------|--------|------|
| UsageType / usageType | string | 否 | - | 使用类型过滤，取值参见 [project_introduction 中 UsageType 枚举](../model/credit.md) |
| AgentIds / agentIds | []string | 否 | - | Agent ID 列表，SDK 内部映射为 POP API 的 InstanceIds |
| FillAgent / fillAgent | bool | 否 | false | 是否填充 Agent 详情，SDK 内部映射为 POP API 的 FillInstance |

**返回值**：

| 类型 | 说明 |
|------|------|
| *model.CreditUsageInfo | 积分使用信息（包含 `UsageInfoList`）；异步模式下返回 nil |
| error | 查询失败时返回错误；异步模式或成功时返回 nil |

**功能描述**：查询共享积分的使用详情。底层委托给 `CreditService().DescribeCreditUsageInfo()`，返回的 `CreditUsageData` 根据 `UsageType`（Agent / User）填充不同字段集，详见 [model/credit.md#creditusagedata](../model/credit.md#creditusagedata)。

**使用示例**：
```go
// 同步调用（Agent 模式）
info, err := mgr.DescribeCreditUsageInfo(ctx, &manager.DescribeCreditUsageInfoRequest{
    UsageType: "agent",
    AgentIds:  []string{"agent-123"},
    FillAgent: true,
})

// 异步调用
mgr.DescribeCreditUsageInfo(ctx, req, manager.WithAsync(func(result interface{}, err error) {
    info := result.(*model.CreditUsageInfo)
    for _, item := range info.UsageInfoList {
        fmt.Println(item.UsageInfoKey, item.UsageInfo.PeriodUsedCredit)
    }
}))
```

---

## FOTA 升级相关方法

### ApproveFotaUpdate()

```go
func (m *AgentManager) ApproveFotaUpdate(ctx context.Context, req *ApproveFotaUpdateRequest, opts ...CallOption) error
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *ApproveFotaUpdateRequest | 升级请求 |
| opts | ...CallOption | 调用选项（支持异步模式） |

**请求字段说明**（`ApproveFotaUpdateRequest`）：

| 字段 | 类型 | 必填 | 默认值 | 说明 |
|------|------|------|--------|------|
| RegionId / regionId | string | 否 | `cn-shanghai` | 地域 ID，同时作为 SalesClient 端点动态 endpoint 的依据，**需与目标 Agent 底层桌面所在地域一致** |
| ResourceId / resourceId | string | 是 | - | 目标资源 ID（来自 `agent.RuntimeResourceInfo.ResourceId` / `agent.runtimeResourceInfo.resourceId`） |
| AppVersion / appVersion | string | 是 | - | 目标升级版本（来自 `agent.FotaUpdate.NewFotaVersion` / `agent.fotaUpdate.newFotaVersion`） |
| Uuid / uuid | string | 否 | - | 客户端 UUID |
| TargetStatus / targetStatus | string | 否 | - | 目标状态 |

**返回值**：

| 类型 | 说明 |
|------|------|
| error | 升级提交失败时返回错误；异步模式或成功时返回 nil |

**功能描述**：为底层实例为云桌面的 Agent 执行 FOTA 升级。底层调用阿里云 `ApproveFotaUpdate` POP API。

**调用前提**：
1. 先调用 `ListAgents(QueryFotaUpdate=true)` / `listAgents({ queryFotaUpdate: true })` 确认 `Agent.FotaUpdate.NewFotaVersion` 非空
2. 从 `agent.RuntimeResourceInfo.ResourceId` 获取 `resourceId`
3. 调用 `ApproveFotaUpdate` 提交升级

**关于 RegionId**：不传时默认 `cn-shanghai`。请求会发送到 `ecd.{RegionId}.aliyuncs.com`，需保证与目标 Agent 底层桌面实际所在 region 一致。

**使用示例**：
```go
// 查询带 FOTA 信息的 Agent 列表
list, _ := mgr.ListAgents(ctx, &manager.GetAgentListRequest{
    QueryFotaUpdate: true,
})

for _, agent := range list.Agents {
    if agent.FotaUpdate != nil && agent.FotaUpdate.NewFotaVersion != "" {
        // 执行 FOTA 升级
        err := mgr.ApproveFotaUpdate(ctx, &manager.ApproveFotaUpdateRequest{
            ResourceId: agent.RuntimeResourceInfo.ResourceId,
            AppVersion: agent.FotaUpdate.NewFotaVersion,
        })
        if err != nil {
            log.Printf("FOTA 升级失败: %v", err)
        }
    }
}
```

---

## 注意事项

1. **无状态设计**: AgentManager 不持有特定的 Agent 或 Session，每个操作都需要指定目标
2. **适用场景**: 适用于需要同时管理多个 Agent 和多个会话的场景
3. **与 SingleAgentManager 的关系**: SingleAgentManager 内部持有 AgentManager 引用，所有方法委托给 AgentManager（自动填充 SessionID）
4. **Session 过滤**: 按 AgentID 过滤时，会查询 Agent 的 IMID 并与群组的 WuyingServerID 匹配
5. **关键词搜索**: Agent 搜索使用 AgentInstanceName，Session 搜索使用群组名称
6. **默认值**: ListAgents 默认 PageSize=20，GetSessionHistoryMessageList 默认 PageSize=20
7. **异步回调线程安全**: 异步回调在独立 goroutine 中执行，业务层需要注意线程安全
8. **事件过滤**: EventTypeMessage 会自动过滤流式中间块，仅传递最终消息
9. **服务委托**: Manager 本身不直接调用底层 API，而是通过 container.AgentService() 委托给服务层
10. **资源管理**: Manager 没有显式的 Close 方法，资源释放通过关闭底层的 container 实现
11. **方法重命名**: `GetSessionHistory` 已重命名为 `GetSessionHistoryMessageList`，与 SingleAgentManager 保持一致
12. **新增同步消息**: `SendTextMessageWithSync` 支持同步等待 Agent 响应，通过 roundId 追踪消息
13. **文件消息**: `SendImageMessage` 和 `SendFileMessage` 方法在 JS 端已实现，Go 端通过 AgentService 委托
