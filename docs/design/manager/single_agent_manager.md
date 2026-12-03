# SingleAgentManager 模块文档

## 文件概述

**对应源文件**: `/Users/zhaowenqiang/AI/wuying-sdk/wuying-sdk-go/manager/single_agent_manager.go`

`SingleAgentManager` 提供了简化的单 Agent 管理功能。它是 SDK 的高层 API，封装了以下复杂流程：

1. 自动查询可用 Agent 并选择第一个
2. 自动初始化 OpenIM 客户端
3. 自动查找或创建匹配的 IM 会话
4. 提供消息发送、历史查询、事件订阅等简化接口

该 Manager 适用于 "一个用户对应一个 Agent" 的场景（如智能助手），调用方无需关心底层的 Agent 选择、IM 初始化和会话管理细节。

---

## 类型定义

### groupExtension

```go
type groupExtension struct {
    WuyingServerID string `json:"wuyingServerId"`
    SingleChat     bool   `json:"singleChat"`
}
```

| 字段 | 类型 | JSON Tag | 说明 |
|------|------|----------|------|
| WuyingServerID | string | wuyingServerId | 无影服务端 ID，用于关联 Agent |
| SingleChat | bool | singleChat | 是否为单聊会话（true 表示一对一单聊） |

**说明**: 内部结构体，用于解析 OpenIM 群组的 `Ex`（扩展字段）JSON。通过该扩展字段判断群组是否是为特定 Agent 创建的单聊会话。

---

### SingleAgentManager

```go
type SingleAgentManager struct {
    agentManager          *AgentManager  // 委托消息/历史/事件操作
    agent                 *model.Agent   // 选中的 Agent 元数据
    sessionGroupID        string         // 当前会话的 OpenIM 群组 ID
    sessionConversationID string         // 当前会话的 OpenIM 会话 ID
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| agentManager | *AgentManager | **委托对象**，负责实际的消息发送、历史查询、事件订阅等操作 |
| agent | *model.Agent | 选中的 Agent 元数据 |
| sessionGroupID | string | 当前会话的 OpenIM 群组 ID |
| sessionConversationID | string | 当前会话的 OpenIM 会话 ID（格式如 "sg_320038364"） |

**说明**: `SingleAgentManager` 是单 Agent 场景下的核心管理器，采用**委托模式**实现。内部持有 `AgentManager` 实例，所有操作（发送消息、获取历史、订阅事件）都委托给 `AgentManager`，并自动填充 `SessionID`。创建时会自动完成 Agent 选择、IM 初始化和会话匹配/创建。

---

## 函数说明

### BuildSingleAgentManager()

```go
func BuildSingleAgentManager(ctx context.Context, agentMgr *AgentManager, opts ...CallOption) (*SingleAgentManager, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| agentMgr | *AgentManager | AgentManager 实例，用于委托操作 |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *SingleAgentManager | 初始化完成的单 Agent 管理器；异步模式下返回 nil |
| error | 初始化失败时返回错误；异步模式或成功时返回 nil |

**功能描述**: 创建并初始化 `SingleAgentManager`。这是 Manager 的工厂函数，支持同步和异步两种模式。**采用委托模式**，内部持有 `AgentManager` 引用，所有操作委托给 `AgentManager`。

**同步模式关键流程**:

1. 保存传入的 `agentMgr` 引用（委托对象）
2. 查询 Agent 列表（获取前 100 个），选择第一个可用 Agent
3. 验证 Agent 是否有 `IMID`
4. 通过 Router 初始化 OpenIM 客户端（包含就绪状态等待）
5. 查找已有的匹配会话：
   - 获取所有会话列表
   - 收集会话的 GroupID 列表
   - 批量获取群组信息
   - 遍历群组，解析 `Ex` 扩展字段
   - 匹配条件：`ext.WuyingServerID == agent.IMID && ext.SingleChat == true`
6. 如果找到匹配会话，直接返回 Manager
7. 如果未找到，创建新会话：
   - 调用 `AgentService().CreateSession()` 创建
   - 服务端会自动发送欢迎消息（通过 `SendWelcomeMessage` 标志）

**异步模式关键流程**:

1. 如果 `opts` 中包含 `WithAsync(callback)`，则在后台 goroutine 执行上述流程
2. 完成后通过 `callback(mgr, err)` 返回结果
3. 方法立即返回 `(nil, nil)`

---

## 方法说明

### findMatchingSession()

```go
func (m *SingleAgentManager) findMatchingSession(ctx context.Context) (string, string, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |

**返回值**:

| 类型 | 说明 |
|------|------|
| string | 匹配的 GroupID（未找到则返回空字符串） |
| string | 匹配的 ConversationID（未找到则返回空字符串） |
| error | 查询失败时返回错误 |

**功能描述**: 扫描已有会话，查找与当前 Agent 匹配的单聊会话。匹配条件为群组的扩展字段中 `WuyingServerID` 等于 Agent 的 `IMID` 且 `SingleChat` 为 `true`。

**关键流程**:

1. 通过 `AgentService().ListSessions()` 获取会话列表
2. 收集所有非空的 `GroupID`
3. 通过 `AgentService().GetGroupInfo()` 批量获取群组信息
4. 构建 `groupID -> conversationID` 映射
5. 遍历群组，解析 `Ex` 字段为 `groupExtension`
6. 匹配 `ext.WuyingServerID == m.agent.IMID && ext.SingleChat`
7. 返回匹配的 `groupID` 和 `conversationID`

---

### GetSessionHistoryMessageList()

```go
func (m *SingleAgentManager) GetSessionHistoryMessageList(ctx context.Context, req *GetSessionHistoryRequest, opts ...CallOption) (*MessageList, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *GetSessionHistoryRequest | 查询请求（包含分页参数） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *MessageList | 消息列表（包含分页信息）；异步模式下返回 nil |
| error | 查询失败时返回错误；异步模式或成功时返回 nil |

**功能描述**: 获取当前会话的历史消息列表。**委托给 AgentManager**，自动填充 `ConversationID`。

**关键流程**:

1. 校验 `req` 不为 nil
2. 如果 `PageSize <= 0`，默认设置为 20
3. 提取异步回调（如果存在）
4. 设置 `req.SessionID = m.sessionConversationID`
5. 调用 `m.agentManager.GetSessionHistoryMessageList(ctx, req, opts...)` 委托执行

---

### SendTextMessage()

```go
func (m *SingleAgentManager) SendTextMessage(ctx context.Context, req *SendTextMessageRequest, opts ...CallOption) (*model.Message, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *SendTextMessageRequest | 发送请求（包含消息内容） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *model.Message | 发送成功的消息对象；异步模式下返回 nil |
| error | 发送失败时返回错误；异步模式或成功时返回 nil |

**功能描述**: 向当前会话发送文本消息。**委托给 AgentManager**，自动填充 `SessionID`。

**关键流程**:

1. 校验 `req` 不为 nil
2. 校验 `req.Content` 不为空
3. 提取异步回调（如果存在）
4. 设置 `req.SessionID = m.sessionGroupID`
5. 调用 `m.agentManager.SendTextMessage(ctx, req, opts...)` 委托执行

---

### SubscribeEvent()

```go
func (m *SingleAgentManager) SubscribeEvent(ctx context.Context, req *SubscribeEventRequest, callback model.EventCallback) (*model.EventHandle, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *SubscribeEventRequest | 订阅请求（包含事件类型列表）；为 nil 时订阅所有类型 |
| callback | model.EventCallback | 事件回调函数 |

**返回值**:

| 类型 | 说明 |
|------|------|
| *model.EventHandle | 事件句柄，可用于取消订阅 |
| error | 订阅失败时返回错误 |

**功能描述**: 订阅当前会话的事件。**委托给 AgentManager**，自动填充 `SessionID`。支持的事件类型：

- **EventTypeMessage**: 仅传递最终消息（非流式或流式完成后的完整消息），中间流式块会被过滤
- **EventTypeStreamMessage**: 实时传递增量流式消息块，每个块包含自上次以来的增量内容，最后一块 `Message.IsFinal = true`

**关键流程**:

1. 如果 `req` 为 nil，创建空请求（订阅所有类型）
2. 校验 `callback` 不为 nil
3. 设置 `req.SessionID = m.sessionGroupID`
4. 调用 `m.agentManager.SubscribeEvent(ctx, req, callback)` 委托执行
5. 将返回的取消订阅函数包装为 `model.EventHandle`

---

### DescribeCreditPackageAgents()

```go
func (m *SingleAgentManager) DescribeCreditPackageAgents(ctx context.Context, req *DescribeCreditPackageAgentsRequest, opts ...CallOption) ([]*model.CreditPackageAgent, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *DescribeCreditPackageAgentsRequest | 请求参数（可传 nil） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**请求参数字段**:

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| AgentType | string | 否 | Agent 类型过滤 |
| AgentIds | []string | 否 | Agent ID 列表过滤 |
| FillAgent | bool | 否 | 是否填充 Agent 详细信息 |

**返回值**:

| 类型 | 说明 |
|------|------|
| []*model.CreditPackageAgent | 绑定积分包的 Agent 列表；异步模式下返回 nil |
| error | 错误信息；异步模式或成功时返回 nil |

**功能描述**: 查询积分包绑定的 Agent 列表，支持按 AgentType、AgentIds 过滤。**委托给 AgentManager**，再由 AgentManager 委托给 CreditService 执行。

---

### DescribeCreditUsageInfo()

```go
func (m *SingleAgentManager) DescribeCreditUsageInfo(ctx context.Context, req *DescribeCreditUsageInfoRequest, opts ...CallOption) (*model.CreditUsageInfo, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *DescribeCreditUsageInfoRequest | 请求参数（可传 nil） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**请求参数字段**:

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| UsageType | string | 否 | 使用类型 |
| AgentIds | []string | 否 | Agent ID 列表，SDK 内部映射为 POP API 的 InstanceIds |
| FillAgent | bool | 否 | 是否填充 Agent 详细信息，SDK 内部映射为 POP API 的 FillInstance |

**返回值**:

| 类型 | 说明 |
|------|------|
| *model.CreditUsageInfo | 积分使用信息；异步模式下返回 nil |
| error | 错误信息；异步模式或成功时返回 nil |

**功能描述**: 查询积分使用信息，支持按 UsageType、AgentIds 等过滤。**委托给 AgentManager**，再由 AgentManager 委托给 CreditService 执行。Manager 层已移除 `InstanceIds` 和 `AgentType` 参数，SDK 内部自动完成参数映射。

---

### Agent()

```go
func (m *SingleAgentManager) Agent() *model.Agent
```

**返回值**:

| 类型 | 说明 |
|------|------|
| *model.Agent | 选中的 Agent 元数据 |

**功能描述**: 返回当前 Manager 关联的 Agent 对象。

---

### GroupID()

```go
func (m *SingleAgentManager) GroupID() string
```

**返回值**:

| 类型 | 说明 |
|------|------|
| string | OpenIM 群组 ID |

**功能描述**: 返回当前会话的 OpenIM 群组 ID。

---

### ConversationID()

```go
func (m *SingleAgentManager) ConversationID() string
```

**返回值**:

| 类型 | 说明 |
|------|------|
| string | OpenIM 会话 ID |

**功能描述**: 返回当前会话的 OpenIM 会话 ID（如 "sg_320038364"）。

---

## 伪代码示例

### 创建 SingleAgentManager（同步）

```
ctx = context.Background()
container = create_service_container()

mgr, err = manager.BuildSingleAgentManager(ctx, container)

if err != nil {
    print("初始化失败:", err)
    return
}

print("Manager 初始化完成")
print("Agent:", mgr.Agent().Name)
print("群组ID:", mgr.GroupID())
print("会话ID:", mgr.ConversationID())
```

### 创建 SingleAgentManager（异步）

```
ctx = context.Background()
container = create_service_container()

manager.BuildSingleAgentManager(ctx, container, manager.WithAsync(func(result interface{}, err error) {
    if err != nil {
        print("初始化失败:", err)
        return
    }
    
    mgr = result.(*manager.SingleAgentManager)
    print("Manager 初始化完成")
    print("Agent:", mgr.Agent().Name)
}))

print("初始化正在进行中...")
```

### 发送消息（同步）

```
req = &manager.SendTextMessageRequest{
    Content: "请总结一下今天的新闻",
}

msg, err = mgr.SendTextMessage(ctx, req)

if err != nil {
    print("发送失败:", err)
} else {
    print("消息已发送，ID:", msg.ID)
}
```

### 发送消息（异步）

```
req = &manager.SendTextMessageRequest{
    Content: "请总结一下今天的新闻",
}

mgr.SendTextMessage(ctx, req, manager.WithAsync(func(result interface{}, err error) {
    if err != nil {
        print("发送失败:", err)
        return
    }
    msg = result.(*model.Message)
    print("消息已发送，ID:", msg.ID)
}))
```

### 获取历史消息

```
req = &manager.GetSessionHistoryRequest{
    PageSize:      20,
    LastMessageID: "",  // 空表示从最新开始
}

list, err = mgr.GetSessionHistoryMessageList(ctx, req)

if err != nil {
    print("获取历史消息失败:", err)
} else {
    print("共", list.Total, "条消息")
    for msg in list.Messages {
        print("[", msg.Role, "]", msg.Sender, ":", msg.Content)
    }
    
    // 翻页
    if list.HasMore {
        req2 = &manager.GetSessionHistoryRequest{
            PageSize:      20,
            LastMessageID: list.LastMessageID,
        }
        list2, err2 = mgr.GetSessionHistoryMessageList(ctx, req2)
    }
}
```

### 订阅最终消息事件

```
handle, err = mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
    EventTypes: []model.EventType{model.EventTypeMessage},
}, func(event *model.Event) {
    if event.Type == model.EventTypeMessage {
        msg = event.Message
        print("[", msg.Role, "]", msg.Sender, ":", msg.Content)
    }
})

if err != nil {
    print("订阅失败:", err)
} else {
    print("已订阅消息事件")
}

// 取消订阅
handle.Unsubscribe()
```

### 订阅流式消息事件

```
handle, err = mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
    EventTypes: []model.EventType{model.EventTypeStreamMessage},
}, func(event *model.Event) {
    if event.Type == model.EventTypeStreamMessage {
        msg = event.Message
        if msg.IsFinal {
            print("\n[流式输出完成]")
        } else {
            print(msg.Content)  // 增量输出
        }
    }
})
```

### 完整使用流程

```
// 1. 创建容器
container = create_service_container()

// 2. 创建 Manager
mgr, err = manager.BuildSingleAgentManager(ctx, container)
if err != nil { ... }

// 3. 订阅事件（在发送消息前订阅，接收回复）
handle, _ = mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
    EventTypes: []model.EventType{
        model.EventTypeMessage,       // 最终消息
        model.EventTypeStreamMessage, // 流式消息
    },
}, func(event *model.Event) {
    handle_event(event)
})

// 4. 查看历史消息
history, _ = mgr.GetSessionHistoryMessageList(ctx, &manager.GetSessionHistoryRequest{
    PageSize: 20,
})

// 5. 发送消息
mgr.SendTextMessage(ctx, &manager.SendTextMessageRequest{
    Content: "你好！",
})

// 6. 事件回调中接收 Agent 回复
// (异步接收，无需额外操作)

// 7. 清理
handle.Unsubscribe()
```

---

## 注意事项

1. **委托模式**: SingleAgentManager 内部持有 AgentManager 引用，所有方法（`SendTextMessage`、`GetSessionHistoryMessageList`、`SubscribeEvent` 等）都委托给 AgentManager，自动填充 `SessionID`
2. **自动 Agent 选择**: Manager 自动选择 Agent 列表中的第一个。如果需要指定 Agent，需要在创建容器前进行配置
3. **IM 初始化**: 内部通过 OpenIMRoutes 初始化 IM，包含等待 IM 就绪的逻辑
4. **会话复用**: 通过 `findMatchingSession` 查找已有会话，避免重复创建。匹配依据是群组扩展字段中的 `WuyingServerID` 和 `SingleChat`
5. **欢迎消息**: 创建新会话时，服务端通过 `SendWelcomeMessage` 标志自动发送欢迎消息，Manager 本身不发送
6. **参数校验**: `SendTextMessage` 和 `GetSessionHistoryMessageList` 都会校验 `req` 不为 nil；`SendTextMessage` 还校验 `Content` 不为空
7. **默认 PageSize**: `GetSessionHistoryMessageList` 中 `PageSize <= 0` 时默认使用 20
8. **异步回调线程安全**: 异步回调在独立 goroutine 中执行，业务层需要注意线程安全
9. **事件过滤**: `EventTypeMessage` 会自动过滤流式中间块，仅传递最终消息；`EventTypeStreamMessage` 传递所有增量块
10. **服务委托**: Manager 本身不直接调用 OpenIM 或业务 API，而是通过 `agentManager` 委托给 AgentManager，再由 AgentManager 委托给服务层
11. **资源管理**: Manager 没有显式的 `Close` 方法，资源释放通过关闭底层的 `container` 实现
12. **新增方法**: 新增 `SendTextMessageWithSync`、`SendImageMessage`、`SendFileMessage`、`SendMergerMessage`、`SendCompositeMessage` 方法，均委托给 AgentManager 执行
