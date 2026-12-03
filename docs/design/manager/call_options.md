# Manager Call Options 模块文档

## 文件概述

**对应源文件**: `/Users/zhaowenqiang/AI/wuying-sdk/wuying-sdk-go/manager/call_options.go`

`call_options.go` 实现了 SDK 中 API 调用的可选配置机制。采用了 Go 中常见的 "Functional Options" 模式，允许调用方在调用 API 时通过可选参数配置调用行为。

当前支持的配置项：
- **异步模式**: 通过 `WithAsync` 配置回调函数，使 API 调用在后台执行，完成后通过回调通知结果
- **安全异步执行**: 通过 `safeGo` 辅助函数，在 goroutine 中执行并自动恢复 panic

该模块设计简洁，但可以轻松扩展以支持更多调用选项（如超时设置、重试策略等）。

---

## 类型定义

### CallOption

```go
type CallOption func(*callOptions)
```

| 字段 | 类型 | 说明 |
|------|------|------|
| (底层类型) | func(*callOptions) | 函数类型，接收 callOptions 指针并修改其配置 |

**说明**: `CallOption` 是一个函数类型，是 Functional Options 模式的核心。每个选项函数接收一个 `callOptions` 指针并修改其配置。调用方通过组合多个 `CallOption` 来配置单次 API 调用。

---

### callOptions

```go
type callOptions struct {
    asyncCallback func(result interface{}, err error)
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| asyncCallback | func(result interface{}, err error) | 异步回调函数。操作完成后调用，`result` 为操作结果（具体类型取决于 API），`err` 为错误信息 |

**说明**: 内部结构体，存储单次 API 调用的所有配置选项。该类型不对外导出（小写开头），外部只能通过 `CallOption` 函数来修改。

---

## 函数说明

### WithAsync()

```go
func WithAsync(callback func(result interface{}, err error)) CallOption
```

| 参数 | 类型 | 说明 |
|------|------|------|
| callback | func(result interface{}, err error) | 异步回调函数。操作完成后在 goroutine 中调用 |

**返回值**:

| 类型 | 说明 |
|------|------|
| CallOption | 配置了异步回调的选项函数 |

**功能描述**: 启用异步模式。调用 API 时传入此选项，API 调用将在后台 goroutine 中执行，完成后通过回调函数返回结果或错误。

**返回值说明**:
- 启用异步模式后，API 方法会立即返回 `(nil, nil)`
- 实际结果通过 `callback` 参数返回
- `result` 的类型取决于具体的 API 方法，需要在回调中进行类型断言

---

### CallOptionsFrom()

```go
func CallOptionsFrom(opts []CallOption) func(result interface{}, err error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| opts | []CallOption | 调用选项列表 |

**返回值**:

| 类型 | 说明 |
|------|------|
| func(result interface{}, err error) | 提取出的异步回调函数；如果没有配置异步选项，返回 nil |

**功能描述**: 从 `CallOption` 列表中提取异步回调函数。内部实现是遍历所有选项，应用到空的 `callOptions` 上，然后返回 `asyncCallback`。

---

### safeGo()

```go
func safeGo(callback func(interface{}, error), fn func())
```

| 参数 | 类型 | 说明 |
|------|------|------|
| callback | func(interface{}, error) | 异步回调函数，panic 时接收错误 |
| fn | func() | 要在 goroutine 中执行的函数 |

**功能描述**: 在新的 goroutine 中执行 `fn`，并添加 panic 恢复保护。如果发生 panic，会通过 `callback` 返回描述性错误 `"wuying: async panic recovered: ..."`，而不是导致程序崩溃。

**关键流程**:

1. 启动新 goroutine
2. `defer recover()` 捕获 panic
3. 如果 panic 发生且 callback 不为 nil，调用 `callback(nil, error)`
4. 执行 `fn()`

**使用场景**: 所有 Manager 方法的异步模式都使用 `safeGo` 替代直接 `go func()`，确保异步操作中的 panic 不会影响主程序。

---

## 关键流程说明

### 异步调用流程

```
[调用方]                              [Manager 内部]                         [后台 Goroutine]
    |                                       |                                       |
    |-- SendTextMessage(ctx, req,           |                                       |
    |     WithAsync(callback))              |                                       |
    |                                       |                                       |
    |                                   提取 asyncCallback                          |
    |                                   创建 callOptions                            |
    |                                       |                                       |
    |   立即返回 (nil, nil) <-------------- |                                       |
    |                                       |                                       |
    |                                       |-------- go func() ------------------> |
    |                                       |                                       |
    |                                       |                                   执行实际 API 调用
    |                                       |                                   result, err = api()
    |                                       |                                       |
    |                                   回调 <--------------- callback(result, err) |
    |                                       |                                       |
    |   在回调中处理结果                    |                                       |
    |   callback(result, err)               |                                       |
```

### 同步调用流程（默认）

```
[调用方]                              [Manager 内部]
    |                                       |
    |-- SendTextMessage(ctx, req)           |
    |   (不传 CallOption)                   |
    |                                       |
    |                                   未配置 asyncCallback                          |
    |                                       |
    |                                   同步执行 API 调用                             |
    |                                       |
    |   阻塞等待结果 <---------------------- |
    |   return (result, err)                |
```

---

## 伪代码示例

### 同步调用（默认行为）

```
// 不传 CallOption，使用同步模式
msg, err = manager.SendTextMessage(ctx, req)

// 阻塞等待结果
if err != nil {
    print("发送失败:", err)
} else {
    print("发送成功，消息ID:", msg.ID)
}
```

### 异步调用

```
// 使用 WithAsync 启用异步模式
manager.SendTextMessage(ctx, req, manager.WithAsync(func(result interface{}, err error) {
    // 类型断言获取实际结果
    if err != nil {
        print("发送失败:", err)
        return
    }
    
    msg = result.(*model.Message)  // 类型断言
    print("发送成功，消息ID:", msg.ID)
    
    // 更新 UI（注意：需要在主线程/goroutine 中执行 UI 操作）
    update_message_list(msg)
}))

// 这里会立即执行，不会等待发送完成
print("消息正在发送中...")
```

### 获取历史消息（异步）

```
manager.GetSessionHistoryMessageList(ctx, req, manager.WithAsync(func(result interface{}, err error) {
    if err != nil {
        print("获取历史消息失败:", err)
        return
    }
    
    list = result.(*manager.MessageList)  // 类型断言
    print("获取到", len(list.Messages), "条消息")
    print("是否还有更多:", list.HasMore)
}))
```

### BuildSingleAgentManager（异步）

```
manager.BuildSingleAgentManager(ctx, container, manager.WithAsync(func(result interface{}, err error) {
    if err != nil {
        print("初始化失败:", err)
        return
    }
    
    mgr = result.(*manager.SingleAgentManager)
    print("Manager 初始化完成")
    print("Agent:", mgr.Agent().Name)
}))
```

### CallOptionsFrom 的内部使用

```
// 在 Manager 方法内部的使用方式
func (m *Manager) SomeMethod(ctx context.Context, req *Request, opts ...CallOption) (*Response, error) {
    // 从 opts 中提取 asyncCallback
    callback = manager.CallOptionsFrom(opts)
    
    if callback != nil {
        // 异步模式：在后台执行
        go func() {
            result, err = doActualWork(ctx, req)
            callback(result, err)
        }()
        return nil, nil  // 立即返回
    }
    
    // 同步模式：直接执行
    return doActualWork(ctx, req)
}
```

---

## 注意事项

1. **异步返回值**: 启用异步模式后，API 方法立即返回 `(nil, nil)`，实际结果通过回调返回
2. **类型断言**: 回调中的 `result` 是 `interface{}` 类型，需要根据具体 API 进行类型断言
3. **错误处理**: 回调中的 `err` 参数表示操作是否失败；成功时 `err` 为 nil，`result` 有值；失败时 `err` 有值，`result` 为 nil
4. **Goroutine 安全**: 异步回调在新的 goroutine 中执行，如果涉及 UI 更新或共享状态访问，需要注意线程安全
5. **可组合性**: 当前只有一个选项，但设计支持传入多个 `CallOption`。未来可以轻松添加超时、重试等选项
6. **函数式选项模式**: 这种设计避免了为每种参数组合创建多个方法或结构体，API 更加简洁和可扩展
7. **空选项安全**: 不传任何 `CallOption` 时，`CallOptionsFrom` 返回 nil，行为等同于同步调用
8. **回调执行时机**: 回调在后台 goroutine 执行完毕后调用，保证不会在 API 方法返回前被调用
9. **safeGo panic 保护**: 所有异步操作通过 `safeGo` 执行，内置 `defer recover()` 捕获 panic，通过 callback 返回错误而不是崩溃。这确保了异步回调中的任何异常都能被安全处理
