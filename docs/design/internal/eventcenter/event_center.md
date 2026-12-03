# EventCenter 全局事件中心

## 文件概述

`event_center.go` 实现了全局事件中心（EventCenter），采用发布-订阅（Pub-Sub）模式统一管理所有事件订阅。通过 Adapter 机制，底层只注册一次回调，所有事件通过 EventCenter 分发到匹配的订阅。

**文件路径**: `internal/eventcenter/event_center.go`

## 架构设计

### 设计动机

**解决的问题**：
1. **多订阅者膨胀**：旧架构每次订阅都在 OpenIM listener 中添加 handler，n次订阅 = 2n个handler
2. **订阅覆盖**：后一次订阅会覆盖前一次订阅的回调
3. **无法取消**：Unsubscribe 是空操作，无法真正移除订阅
4. **扩展性差**：新增事件类型需要在多层修改代码

### 架构模式

```
┌─────────────────────────────────────────────────────────┐
│                    订阅来源 (Sources)                      │
│   SingleAgentManager / AgentManager / 未来其他Manager      │
└───────────────────────┬─────────────────────────────────┘
                        │ Subscribe(opts) → SubscriptionHandle
                        ▼
┌─────────────────────────────────────────────────────────┐
│                   事件中心 (EventCenter)                   │
│  ┌───────────────────────────────────────────────────┐  │
│  │              Subscription Registry                  │  │
│  │  维护所有订阅 + 过滤规则 + 匹配引擎                   │  │
│  └───────────────────────────────────────────────────┘  │
│  ┌───────────────────────────────────────────────────┐  │
│  │              Dispatcher (并发/超时/异常隔离)          │  │
│  │  匹配订阅 → 执行过滤 → 超时保护 → 投递事件            │  │
│  └───────────────────────────────────────────────────┘  │
└───────────────────────┬─────────────────────────────────┘
                        │ Publish(rawEvent)
                        ▼
┌─────────────────────────────────────────────────────────┐
│              底层订阅回调能力 (Adapters)                   │
│  ┌──────────────── ┌──────────────── ┌──────────────┐ │
│  │ OpenIM Adapter │ │ Future: WS     │ │ Future: gRPC │ │
│  │ (消息事件)      │ │ Adapter        │ │ Adapter      │ │
│  │ [Panic Recovery]│ │                │ │              │ │
│  └──────────────── └────────────────┘ ──────────────┘ │
└─────────────────────────────────────────────────────────┘
```

### 关键设计原则

1. **底层只注册一个handler**：EventCenter 向 OpenIM 只注册一次回调，所有事件通过这个入口进入
2. **过滤完全在EventCenter**：底层 Adapter 只负责解析原始数据并发布统一格式的 Event
3. **订阅来源无感知**：上层只需调用 Subscribe，不需要关心底层是什么 IM
4. **延迟加载**：第一次订阅时才启动 Adapter，避免不必要的资源占用
5. **统一架构**：所有事件（消息、连接、生命周期、同步、状态）都通过 EventCenter 管理，不再使用旧的回调 API
6. **可靠性优先**：异常隔离、超时保护、并发分发，确保单个订阅者不影响整体系统
7. **Client 封装访问**：EventCenter 不再直接对外暴露，统一通过 `Client.SubscribeEvent()` 和 `Client.ListSubscriptions()` 封装访问
8. **事件时序修复**：新增 `onClientCreated` 机制，确保在 init 后 login 前绑定监听器，避免事件丢失

## 核心结构

### EventCenterImpl

```go
type EventCenterImpl struct {
    mu              sync.RWMutex          // 读写锁，保护订阅列表
    subscriptions   map[string]*Subscription  // 订阅注册表
    dispatcher      *Dispatcher           // 事件分发器
    adapters        []interfaces.EventAdapter  // 事件适配器列表
    adaptersStarted atomic.Bool           // Adapter启动标志（原子操作）
    container       interfaces.Container  // 服务容器
    logger          *slog.Logger          // 日志
}
```

### 线程安全设计

```
EventCenter 的并发模型:
  
  发布路径 (Publish):
    RLock → 遍历订阅副本 → 释放锁 → 并发分发
    (锁持有时间短，每个订阅独立 goroutine)
  
  订阅路径 (Subscribe):
    Lock → 添加订阅 → 释放锁
    (订阅是低频操作，可接受写锁)
  
  取消路径 (Unsubscribe):
    Lock → 标记删除 → 释放锁
    (直接从 map 删除，GC 自动回收)
```

### 可靠性设计

```
EventCenter 的可靠性保障:

  1. 异常隔离 (Panic Recovery):
     ├─ OpenIM Adapter 层：所有 11 个 handler 都有 defer recover()
     ├─ Filter 链层：CustomFilter panic 时返回 true（允许事件通过）
     └─ Callback 层：safeDispatch 中 recover，记录详细日志

  2. 超时保护 (Timeout Protection):
     ├─ 默认超时：30 秒（可配置）
     ├─ 实现方式：context.WithTimeout + goroutine
     ├─ 超时行为：记录日志并继续，不阻塞其他订阅者
     └─ 异步模式：fire-and-forget，不受超时影响

  3. 慢订阅者隔离 (Slow Subscriber Isolation):
     ├─ 并发分发：每个订阅独立 goroutine 执行
     ├─ 互不阻塞：慢订阅者不影响其他订阅者
     └─ 性能提升：10 个订阅从 10ms 降至 ~1ms

  4. Token 刷新异步化 (Async Token Refresh):
     ├─ handleTokenExpired 立即返回
     ├─ 后台 goroutine 执行刷新
     └─ sync.Once 防止重复刷新
```

## 方法说明

### Subscribe

```go
func (ec *EventCenterImpl) Subscribe(opts ...model.SubscriptionOption) (*model.SubscriptionHandle, error)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `opts ...model.SubscriptionOption` — 订阅配置选项（必须包含 WithCallback） |
| **返回值** | `*model.SubscriptionHandle` — 订阅句柄，用于取消订阅<br>`error` — 错误信息 |
| **功能描述** | 创建新的事件订阅。**首次调用时自动启动底层 Adapter** |

#### 使用示例

```go
handle, err := eventCenter.Subscribe(
    model.WithCallback(func(event *model.Event) {
        fmt.Printf("Received event: %s\n", event.Type)
    }),
    model.WithSessionIDs(sessionID),
    model.WithEventTypes(model.EventTypeMessage),
)
```

#### 处理流程

1. 调用 `NewSubscription()` 创建 Subscription 对象
2. 获取写锁，将订阅添加到 `subscriptions` map
3. 检查 `adaptersStarted` 标志：
   - **false（首次）**：调用 `startAdapters()` 启动所有 Adapter
   - **true（已启动）**：跳过
4. 返回 `SubscriptionHandle`

### SubscribeWithCallback

```go
func (ec *EventCenterImpl) SubscribeWithCallback(callback func(event *model.Event), opts ...model.SubscriptionOption) (*model.SubscriptionHandle, error)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `callback func(event *model.Event)` — 事件回调函数（显式传递）<br>`opts ...model.SubscriptionOption` — 订阅配置选项 |
| **返回值** | `*model.SubscriptionHandle` — 订阅句柄<br>`error` — 错误信息 |
| **功能描述** | 与 Subscribe 相同，但 callback 作为第一个参数显式传递 |

### Unsubscribe

```go
func (ec *EventCenterImpl) Unsubscribe(handleID string) error
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `handleID string` — 订阅 ID |
| **返回值** | `error` — 错误信息（订阅不存在时返回错误） |
| **功能描述** | 取消指定订阅，从 `subscriptions` map 中移除 |

### Publish

```go
func (ec *EventCenterImpl) Publish(event *model.Event)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `event *model.Event` — 要发布的事件 |
| **返回值** | 无 |
| **功能描述** | 将事件**并发**分发到所有匹配的订阅（由 Adapter 调用） |

#### 处理流程

1. 获取读锁，复制订阅列表（避免遍历时修改）
2. 释放读锁
3. **并发遍历所有订阅**，每个订阅启动独立 goroutine
4. 每个 goroutine 调用 `dispatcher.Dispatch()`
5. Dispatcher 执行 Filter 链（含 panic recovery），匹配成功则调用回调
6. 同步回调受超时保护（默认 30s），异步回调 fire-and-forget

### ListSubscriptions

```go
func (ec *EventCenterImpl) ListSubscriptions() []model.SubscriptionInfo
```

| 项目 | 说明 |
|------|------|
| **返回值** | `[]model.SubscriptionInfo` — 所有活跃订阅的信息列表 |
| **功能描述** | 查询当前所有订阅的状态 |

## 数据流图

### 订阅流程

```
SingleAgentManager.SubscribeEvent()
    ↓
EventRoutes.SubscribeEvent()  [Facade层]
    ↓
EventCenter.Subscribe(
    WithCallback(...),
    WithSessionIDs(sessionID),
    WithEventTypes(...)
)
    ↓
1. NewSubscription() → 创建Subscription（含Filter链）
2. Lock → subscriptions[sub.ID] = sub → Unlock
3. 检查 adaptersStarted:
   ├─ false: startAdapters()
   │         ├─ 创建 OpenIMEventAdapter
   │         ├─ adapter.Start(ctx, Publish)
   │         │   └─ 注册唯一 OpenIM listener（含 panic recovery）
   │         └─ adaptersStarted = true
   │
   └─ true: 跳过
4. 返回 SubscriptionHandle
```

### 事件分发流程（优化后）

```
OpenIM SDK收到消息
    ↓
OnRecvNewMessage(rawJSON)
    ↓
[panic recovery wrapper]
    ↓
OpenIMAdapter（唯一handler）:
    1. 解析 JSON → map[string]interface{}
    2. 构造 model.Event {
         Type: EventTypeMessage
         Source: EventSourceOpenIM
         SessionID: msg["groupID"]
         Metadata: {
           "sender": msg["senderNickname"],
           "content_type": msg["contentType"],
           "content": textElem["content"]
         }
         Message: parsed Message
       }
    3. publishFn(event)
    ↓
EventCenter.Publish(event):
    1. RLock → 复制订阅列表 → RUnlock
    2. 并发遍历订阅（每个订阅独立 goroutine）:
       ┌─────────────────────────────────────────────┐
       │ go func(sub) {                              │
       │   dispatcher.Dispatch(sub, event)           │
       │ }                                           │
       └─────────────────────────────────────────────┘
    ↓（并行执行）
Dispatcher.Dispatch(sub, event):
    1. 执行 Filter 链（含 panic recovery）
       ├─ safeMatch(filter, event)
       │   ├─ 正常：filter.Match(event)
       │   └─ Panic：记录日志，返回 true（允许通过）
       │
       └─ 任一 Filter 失败 → return (skip)
    
    2. 确定超时时间:
       timeout = sub.CallbackTimeout (默认 30s)
    
    3. 分发模式:
       ├─ Async=true:  dispatchWithTimeout (fire-and-forget)
       └─ Async=false: dispatchWithTimeout (等待完成或超时)
    
    4. dispatchWithTimeout:
       ├─ 创建 context.WithTimeout(timeout)
       ├─ 启动 goroutine 执行 safeDispatch
       ├─ select { done / ctx.Done() }
       └─ 超时：记录 WARN 日志，继续其他订阅
    
    5. safeDispatch:
       ├─ defer recover() [含详细日志：event_type, source, session_id]
       └─ sub.Callback(event)
    ↓
sub.Callback(event)  [用户代码，安全执行]
```

### Token 刷新流程（异步化）

```
OpenIM SDK 检测到 Token 过期
    ↓
handleTokenExpired() [SDK 回调线程]
    ↓
[panic recovery wrapper]
    ↓
go doTokenRefresh()  [立即返回，不阻塞 SDK 线程]
    ↓
[后台 goroutine]
    ↓
sync.Once.Do(func() {
    doRefreshAndPublish()
})
    ↓
1. container.RefreshIMToken(ctx)  [可能耗时数秒]
2. 刷新成功/失败
3. 发布 token_expired 事件
4. 重置 sync.Once（允许下次过期时重新刷新）
```

## Adapter 启动机制

### 延迟加载

```go
func (ec *EventCenterImpl) startAdapters() error {
    // 使用 atomic.Swap 确保只启动一次
    if ec.adaptersStarted.Swap(true) {
        return nil // Already started
    }

    // 创建 OpenIM adapter
    openimAdapter, err := NewOpenIMEventAdapter(ec.container, ec.logger)
    if err != nil {
        return err
    }

    // 启动 adapter（注册唯一 listener）
    ctx := context.Background()
    if err := openimAdapter.Start(ctx, ec.Publish); err != nil {
        ec.adaptersStarted.Store(false)  // 失败时回滚
        return err
    }

    ec.adapters = append(ec.adapters, openimAdapter)
    ec.logger.Info("event adapters started")
    return nil
}
```

### 错误回滚

如果 Adapter 启动失败：
1. 重置 `adaptersStarted` 标志
2. 从 `subscriptions` map 中删除刚添加的订阅
3. 返回错误给调用者

## 可靠性特性详解

### 1. 异常隔离（Panic Recovery）

EventCenter 在三个层次提供 panic 恢复：

#### Adapter 层

所有 11 个 OpenIM handler 都有 `defer recover()`：

```go
func (a *OpenIMEventAdapter) handleMessage(msgJSON string) {
    defer func() {
        if r := recover(); r != nil {
            a.logger.Error("OpenIM handler panic",
                "handler", "handleMessage",
                "error", r,
                "stack", string(debug.Stack()),
            )
        }
    }()
    // ... handler 逻辑
}
```

**保护的 handler 列表**：
- `handleMessage` - 消息处理
- `handleConnecting` - 连接中
- `handleConnected` - 连接成功
- `handleConnectFailed` - 连接失败
- `handleTokenExpired` - Token 过期
- `handleKickedOffline` - 被踢下线
- `handleSyncStart` - 同步开始
- `handleSyncFinish` - 同步完成
- `handleSyncFailed` - 同步失败
- `handleSyncProgress` - 同步进度
- `handleUserStatusChanged` - 用户状态变化

#### Filter 链层

CustomFilter 执行用户提供的过滤函数，可能 panic：

```go
func (d *Dispatcher) safeMatch(filter Filter, event *model.Event) (matched bool) {
    defer func() {
        if r := recover(); r != nil {
            d.logger.Warn("filter match panic, allowing event to pass",
                "filter_type", getFilterTypeName(filter),
                "error", r,
            )
            matched = true // Panic 时允许事件通过
        }
    }()
    return filter.Match(event)
}
```

**设计决策**：Filter panic 时返回 `true`，确保重要事件不会被丢弃。

#### Callback 层

用户回调可能 panic，需要恢复并记录详细上下文：

```go
func (d *Dispatcher) safeDispatch(sub *Subscription, event *model.Event) {
    defer func() {
        if r := recover(); r != nil {
            d.logger.Error("event callback panic",
                "subscription_id", sub.ID,
                "event_type", event.Type,
                "event_source", event.Source,
                "session_id", event.SessionID,
                "error", r,
                "stack", string(debug.Stack()),
            )
        }
    }()
    // ... 调用回调
}
```

### 2. 超时保护（Timeout Protection）

#### 配置方式

```go
// 使用默认超时（30s）
eventCenter.Subscribe(
    model.WithCallback(myCallback),
)

// 自定义超时
eventCenter.Subscribe(
    model.WithCallback(myCallback),
    model.WithCallbackTimeout(5*time.Second),
)

// 禁用超时（不推荐）
eventCenter.Subscribe(
    model.WithCallback(myCallback),
    model.WithCallbackTimeout(-1),
)
```

#### 实现机制

使用 `context.WithTimeout` + goroutine 包装：

```go
func (d *Dispatcher) dispatchWithTimeout(sub *Subscription, event *model.Event, timeout time.Duration) {
    // 负值超时 = 禁用超时
    if timeout < 0 {
        d.safeDispatch(sub, event)
        return
    }

    ctx, cancel := context.WithTimeout(context.Background(), timeout)
    defer cancel()

    done := make(chan struct{}, 1)
    go func() {
        d.safeDispatch(sub, event)
        select {
        case done <- struct{}{}:
        default:
        }
    }()

    select {
    case <-done:
        // 正常完成
    case <-ctx.Done():
        // 超时
        d.logger.Warn("event callback timeout",
            "subscription_id", sub.ID,
            "event_type", event.Type,
            "timeout", timeout,
        )
    }
}
```

**重要说明**：
- Go 无法强制终止 goroutine，超时只是**通知机制**
- 回调函数需要自行检查 `context.Done()` 来响应取消
- 对于不响应 context 的回调（如阻塞的网络调用），goroutine 会在回调完成后自然退出
- 超时后 dispatcher 不再等待，直接返回，**不会阻塞其他订阅者**

#### 超时常量

```go
const DefaultCallbackTimeout = 30 * time.Second
```

### 3. 慢订阅者隔离（Slow Subscriber Isolation）

#### 并发分发

`Publish` 方法改为并发执行所有订阅：

```go
func (ec *EventCenterImpl) Publish(event *model.Event) {
    if event == nil {
        return
    }

    ec.mu.RLock()
    subs := make([]*Subscription, 0, len(ec.subscriptions))
    for _, sub := range ec.subscriptions {
        subs = append(subs, sub)
    }
    ec.mu.RUnlock()

    // 并发分发到所有订阅
    for _, sub := range subs {
        go func(s *Subscription) {
            ec.dispatcher.Dispatch(s, event)
        }(sub)
    }
}
```

#### 性能对比

| 场景 | 优化前（顺序） | 优化后（并发） | 提升 |
|------|----------------|----------------|------|
| 10 个同步订阅者（各 1ms） | 10ms | ~1ms | **~10x** |
| 1 个慢（1s）+ 9 个快（1ms） | 1009ms | ~1s | **阻塞消除** |
| 100 个同步订阅者（各 1ms） | 100ms | ~1ms | **~100x** |

#### 注意事项

- **执行顺序不保证**：同步订阅者不再保证执行顺序（从顺序改为并发）
- **需要顺序时**：使用同一个回调函数处理多个事件类型
- **Goroutine 开销**：现代 Go runtime 中，goroutine 初始栈仅 2KB，几百个 goroutine 完全可接受

### 4. Token 刷新异步化（Async Token Refresh）

#### 问题

旧实现中，`handleTokenExpired` 同步调用 `RefreshIMToken`，可能阻塞 OpenIM SDK 的事件处理线程数秒。

#### 解决方案

```go
func (a *OpenIMEventAdapter) handleTokenExpired() {
    defer func() {
        if r := recover(); r != nil {
            a.logger.Error("OpenIM handler panic",
                "handler", "handleTokenExpired",
                "error", r,
            )
        }
    }()

    // 异步执行，不阻塞 SDK 事件队列
    go a.doTokenRefresh()
}

func (a *OpenIMEventAdapter) doTokenRefresh() {
    // 使用 sync.Once 防止同一过期周期内重复刷新
    a.refreshOnce.Do(func() {
        a.doRefreshAndPublish()
    })
}

func (a *OpenIMEventAdapter) doRefreshAndPublish() {
    defer func() {
        // 重置 once，允许下次过期时重新刷新
        a.refreshOnce = sync.Once{}
    }()

    // 执行刷新
    refreshed := true
    var refreshErr error
    if err := a.container.RefreshIMToken(a.ctx); err != nil {
        refreshed = false
        refreshErr = err
    }

    // 发布结果事件
    event := &model.Event{
        Type:      model.EventTypeTokenExpired,
        Source:    model.EventSourceOpenIM,
        Timestamp: time.Now(),
        TokenExpired: &model.TokenExpiredEvent{
            Refreshed: refreshed,
        },
    }
    if refreshErr != nil {
        event.TokenExpired.Error = refreshErr.Error()
    }
    a.publishFn(event)
}
```

#### 并发安全

- `sync.Once` 确保同一轮过期只触发一次刷新
- OpenIM SDK 可能在短时间内连续多次调用 `handleTokenExpired`（内部重试机制）
- 刷新完成后重置 `sync.Once`，允许下次过期时重新使用

## 支持的事件类型

EventCenter 统一管理所有事件，包括消息事件、连接事件、生命周期事件、会话同步事件和 Agent 状态事件。

### 消息事件

| 事件类型 | 说明 | Payload |
|---------|------|---------|
| `message` | 普通消息或最终消息 | `Event.Message` |
| `stream_message` | 流式消息增量 | `Event.Message.StreamTextElem` |

### 连接事件

| 事件类型 | 说明 | Payload |
|---------|------|---------|
| `connecting` | 连接中 | - |
| `connected` | 连接成功 | - |
| `connect_failed` | 连接失败 | `Event.ConnectionFailed` (Code, Message) |

### 生命周期事件

| 事件类型 | 说明 | Payload |
|---------|------|---------|
| `token_expired` | Token 过期（SDK 自动刷新） | `Event.TokenExpired` (Refreshed, Error) |
| `kicked_offline` | 被踢下线 | - |

### 会话同步事件

| 事件类型 | 说明 | Payload |
|---------|------|---------|
| `session_start` | 会话同步开始 | `Event.SessionEvent` |
| `session_finish` | 会话同步完成 | `Event.SessionEvent` |
| `session_failed` | 会话同步失败 | `Event.SessionEvent` |
| `sync_progress` | 会话同步进度 (0-100) | `Event.SyncProgress` |

### Agent 状态事件

| 事件类型 | 说明 | Payload |
|---------|------|---------|
| `agent_status` | Agent 在线状态变更 | `Event.AgentStatus` (AgentID, Online) |

## Token 自动刷新机制

当 SDK 收到 Token 过期事件时，会自动执行以下流程：

1. **异步刷新**：`handleTokenExpired` 立即返回，后台 goroutine 调用 `RefreshIMToken()`
2. **重新登录**：使用新 Token 重新登录 OpenIM
3. **等待同步**：等待会话同步完成
4. **发布事件**：发布 `token_expired` 事件，包含刷新结果

### 订阅 Token 过期事件

用户可以通过订阅 `token_expired` 事件获取刷新状态：

```go
eventCenter.Subscribe(
    model.WithEventTypes(model.EventTypeTokenExpired),
    model.WithCallback(func(event *model.Event) {
        if event.TokenExpired.Refreshed {
            log.Println("Token auto-refreshed successfully")
        } else {
            log.Printf("Token refresh failed: %s", event.TokenExpired.Error)
            // 需要手动处理刷新失败
        }
    }),
)
```

## 错误处理

| 场景 | 处理方式 |
|------|----------|
| Filter 匹配失败 | 静默跳过，不产生日志 |
| CustomFilter panic | recover 后返回 true（允许事件通过），记录 WARN 日志 |
| Callback panic | recover 后记录 ERROR 日志（含详细上下文），不影响其他订阅 |
| Adapter handler panic | recover 后记录 ERROR 日志，不影响 SDK 事件队列 |
| Callback 超时 | 记录 WARN 日志并继续，不阻塞其他订阅者（goroutine 继续运行） |
| Adapter 启动失败 | 返回 error 给 Subscribe 调用者，回滚订阅 |
| Event 解析失败 | debug 级别日志，跳过该事件 |
| 订阅不存在 | Unsubscribe 返回 error |

## 注意事项

1. **首次订阅延迟**：第一次调用 Subscribe 时会启动 Adapter，可能增加少量延迟（通常 < 10ms）

2. **Adapter 只启动一次**：使用 `atomic.Bool` 确保并发安全，多次调用不会重复启动

3. **订阅列表复制**：Publish 时复制订阅列表，避免遍历时并发修改

4. **Async 模式**：如果订阅设置了 Async=true，回调在独立 goroutine 中执行（fire-and-forget）

5. **Panic 恢复**：三层 panic recovery（Adapter、Filter、Callback），确保异常不影响整体系统

6. **超时保护**：同步回调默认 30s 超时，可通过 `WithCallbackTimeout` 自定义

7. **并发分发**：同步订阅者不再保证执行顺序，每个订阅独立 goroutine

8. **内存管理**：Unsubscribe 时订阅从 map 中删除，GC 会自动回收

9. **Token 刷新异步化**：`handleTokenExpired` 立即返回，不阻塞 SDK 事件队列

## 相关文档

以下四份历史参考未入库，保留名称供查阅旧记录：
- EventAdapter 接口：`adapters.md`
- Filter 系统：`filters.md`
- Subscription 管理：`subscription.md`
- Dispatcher 分发器：`dispatcher.md`
- [EventRoutes Facade](../router/event_routes.md)

## 更新日志

| 日期 | 变更说明 |
|------|----------|
| 2026-04-19 | **v2.2**：API 封装 - EventCenter 不再直接对外暴露，统一通过 `Client.SubscribeEvent()` 和 `Client.ListSubscriptions()` 封装访问；新增 `onClientCreated` 机制修复事件时序问题 |
| 2026-04-17 | **v2.1**：可靠性优化 - 并发分发（消除慢订阅者阻塞）、超时保护（默认 30s）、三层 panic recovery（Adapter/Filter/Callback）、Token 刷新异步化 |
| 2026-04-17 | **v2.0**：统一所有事件到 EventCenter；移除废弃的 AddOnRecvNewMessage API；OpenIMEventAdapter 直接调用内部方法；新增 6 个事件类型和 Token 自动刷新机制 |
| 2026-04-17 | **v1.0**：初始版本，实现全局事件中心，解决多订阅冲突问题 |
