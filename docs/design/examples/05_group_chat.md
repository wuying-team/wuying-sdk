# 05_group_chat - 群聊

## 文件概述

**对应源码**: `wuying-sdk-go/examples/05_group_chat/main.go`

本示例演示了群聊的基本功能，包括发送文本消息、注册消息接收回调、等待 Agent 回复。与 04_single_chat 类似，但面向群聊场景。当前实现通过 SingleAgentManager 发送消息，消息会发送到当前会话（群聊上下文）。

**测试的 API**:
- GetAuthCode（AK/SK 签名）
- wuying.NewClient（SDK 客户端创建）
- BuildSingleAgentManager（构建单 Agent 管理器）
- SubscribeEvent（订阅事件，接收消息回调）
- SendTextMessage（发送文本消息）

**适用场景**:
- 实现群聊功能
- 测试群聊消息收发
- 验证多参与者消息处理
- 群组会话的事件订阅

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
- 已存在有效的群组会话（或 SDK 自动创建）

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
  ├─ 输入: Content="Group test - HH:MM:SS"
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
| 5 | SendTextMessage | manager | 内部 IM 调用 | 发送群聊消息 |
| 6 | (回调接收) | manager | WebSocket 推送 | 接收群聊回复 |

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
**说明**: 与单聊相同的回调注册方式。在群聊场景中，回调会收到所有参与者的消息，可以通过 `msg.Sender` 区分消息来源。

### 发送群聊消息
```go
testMessage := fmt.Sprintf("Group test - %s", time.Now().Format("15:04:05"))
resp, err := mgr.SendTextMessage(ctx, &manager.SendTextMessageRequest{
    Content: testMessage,
})
```
**说明**: 向群聊发送文本消息。消息内容包含时间戳用于区分不同测试。发送后，群聊中的所有参与者（包括 Agent）都会收到该消息。

### 等待回复
```go
select {
case msg := <-messageReceived:
    fmt.Printf("\n[Agent Reply]: %s\n", msg)
case <-time.After(30 * time.Second):
    fmt.Println("Timeout: no reply received within 30 seconds")
}
```
**说明**: 等待 Agent 回复，超时时间为 30 秒。在群聊中，可能会收到多条消息，此示例只处理第一条收到的消息。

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
发送文本消息 → IM 服务端 → 群聊广播 → Agent 处理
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
  
  // 6. 发送群聊消息
  测试消息 = "Group test - " + 当前时间()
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

=== Step 5: Send Text Message ===
Sending: 'Group test - 14:30:25'
Message sent! ID: msg_xyz789abc012

=== Step 6: Waiting for Reply (30 seconds) ===

[RECEIVED MESSAGE] From: agent-001
  Text: 收到群聊测试消息。我已准备好参与群聊讨论。

[Agent Reply]: 收到群聊测试消息。我已准备好参与群聊讨论。

=== Test Completed ===
```

## 注意事项

1. **与单聊的区别**: 当前示例代码与单聊类似，但面向群聊上下文。消息会广播给群聊所有参与者
2. **消息过滤**: 群聊中可能收到多条消息，需要通过 `msg.Sender` 过滤特定发送者的消息
3. **会话上下文**: 群聊消息共享同一个会话上下文，历史消息包含所有参与者的对话
4. **并发消息**: 群聊中多个参与者可能同时发送消息，回调可能快速触发多次
5. **Channel 容量**: `messageReceived` channel 容量为 10，如果群聊消息频繁可能溢出
6. **WebSocket 连接**: 需要保持稳定的网络连接以接收实时消息推送
7. **群组管理**: 当前示例不涉及群组的创建、加入、退出等管理操作

## 变体用法

### 持续接收群聊消息
```go
messageReceived := make(chan string, 100)
go func() {
    for msg := range messageReceived {
        fmt.Printf("[群聊消息]: %s\n", msg)
    }
}()
// 持续监听，直到程序退出
```

### 按发送者过滤消息
```go
mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{}, func(event *model.Event) {
    if event.Type == model.EventTypeMessage && event.Message != nil {
        msg := event.Message
        // 只处理特定 Agent 的消息
        if msg.Sender == "agent-001" {
            messageReceived <- msg.Content
        } else {
            fmt.Printf("[其他参与者 %s]: %s\n", msg.Sender, msg.Content)
        }
    }
})
```

### 发送带标记的群聊消息
```go
testMessage := fmt.Sprintf("[群聊测试] %s - 时间: %s",
    "请帮我分析一下这个需求",
    time.Now().Format("15:04:05"))
mgr.SendTextMessage(ctx, &manager.SendTextMessageRequest{
    Content: testMessage,
})
```

### 群聊多轮对话
```go
questions := []string{
    "大家好，我有一个问题",
    "能详细解释一下吗？",
    "还有其他建议吗？",
}
for _, q := range questions {
    mgr.SendTextMessage(ctx, &manager.SendTextMessageRequest{Content: q})
    select {
    case reply := <-messageReceived:
        fmt.Printf("回复: %s\n", reply)
    case <-time.After(30 * time.Second):
        fmt.Println("等待超时")
    }
    time.Sleep(2 * time.Second) // 避免消息过快
}
```

### 记录群聊消息到文件
```go
logFile, _ := os.OpenFile("group_chat.log", os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0644)
mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{}, func(event *model.Event) {
    if event.Type == model.EventTypeMessage && event.Message != nil {
        msg := event.Message
        logEntry := fmt.Sprintf("[%s] %s: %s\n",
            time.Now().Format("2006-01-02 15:04:05"),
            msg.Sender,
            msg.Content)
        logFile.WriteString(logEntry)
        logFile.Sync()
        fmt.Print(logEntry)
    }
})
```
