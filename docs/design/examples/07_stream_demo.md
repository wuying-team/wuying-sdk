# 07_stream_demo - 流式消息演示

## 文件概述

**对应源码**: `wuying-sdk-go/examples/07_stream_demo/main.go`

本示例演示了两种流式事件订阅模式：只接收最终消息（EventTypeMessage）和实时增量流式消息（EventTypeStreamMessage）。通过两个独立的 Demo 对比展示了不同订阅模式的差异，帮助理解流式消息的处理方式。

**测试的 API**:
- GetAuthCode（AK/SK 签名）
- wuying.NewClient（SDK 客户端创建，含 UserConfig）
- BuildSingleAgentManager（构建单 Agent 管理器）
- SubscribeEvent（订阅事件，支持指定事件类型）
- SendTextMessage（发送文本消息触发流式响应）

**适用场景**:
- 理解流式消息和最终消息的区别
- 实现打字机效果的实时回复展示
- 选择合适的消息订阅模式
- 测试 Agent 的流式输出能力

## 依赖说明

### 环境变量
```bash
ALIBABA_CLOUD_ACCESS_KEY_ID="your-access-key-id"
ALIBABA_CLOUD_ACCESS_KEY_SECRET="your-access-key-secret"
```

### 前置条件
- 有效的阿里云 AK/SK
- 网络可达 appstream-center.cn-hangzhou.aliyuncs.com
- 网络可达 IM WebSocket 端点
- Go 运行环境（1.21+）
- SDK 依赖已安装（`go mod tidy`）
- Agent 支持流式输出（大语言模型通常支持）

## 执行流程

```
开始
  ↓
[步骤 1] 读取环境变量 AK/SK
  ↓
[步骤 2] 调用 GetAuthCode
  ├─ 输入: EndUserId="fengyu", TokenType="LoginToken", AutoCreateUser=true
  └─ 输出: AuthCode
  ↓
[步骤 3] 创建 SDK 客户端
  ├─ 输入: ClientOptions{AuthCode: authCode}
  ├─ 配置: UserConfig{} (空配置)
  └─ 输出: wuying.Client 实例
  ↓
[步骤 4] 构建 SingleAgentManager
  ├─ 输入: context
  └─ 输出: manager 实例
  ↓
[===== Demo 1: 只接收最终消息 =====]
  ↓
[步骤 5] 订阅最终消息事件
  ├─ 事件类型: EventTypeMessage（仅最终消息）
  ├─ 创建 done1 channel 用于同步
  └─ 回调处理: 打印 [角色] 发送者: 内容，IsFinal 时通知 done1
  ↓
[步骤 6] 发送测试消息
  ├─ 内容: "你好，请简单介绍一下你自己"
  └─ 输出: 消息发送成功
  ↓
[步骤 7] 等待回复（30 秒超时）
  ├─ 收到最终消息 → 打印完成提示
  └─ 超时 → 打印超时提示
  ↓
[步骤 8] 取消订阅（handle1.Unsubscribe()）
  ↓
[===== Demo 2: 实时流式消息 =====]
  ↓
[步骤 9] 订阅流式消息事件
  ├─ 事件类型: EventTypeStreamMessage（增量流式块）
  ├─ 创建 done2 channel 用于同步
  └─ 回调处理:
      - IsFinal: 打印完成提示，通知 done2
      - 非 Final: 直接打印增量内容（无换行）
  ↓
[步骤 10] 发送测试消息
  ├─ 内容: "请用一句话总结你的能力"
  └─ 输出: 消息发送成功
  ↓
[步骤 11] 等待流式完成（30 秒超时）
  ├─ 流式完成 → 打印完成提示
  └─ 超时 → 打印超时提示
  ↓
[步骤 12] 取消订阅（handle2.Unsubscribe()）
  ↓
[步骤 13] 关闭 SDK 客户端
  ↓
结束
```

## API 调用序列

| 步骤 | API/方法 | 客户端类型 | 签名方式 | 说明 |
|------|---------|-----------|---------|------|
| 1 | GetAuthCode | cloudapi.Client | AK/SK HMAC-SHA1 | 获取 AuthCode |
| 2 | NewClient | wuying.Client | 自动处理 | 创建 SDK 客户端 |
| 3 | BuildSingleAgentManager | wuying.Client | 内部调用 | 构建管理器 |
| 4 | SubscribeEvent | manager | WebSocket 订阅 | Demo 1: 订阅最终消息 |
| 5 | SendTextMessage | manager | 内部 IM 调用 | Demo 1: 发送消息 |
| 6 | (回调接收) | manager | WebSocket 推送 | Demo 1: 接收最终消息 |
| 7 | Unsubscribe | handle1 | - | Demo 1: 取消订阅 |
| 8 | SubscribeEvent | manager | WebSocket 订阅 | Demo 2: 订阅流式消息 |
| 9 | SendTextMessage | manager | 内部 IM 调用 | Demo 2: 发送消息 |
| 10 | (回调接收) | manager | WebSocket 推送 | Demo 2: 接收流式块 |
| 11 | Unsubscribe | handle2 | - | Demo 2: 取消订阅 |

## 关键代码段说明

### Demo 1: 订阅最终消息
```go
done1 := make(chan struct{})
handle1, err := mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
    EventTypes: []model.EventType{model.EventTypeMessage},
}, func(event *model.Event) {
    if event.Type == model.EventTypeMessage && event.Message != nil {
        msg := event.Message
        fmt.Printf("[%s] %s: %s\n", msg.Role, msg.Sender, msg.Content)
        if msg.IsFinal {
            select {
            case done1 <- struct{}{}:
            default:
            }
        }
    }
})
```
**说明**: 只订阅 `EventTypeMessage` 事件。流式过程中的增量块会被过滤，只有最终完整的消息才会被回调处理。`IsFinal` 标志确认消息已完成，通知 `done1` channel 结束等待。

### Demo 2: 订阅流式消息
```go
done2 := make(chan struct{})
handle2, err := mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
    EventTypes: []model.EventType{model.EventTypeStreamMessage},
}, func(event *model.Event) {
    if event.Type == model.EventTypeStreamMessage && event.Message != nil {
        msg := event.Message
        if msg.IsFinal {
            fmt.Println()
            fmt.Println("\n[Stream completed!]")
            select {
            case done2 <- struct{}{}:
            default:
            }
        } else {
            // Print incremental content
            fmt.Print(msg.Content)
        }
    }
})
```
**说明**: 订阅 `EventTypeStreamMessage` 事件，接收实时增量消息块。非 Final 块直接打印（`fmt.Print` 不换行），产生打字机效果。Final 块表示流式输出完成，打印完成提示并通知 `done2` channel。

### 取消订阅
```go
handle1.Unsubscribe()
handle2.Unsubscribe()
```
**说明**: 每个 Demo 结束后调用 `Unsubscribe()` 取消事件订阅，释放 WebSocket 资源。这是良好的资源管理实践。

### 发送消息触发响应
```go
// Demo 1
_, err = mgr.SendTextMessage(ctx, &manager.SendTextMessageRequest{
    Content: "你好，请简单介绍一下你自己",
})

// Demo 2
_, err = mgr.SendTextMessage(ctx, &manager.SendTextMessageRequest{
    Content: "请用一句话总结你的能力",
})
```
**说明**: 两个 Demo 分别发送不同的消息来触发 Agent 的回复。Demo 1 的问题较长，Demo 2 的问题较短（一句话），便于观察两种模式的差异。

### 等待响应（带超时）
```go
select {
case <-done1:
    fmt.Println("\nReceived final message!")
case <-time.After(30 * time.Second):
    fmt.Println("\nTimeout waiting for message")
}
```
**说明**: 使用 `select` 同时监听完成信号和超时。30 秒内收到响应则打印完成提示，否则打印超时信息。

## 数据流

```
AK/SK 环境变量
  ↓
AuthCode (GetAuthCode)
  ↓
SDK Client (UserConfig{})
  ↓
SingleAgentManager
  ↓
┌─────────────────── Demo 1 ───────────────────┐
│                                               │
│  SubscribeEvent(EventTypeMessage)            │
│       ↓                                       │
│  SendTextMessage("你好，请简单介绍一下你自己")   │
│       ↓                                       │
│  IM 服务端 → Agent 处理（流式输出内部完成）     │
│       ↓                                       │
│  最终消息 → WebSocket 推送 → 回调函数           │
│       ↓                                       │
│  打印 [角色] 发送者: 完整内容                   │
│       ↓                                       │
│  IsFinal → done1 channel → 打印完成提示        │
│       ↓                                       │
│  Unsubscribe()                                │
└───────────────────────────────────────────────┘
  ↓
┌─────────────────── Demo 2 ───────────────────┐
│                                               │
│  SubscribeEvent(EventTypeStreamMessage)      │
│       ↓                                       │
│  SendTextMessage("请用一句话总结你的能力")      │
│       ↓                                       │
│  IM 服务端 → Agent 流式输出                    │
│       ↓                                       │
│  增量块 1 → WebSocket 推送 → 打印(无换行)      │
│  增量块 2 → WebSocket 推送 → 打印(无换行)      │
│  增量块 N → WebSocket 推送 → 打印(无换行)      │
│       ↓                                       │
│  Final 块 → 打印换行 + 完成提示                │
│       ↓                                       │
│  done2 channel → 打印完成提示                  │
│       ↓                                       │
│  Unsubscribe()                                │
└───────────────────────────────────────────────┘
```

## 伪代码

```
函数 main():
  // 1. 读取 AK/SK
  accessKeyID = 环境变量["ALIBABA_CLOUD_ACCESS_KEY_ID"]
  accessKeySecret = 环境变量["ALIBABA_CLOUD_ACCESS_KEY_SECRET"]
  
  // 2. 获取 AuthCode
  签名客户端 = 创建签名客户端(端点, accessKeyID, accessKeySecret)
  AuthCode响应 = 签名客户端.GetAuthCode(EndUserId="fengyu", TokenType="LoginToken", AutoCreateUser=true)
  
  // 3. 创建 SDK 客户端
  SDK客户端 = wuying.NewClient(AuthCode=AuthCode, 配置=UserConfig{})
  defer SDK客户端.Close()
  
  // 4. 构建管理器
  管理器 = SDK客户端.BuildSingleAgentManager()
  
  // ===== Demo 1: 只接收最终消息 =====
  打印("=== Demo 1: Final Messages Only ===")
  完成通道1 = 创建 channel()
  
  管理器.SubscribeEvent(
    事件类型=[消息事件],
    回调函数(事件):
      如果 事件.Type == 消息事件 且 事件.Message != nil:
        消息 = 事件.Message
        打印("[" + 消息.Role + "] " + 消息.Sender + ": " + 消息.Content)
        如果 消息.IsFinal:
          完成通道1 <- 完成信号
  )
  
  管理器.SendTextMessage(内容="你好，请简单介绍一下你自己")
  打印("Sending message...")
  
  选择:
    情况 <-完成通道1:
      打印("Received final message!")
    情况 超时(30秒):
      打印("Timeout waiting for message")
  
  取消订阅(句柄1)
  
  // ===== Demo 2: 实时流式消息 =====
  打印("=== Demo 2: Real-time Streaming ===")
  完成通道2 = 创建 channel()
  
  管理器.SubscribeEvent(
    事件类型=[流式消息事件],
    回调函数(事件):
      如果 事件.Type == 流式消息事件 且 事件.Message != nil:
        消息 = 事件.Message
        如果 消息.IsFinal:
          打印换行
          打印("[Stream completed!]")
          完成通道2 <- 完成信号
        否则:
          打印(消息.Content)  // 不换行，产生打字机效果
  )
  
  管理器.SendTextMessage(内容="请用一句话总结你的能力")
  打印("Sending message...")
  
  选择:
    情况 <-完成通道2:
      打印("Streaming demo completed!")
    情况 超时(30秒):
      打印("Timeout waiting for stream")
  
  取消订阅(句柄2)
```

## 输出示例

```
Manager initialized!
=== Demo 1: Final Messages Only ===
(Streaming chunks are filtered, only final messages delivered)
Sending message...
[assistant] agent-001: 你好！我是无影 SDK 的 AI Agent，由阿里云开发。我可以帮助你完成数据分析、代码编写、问题解答等多种任务。如果你有任何问题，随时可以问我。

Received final message!

=== Demo 2: Real-time Streaming ===
(Incremental chunks delivered in real-time)
Sending message...
我是一款强大的 AI 助手，具备自然语言理解、代码生成、数据分析等多种能力，能够帮助你提高工作效率和解决各种问题。
[Stream completed!]
Streaming demo completed!

=== All Demos Completed ===
```

## 注意事项

1. **订阅先于发送**: 必须先调用 `SubscribeEvent` 注册回调，再调用 `SendTextMessage` 发送消息，否则可能错过响应
2. **事件类型互斥**: Demo 1 只订阅 `EventTypeMessage`，Demo 2 只订阅 `EventTypeStreamMessage`，两种模式收到的消息类型不同
3. **IsFinal 标志**: 无论是流式消息还是最终消息，`IsFinal=true` 都表示该消息已完成
4. **流式输出格式**: 流式消息使用 `fmt.Print`（不换行），形成连续的打字机效果
5. **非阻塞 channel**: 使用 `select { default: }` 防止 channel 已满时阻塞
6. **Unsubscribe 必要性**: 每个 Demo 结束后调用 `Unsubscribe()` 释放资源，避免内存泄漏
7. **超时设置**: 30 秒超时适用于一般场景，复杂问题可能需要更长时间
8. **Agent 支持**: 流式输出需要 Agent（大语言模型）支持，部分 Agent 可能不支持流式模式
9. **消息完整性**: Demo 1 收到的是完整消息，Demo 2 收到的是分段的增量内容
10. **两个 Demo 独立**: Demo 2 在 Demo 1 完成后重新订阅，确保事件类型正确

## 变体用法

### 同时订阅两种事件类型
```go
mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
    EventTypes: []model.EventType{
        model.EventTypeMessage,
        model.EventTypeStreamMessage,
    },
}, func(event *model.Event) {
    switch event.Type {
    case model.EventTypeStreamMessage:
        if !event.Message.IsFinal {
            fmt.Print(event.Message.Content)
        }
    case model.EventTypeMessage:
        fmt.Printf("\n[Final] %s: %s\n", event.Message.Sender, event.Message.Content)
    }
})
```

### 添加打字机延迟效果
```go
case model.EventTypeStreamMessage:
    if !msg.IsFinal {
        for _, ch := range msg.Content {
            fmt.Printf("%c", ch)
            time.Sleep(20 * time.Millisecond) // 每个字符延迟 20ms
        }
    }
```

### 流式消息计数
```go
chunkCount := 0
mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
    EventTypes: []model.EventType{model.EventTypeStreamMessage},
}, func(event *model.Event) {
    if event.Type == model.EventTypeStreamMessage && event.Message != nil {
        if event.Message.IsFinal {
            fmt.Printf("\n[共收到 %d 个流式块]\n", chunkCount)
        } else {
            chunkCount++
            fmt.Print(event.Message.Content)
        }
    }
})
```

### 流式消息缓冲收集
```go
var streamBuffer strings.Builder
mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
    EventTypes: []model.EventType{model.EventTypeStreamMessage},
}, func(event *model.Event) {
    if event.Type == model.EventTypeStreamMessage && event.Message != nil {
        if event.Message.IsFinal {
            fmt.Printf("[完整回复]: %s\n", streamBuffer.String())
            streamBuffer.Reset()
        } else {
            streamBuffer.WriteString(event.Message.Content)
        }
    }
})
```

### 多轮流式对话
```go
questions := []string{
    "你好",
    "请介绍一下你的主要功能",
    "你能帮我写代码吗？",
}
for _, q := range questions {
    done := make(chan struct{})
    mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
        EventTypes: []model.EventType{model.EventTypeStreamMessage},
    }, func(event *model.Event) {
        if event.Type == model.EventTypeStreamMessage && event.Message.IsFinal {
            fmt.Println()
            select { case done <- struct{}{}: default: }
        } else if event.Type == model.EventTypeStreamMessage {
            fmt.Print(event.Message.Content)
        }
    })
    
    mgr.SendTextMessage(ctx, &manager.SendTextMessageRequest{Content: q})
    <-done
    time.Sleep(1 * time.Second) // 轮次间间隔
}
```

### 流式消息性能测试
```go
startTime := time.Now()
chunkCount := 0
totalChars := 0

mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
    EventTypes: []model.EventType{model.EventTypeStreamMessage},
}, func(event *model.Event) {
    if event.Type == model.EventTypeStreamMessage && event.Message != nil {
        if event.Message.IsFinal {
            elapsed := time.Since(startTime)
            fmt.Printf("\n[性能] %d 个块, %d 字符, 耗时 %v\n",
                chunkCount, totalChars, elapsed)
        } else {
            chunkCount++
            totalChars += len(event.Message.Content)
            fmt.Print(event.Message.Content)
        }
    }
})
```
