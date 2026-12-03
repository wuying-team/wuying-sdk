# EventRoutes 逻辑文档

## 文件概述

`event_routes.go` 实现了事件订阅相关的路由方法。**从 v1.0.0 开始，EventRoutes 已重构为 EventCenter 的 Facade 层**，将实际的事件订阅委托给全局事件中心（EventCenter）处理，保持向后兼容性。

**文件路径**: `internal/router/event_routes.go`

## 架构变更 (2026-04-17)

### 变更背景

**旧架构问题**：
- 每次调用 `SubscribeEvent` 都会在 OpenIM listener 中添加新的 handler
- n 次订阅 = 2n 个 handler（在线 + 离线）
- 后一次订阅会覆盖前一次订阅的回调
- 无法真正实现 Unsubscribe

**新架构**：
```
订阅来源 → EventRoutes (Facade) → EventCenter → OpenIM Adapter (唯一handler)
                                    ↓
                            Filter链 → Dispatcher → 回调
```

### 架构优势

| 特性 | 旧架构 | 新架构 |
|------|--------|--------|
| 底层 handler 数量 | n次订阅 = 2n个handler | 无论多少订阅，只有1个handler |
| 多订阅支持 | 后一个覆盖前一个 | 所有订阅独立工作 |
| Unsubscribe | 空操作 | 真正移除订阅 |
| 过滤能力 | 仅Session/ContentType | 7种内置Filter + 自定义 |
| 扩展性 | 难以扩展新事件类型 | 只需添加新Adapter |

## 依赖导入

```go
import (
    "log/slog"

    "github.com/aliyun/wuying-sdk-go/internal/interfaces"
    "github.com/aliyun/wuying-sdk-go/model"
)
```

## 方法签名和说明

### SubscribeEvent

```go
func (r *EventRoutes) SubscribeEvent(
    sessionID string,
    eventTypes []model.EventType,
    cb func(eventType model.EventType, payload interface{}),
) func()
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `sessionID string` — 会话 ID（对应 OpenIM 的 GroupID）<br>`eventTypes []model.EventType` — 感兴趣的事件类型列表<br>`cb func(eventType model.EventType, payload interface{})` — 事件回调函数 |
| **返回值** | `func()` — 取消订阅函数（调用后真正移除订阅） |
| **功能描述** | 订阅指定会话的消息事件。**内部委托给 EventCenter 处理**，保持向后兼容 |

#### 处理流程（新架构）

1. **创建回调包装器**：将 EventCenter 的 `*model.Event` 格式转换为旧的 `(eventType, payload)` 格式
2. **调用 EventCenter.Subscribe**：传入 SessionID 和 EventType 过滤选项
3. **EventCenter 自动启动**：首次订阅时自动启动 OpenIM Adapter
4. **返回 SubscriptionHandle**：包装为 `func()` 保持兼容

#### 回调适配

```go
// 包装回调以匹配 EventCenter 的事件格式
wrapperCallback := func(event *model.Event) {
    if cb != nil {
        cb(event.Type, event.RawPayload)
    }
}

// 通过 EventCenter 订阅
handle, err := r.container.EventCenter().Subscribe(
    model.WithCallback(wrapperCallback),
    model.WithSessionIDs(sessionID),
    model.WithEventTypes(eventTypes...),
)
```

### 取消订阅函数

```go
func()
```

返回的函数用于取消订阅。**新架构中，这会真正从 EventCenter 的订阅列表中移除该订阅**。

## 回调数据流（新架构）

```
OpenIM SDK 收到新消息
    ↓
OpenIM Adapter (唯一handler，只注册一次)
    ↓
解析JSON → 构造 model.Event
    ↓
EventCenter.Publish(event)
    ↓
遍历所有订阅
    ↓
对每个订阅:
    ├─ 执行 Filter 链 (AND关系)
    │   ├─ SessionFilter
    │   ├─ EventTypeFilter
    │   └─ 其他Filter...
    │
    ├─ 全部Match → 调用 sub.Callback(event)
    │                 ↓
    │           wrapperCallback
    │                 ↓
    │           cb(eventType, payload)
    │
    └─ 任一Fail → Skip
```

## 注意事项

1. **Facade 模式**: EventRoutes 现在是 EventCenter 的外观层，不直接处理消息，只负责适配和转发

2. **延迟加载**: 底层 OpenIM listener 在第一次订阅时才注册，不是 Container 创建时就注册

3. **只注册一次**: 使用 `adaptersStarted` 原子标志确保无论订阅多少次，OpenIM listener 只注册一次

4. **真正的 Unsubscribe**: 调用返回的取消函数会从 EventCenter 的订阅列表中移除该订阅

5. **向后兼容**: 对外接口签名完全不变，用户代码无需任何修改

6. **事件过滤**: 路由层不再做过滤，所有过滤逻辑在 EventCenter 的 Filter 链中处理

7. **线程安全**: EventCenter 使用 `sync.RWMutex` 保护订阅列表，支持并发订阅和事件分发

## 高级用法

虽然 EventRoutes 保持简单接口，但可以直接使用 EventCenter 获得更强大的过滤能力：

```go
// 使用 EventCenter 的高级订阅
handle, err := container.EventCenter().Subscribe(
    model.WithCallback(func(event *model.Event) {
        // 处理事件
    }),
    model.WithSessionIDs(sessionID),
    model.WithEventTypes(model.EventTypeMessage),
    model.WithSenderPattern("assistant*"),        // 发送者模式匹配
    model.WithContentKeywords("错误", "失败"),     // 内容关键字
    model.WithCustomFilter(func(event *model.Event) bool {
        // 自定义过滤逻辑
        return event.Message != nil && 
               event.Message.Role == model.MessageRoleAssistant
    }),
    model.WithAsync(true),  // 异步分发
)
```

## 相关文档

- [EventCenter 架构文档](../eventcenter/event_center.md)
- EventAdapter 文档：`../eventcenter/adapters.md`（历史文件未入库）
- Filter 系统文档：`../eventcenter/filters.md`（历史文件未入库）
- [OpenIM Listener 文档](../integrate/openim/listener.md)

## 更新日志

| 日期 | 变更说明 |
|------|----------|
| 2026-04-17 | **重构为 EventCenter Facade**：底层委托给全局事件中心，支持多订阅、真正Unsubscribe、灵活过滤 |
| 2026-04-13 | 初始版本：直接注册 OpenIM listener，存在多订阅覆盖问题 |
