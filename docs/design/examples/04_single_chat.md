# 04_single_chat - 单聊

## 文件概述

**对应源码**: `wuying-sdk-go/examples/04_single_chat/main.go`

本示例演示了与 Agent 进行单聊的完整流程，包括发送文本消息、注册消息接收回调、等待 Agent 回复。重点展示了实时消息订阅和异步消息处理机制。

**测试的 API**:
- GetAuthCode（AK/SK 签名）
- wuying.NewClient（SDK 客户端创建）
- BuildSingleAgentManager（构建单 Agent 管理器）
- SubscribeEvent（订阅事件，接收消息回调）
- SendTextMessage（发送文本消息）

**适用场景**:
- 实现一对一的单聊功能
- 测试 Agent 的消息回复能力
- 验证事件订阅和回调机制
- 异步消息处理模式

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
  ├─ 输入: ClientOptions{AuthCode: authCode}, 配置=nil
  └─ 输出: wuying.Client 实例
  ↓
[步骤 4] 构建 SingleAgentManager
  ├─ 输入: context
  └─ 输出: manager 实例
  ↓
[步骤 5] 注册消息接收回调（SubscribeEvent）
  ├─ 创建 messageReceived channel
  ├─ 注册回调函数: 接收 EventTypeMessage 事件
  └─ 回调处理: 提取消息内容并发送到 channel
  ↓
[步骤 6] 发送文本消息（SendTextMessage）
  ├─ 输入: Content="Hello from SDK test - HH:MM:SS"
  └─ 输出: 消息 ID
  ↓
[步骤 7] 等待 Agent 回复（30 秒超时）
  ├─ 情况 A: 收到回复 → 打印 Agent 回复内容
  └─ 情况 B: 超时 → 打印超时提示
  ↓
[步骤 8] 关闭 SDK 客户端
  ↓
结束
```

## API 调用序列

| 步骤 | API/方法 | 客户端类型 | 签名方式 | 说明 |
|------|---------|-----------|---------|------|
| 1 | GetAuthCode | cloudapi.Client | AK/SK HMAC-SHA1 | 获取 AuthCode |
| 2 | NewClient | wuying.Client | 自动处理 | 创建 SDK 客户端 |
| 3 | BuildSingleAgentManager | wuying.Client | 内部调用 | 构建管理器 |
| 4 | SubscribeEvent | manager | WebSocket 订阅 | 注册消息回调 |
| 5 | SendTextMessage | manager | 内部 IM 调用 | 发送文本消息 |
| 6 | (回调接收) | manager | WebSocket 推送 | 接收 Agent 回复 |

## 关键代码段说明

### 消息回调注册
```go
messageReceived := make(chan string, 10)
_, err = mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{}, func(event *model.Event) {
    if event.Type == model.EventTypeMessage && event.Message != nil {
        msg := event.Message
        fmt.Printf("\n[RECEIVED MESSAGE] From: %s\n  Text: %s\n", msg.Sender, msg.Content)
        messageReceived <- msg.Content
    }
})
```
**说明**: 注册事件回调函数。当收到 `EventTypeMessage` 类型的事件时，提取消息的发送者和内容，并将内容发送到 `messageReceived` channel。Channel 缓冲区大小为 10，可以缓存多条消息。

### 发送文本消息
```go
testMessage := fmt.Sprintf("Hello from SDK test - %s", time.Now().Format("15:04:05"))
resp, err := mgr.SendTextMessage(ctx, &manager.SendTextMessageRequest{
    Content: testMessage,
})
```
**说明**: 向 Agent 发送文本消息。消息内容包含时间戳以便区分不同测试。返回的 `resp.ID` 是消息的唯一标识符。

### 等待回复（带超时）
```go
select {
case msg := <-messageReceived:
    fmt.Printf("\n[Agent Reply]: %s\n", msg)
case <-time.After(30 * time.Second):
    fmt.Println("Timeout: no reply received within 30 seconds")
}
```
**说明**: 使用 Go 的 `select` 语句同时监听消息接收和超时。如果 30 秒内收到回复则打印回复内容，否则打印超时提示。这是 Go 中处理异步超时的标准模式。

## 数据流

```
AK/SK 环境变量
  ↓
AuthCode (GetAuthCode)
  ↓
SDK Client (自动认证 + IM 登录)
  ↓
SingleAgentManager
  ↓
SubscribeEvent (注册回调)
  ↓
发送文本消息 → IM 服务端 → Agent 处理
  ↓
Agent 回复 → IM WebSocket 推送 → 回调函数
  ↓
messageReceived channel
  ↓
select 语句接收并打印回复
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
  AuthCode = AuthCode响应.AuthModel.AuthCode
  
  // 3. 创建 SDK 客户端
  SDK客户端 = wuying.NewClient(AuthCode=AuthCode, 配置=nil)
  defer SDK客户端.Close()
  
  // 4. 构建管理器
  管理器 = SDK客户端.BuildSingleAgentManager()
  
  // 5. 注册消息回调
  消息通道 = 创建 channel(容量=10)
  管理器.SubscribeEvent(回调函数(事件):
    如果 事件.Type == 消息事件 且 事件.Message != nil:
      打印("[收到消息] 发送者: " + 消息.Sender)
      打印("内容: " + 消息.Content)
      消息通道 <- 消息.Content
  )
  
  // 6. 发送消息
  测试消息 = "Hello from SDK test - " + 当前时间()
  响应 = 管理器.SendTextMessage(内容=测试消息)
  打印("消息已发送! ID: " + 响应.ID)
  
  // 7. 等待回复
  选择:
    情况 收到消息:
      打印("[Agent 回复]: " + 消息)
    情况 超时(30秒):
      打印("超时: 30 秒内未收到回复")
```

## 输出示例

```
=== Step 1: GetAuthCode ===
AuthCode: abc123def456...

=== Step 2: Create SDK Client ===
SDK client created successfully!

=== Step 3: Build SingleAgentManager ===
Manager initialized successfully!

=== Step 4: Set Up Message Callback ===
Message callback registered!

=== Step 5: Send Text Message (Single Chat) ===
Sending: 'Hello from SDK test - 14:30:25'
Message sent! ID: msg_abc123def456

=== Step 6: Waiting for Reply (30 seconds) ===

[RECEIVED MESSAGE] From: agent-001
  Text: 你好！我收到了你的消息。我是无影 SDK 的 AI Agent，可以帮助你完成各种任务。

[Agent Reply]: 你好！我收到了你的消息。我是无影 SDK 的 AI Agent，可以帮助你完成各种任务。

=== Test Completed ===
```

## 注意事项

1. **回调先于发送**: 必须先注册消息回调，再发送消息，否则可能错过 Agent 的回复
2. **Channel 缓冲区**: `messageReceived` channel 的缓冲区大小为 10，如果回调快速触发可能阻塞
3. **超时时间**: 默认等待 30 秒，如果 Agent 处理时间较长可能需要调整
4. **WebSocket 连接**: SubscribeEvent 会建立 WebSocket 连接，需要保持网络畅通
5. **单聊模式**: 此示例演示的是一对一的单聊，不涉及群组功能
6. **消息去重**: 生产环境中可能需要处理消息去重，避免重复处理同一条消息
7. **错误恢复**: 如果 WebSocket 连接断开，需要重新注册回调

## 变体用法

### 接收多条消息
```go
messageReceived := make(chan string, 100)
go func() {
    for msg := range messageReceived {
        fmt.Printf("[Agent]: %s\n", msg)
    }
}()
// 持续接收消息，直到程序退出
```

### 调整超时时间
```go
// 等待 60 秒
select {
case msg := <-messageReceived:
    fmt.Printf("[Agent Reply]: %s\n", msg)
case <-time.After(60 * time.Second):
    fmt.Println("Timeout: no reply received within 60 seconds")
}
```

### 发送多轮对话
```go
messages := []string{"你好", "请帮我分析一下", "还有什么建议？"}
for _, msg := range messages {
    mgr.SendTextMessage(ctx, &manager.SendTextMessageRequest{Content: msg})
    select {
    case reply := <-messageReceived:
        fmt.Printf("回复: %s\n", reply)
    case <-time.After(30 * time.Second):
        fmt.Println("超时")
    }
}
```

### 监听特定发送者的消息
```go
mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{}, func(event *model.Event) {
    if event.Type == model.EventTypeMessage && event.Message != nil {
        msg := event.Message
        // 只处理特定 Agent 的消息
        if msg.Sender == "agent-001" {
            messageReceived <- msg.Content
        }
    }
})
```

### 记录消息日志
```go
logFile, _ := os.OpenFile("chat.log", os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0644)
mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{}, func(event *model.Event) {
    if event.Type == model.EventTypeMessage && event.Message != nil {
        msg := event.Message
        logEntry := fmt.Sprintf("[%s] %s: %s\n",
            time.Now().Format("2006-01-02 15:04:05"),
            msg.Sender,
            msg.Content)
        logFile.WriteString(logEntry)
        messageReceived <- msg.Content
    }
})
```
