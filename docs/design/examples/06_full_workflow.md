# 06_full_workflow - 交互式 CLI 聊天

## 文件概述

**对应源码**: `wuying-sdk-go/examples/06_full_workflow/main.go`

本示例实现了一个完整的交互式 CLI 聊天应用，支持从终端与 Agent 进行多轮对话。包含打字机效果、流式消息展示、聊天历史加载、信号处理等完整功能。是最接近生产使用的示例。

**测试的 API**:
- GetAuthCode（AK/SK 签名）
- wuying.NewClient（SDK 客户端创建，含自定义 IM 数据存储路径）
- BuildSingleAgentManager（构建单 Agent 管理器）
- SubscribeEvent（订阅消息和流式事件）
- GetSessionHistoryMessageList（分页加载聊天历史）
- SendTextMessage（发送文本消息）

**适用场景**:
- 实现完整的交互式聊天终端
- 测试流式消息展示效果
- 验证聊天历史的分页加载
- 演示生产级别的错误处理和信号处理
- 作为 CLI 聊天应用的基础模板

## 依赖说明

### 环境变量
```bash
ALIBABA_CLOUD_ACCESS_KEY_ID="your-access-key-id"
ALIBABA_CLOUD_ACCESS_KEY_SECRET="your-access-key-secret"
```

### 配置文件
```
examples/06_full_workflow/.env    # 可选，包含 AK/SK
.env                              # 备选位置
```

### 前置条件
- 有效的阿里云 AK/SK
- 网络可达 appstream-center.cn-hangzhou.aliyuncs.com
- 网络可达 IM WebSocket 端点
- Go 运行环境（1.21+）
- SDK 依赖已安装（`go mod tidy`）
- `github.com/joho/godotenv` 依赖（用于加载 .env 文件）

## 执行流程

```
开始
  ↓
[步骤 0] 加载 .env 文件（可选）
  ├─ 尝试加载 examples/06_full_workflow/.env
  ├─ 尝试加载 .env
  └─ 如果都失败，使用系统环境变量
  ↓
[步骤 1] 读取 AK/SK
  ↓
[步骤 2] 调用 GetAuthCode
  ├─ 输入: EndUserId="fengyu", TokenType="LoginToken", AutoCreateUser=true
  └─ 输出: AuthCode
  ↓
[步骤 3] 创建 SDK 客户端
  ├─ 输入: ClientOptions{AuthCode: authCode}
  ├─ 配置: UserConfig{IMDataDir: "./.wuying-im-data"}
  └─ 输出: wuying.Client 实例
  ↓
[步骤 4] 构建 SingleAgentManager
  ├─ 输入: context
  └─ 输出: manager 实例
  ↓
[步骤 5] 注册事件回调（支持流式消息）
  ├─ 创建 streamDone channel
  ├─ 创建 inputReady channel（控制输入时机）
  ├─ 订阅 EventTypeMessage 和 EventTypeStreamMessage
  └─ 回调处理:
      - 流式消息: 打字机效果逐字符打印
      - 最终消息: 直接打印完整内容
      - 完成后通知 inputReady
  ↓
[步骤 6] 加载聊天历史（分页遍历）
  ├─ PageSize=10，循环获取所有页面
  ├─ 按时间戳排序（旧到新）
  └─ 打印完整历史对话
  ↓
[步骤 7] 进入交互式聊天循环
  ├─ 等待 inputReady 信号
  ├─ 读取用户输入（bufio.Scanner）
  ├─ 处理特殊命令: quit/exit 退出
  ├─ 发送消息到 Agent
  ├─ 等待流式回复（回调自动处理打印）
  └─ 重复循环
  ↓
[信号处理] 监听 SIGINT/SIGTERM，优雅退出
  ↓
结束
```

## API 调用序列

| 步骤 | API/方法 | 客户端类型 | 签名方式 | 说明 |
|------|---------|-----------|---------|------|
| 0 | godotenv.Load | 本地文件 | - | 加载 .env 配置文件 |
| 1 | GetAuthCode | cloudapi.Client | AK/SK HMAC-SHA1 | 获取 AuthCode |
| 2 | NewClient | wuying.Client | 自动处理 | 创建 SDK 客户端 |
| 3 | BuildSingleAgentManager | wuying.Client | 内部调用 | 构建管理器 |
| 4 | SubscribeEvent | manager | WebSocket 订阅 | 注册消息和流式事件回调 |
| 5 | GetSessionHistoryMessageList | manager | 内部 IM 调用 | 分页加载聊天历史 |
| 6 | SendTextMessage | manager | 内部 IM 调用 | 发送用户消息 |
| 7 | (回调接收) | manager | WebSocket 推送 | 接收流式/最终消息 |

## 关键代码段说明

### .env 文件加载
```go
envPath := "examples/06_full_workflow/.env"
if err := godotenv.Load(envPath); err != nil {
    if err := godotenv.Load(".env"); err != nil {
        log.Print("未找到 .env 文件，尝试从系统环境变量读取")
    }
}
```
**说明**: 尝试从两个位置加载 .env 文件，如果都失败则使用系统环境变量。提供了灵活的配置方式。

### 自定义 IM 数据存储路径
```go
wuyingClient, err := wuying.NewClient(
    wuying.ClientOptions{AuthCode: authCode},
    &config.UserConfig{
        IMDataDir: "./.wuying-im-data", // 使用项目目录下的隐藏文件夹存储 IM 数据
    },
)
```
**说明**: 指定 IM 数据存储路径为当前目录下的 `.wuying-im-data` 隐藏文件夹，便于管理和清理。

### 打字机效果函数
```go
func typeWriter(text string, delay time.Duration) {
    for _, ch := range text {
        fmt.Printf("%c", ch)
        time.Sleep(delay)
    }
}
```
**说明**: 逐字符打印文本，每个字符之间延迟指定时间，模拟打字机效果，增强用户体验。

### 流式事件回调
```go
_, err = mgr.SubscribeEvent(ctx, &manager.SubscribeEventRequest{
    EventTypes: []model.EventType{
        model.EventTypeMessage,       // Final messages
        model.EventTypeStreamMessage, // Streaming chunks
    },
}, func(event *model.Event) {
    if event.Message == nil {
        return
    }
    msg := event.Message
    switch event.Type {
    case model.EventTypeStreamMessage:
        if msg.IsFinal {
            fmt.Println()
            streamDone <- struct{}{}
            select {
            case inputReady <- struct{}{}:
            default:
            }
        } else {
            typeWriter(msg.Content, 30*time.Millisecond)
        }
    case model.EventTypeMessage:
        role := "You"
        if msg.Role == model.MessageRoleAssistant {
            role = msg.Sender
        }
        fmt.Printf("[%s]: %s\n", role, msg.Content)
        streamDone <- struct{}{}
        select {
        case inputReady <- struct{}{}:
        default:
        }
    }
})
```
**说明**: 同时订阅最终消息和流式消息。流式消息使用打字机效果逐字符展示，最终消息直接打印。`inputReady` channel 控制用户输入时机，确保在 Agent 回复完成后才允许用户输入下一条消息。

### 聊天历史分页加载
```go
var allMessages []*model.Message
var lastMessageID string
pageSize := 10
pageNum := 1

for {
    history, err := mgr.GetSessionHistoryMessageList(ctx, &manager.GetSessionHistoryRequest{
        PageSize:      pageSize,
        LastMessageID: lastMessageID,
    })
    if err != nil || len(history.Messages) == 0 {
        break
    }
    allMessages = append(allMessages, history.Messages...)
    fmt.Printf("Loaded page %d: %d messages (total: %d)\n", pageNum, len(history.Messages), len(allMessages))
    lastMessageID = history.LastMessageID
    pageNum++
    if !history.HasMore {
        break
    }
}

// 按时间戳排序
sort.Slice(allMessages, func(i, j int) bool {
    return allMessages[i].Timestamp.Before(allMessages[j].Timestamp)
})
```
**说明**: 循环获取所有页面的历史消息，直到没有更多数据。然后按时间戳升序排序，确保消息按时间顺序展示。

### 交互式聊天循环
```go
scanner := bufio.NewScanner(os.Stdin)
sigChan := make(chan os.Signal, 1)
signal.Notify(sigChan, syscall.SIGINT, syscall.SIGTERM)

for {
    <-inputReady          // 等待输入就绪信号
    fmt.Print("You: ")
    if !scanner.Scan() {
        fmt.Println("\nExiting...")
        return
    }
    input := strings.TrimSpace(scanner.Text())
    if input == "" {
        continue
    }
    if strings.ToLower(input) == "quit" || strings.ToLower(input) == "exit" {
        fmt.Println("Goodbye!")
        return
    }
    _, err := mgr.SendTextMessage(ctx, &manager.SendTextMessageRequest{
        Content: input,
    })
    if err != nil {
        fmt.Printf("Send failed: %v\n", err)
        select {
        case inputReady <- struct{}{}:
        default:
        }
        continue
    }
    // 输入将在回调中流式完成后重新启用
}
```
**说明**: 核心的交互式循环。通过 `inputReady` channel 控制输入时机，支持 `quit`/`exit` 命令退出，监听系统信号实现优雅退出。发送失败时重新允许输入。

## 数据流

```
.env 文件 / 系统环境变量
  ↓
AK/SK
  ↓
AuthCode (GetAuthCode)
  ↓
SDK Client (IMDataDir="./.wuying-im-data")
  ↓
SingleAgentManager
  ↓
SubscribeEvent (注册流式+最终消息回调)
  ↓
GetSessionHistoryMessageList (分页加载历史) → 排序 → 打印历史对话
  ↓
┌───────────────── 交互式聊天循环 ─────────────────┐
│                                                    │
│  等待 inputReady → 读取用户输入                     │
│       ↓                                            │
│  检查 quit/exit → 是则退出                          │
│       ↓                                            │
│  SendTextMessage → IM 服务端 → Agent 处理          │
│       ↓                                            │
│  Agent 流式回复 → WebSocket 推送 → 回调函数         │
│       ↓                                            │
│  typeWriter 效果逐字符打印                          │
│       ↓                                            │
│  流式完成 → streamDone → inputReady                │
│       ↓                                            │
│  回到循环开头，等待下一次输入                        │
└────────────────────────────────────────────────────┘
```

## 伪代码

```
函数 typeWriter(文本, 延迟):
  遍历 文本 中的每个字符:
    打印字符
    等待(延迟)

函数 main():
  // 0. 加载 .env 文件
  尝试加载 "examples/06_full_workflow/.env"
  如果失败, 尝试加载 ".env"
  如果都失败, 使用系统环境变量
  
  // 1. 读取 AK/SK
  accessKeyID = 环境变量["ALIBABA_CLOUD_ACCESS_KEY_ID"]
  accessKeySecret = 环境变量["ALIBABA_CLOUD_ACCESS_KEY_SECRET"]
  
  // 2. 获取 AuthCode
  签名客户端 = 创建签名客户端(端点, accessKeyID, accessKeySecret)
  AuthCode响应 = 签名客户端.GetAuthCode(EndUserId="fengyu", TokenType="LoginToken", AutoCreateUser=true)
  AuthCode = AuthCode响应.AuthModel.AuthCode
  
  // 3. 创建 SDK 客户端
  SDK客户端 = wuying.NewClient(
    AuthCode=AuthCode,
    配置=UserConfig{IMDataDir: "./.wuying-im-data"}
  )
  defer SDK客户端.Close()
  
  // 4. 构建管理器
  管理器 = SDK客户端.BuildSingleAgentManager()
  
  // 5. 注册流式事件回调
  流式完成通道 = 创建 channel()
  输入就绪通道 = 创建 channel()
  输入就绪通道 <- 允许第一次输入
  
  管理器.SubscribeEvent(
    事件类型=[消息事件, 流式消息事件],
    回调函数(事件):
      如果 事件.Type == 流式消息事件:
        如果 消息.IsFinal:
          打印换行
          流式完成通道 <- 完成信号
          输入就绪通道 <- 允许输入
        否则:
          typeWriter(消息.Content, 30ms)
      如果 事件.Type == 消息事件:
        打印("[角色]: " + 消息.Content)
        流式完成通道 <- 完成信号
        输入就绪通道 <- 允许输入
  )
  
  // 6. 加载聊天历史
  所有消息 = []
  最后消息ID = ""
  循环:
    历史 = 管理器.GetSessionHistoryMessageList(PageSize=10, LastMessageID=最后消息ID)
    如果 错误或无消息: 跳出循环
    所有消息 += 历史.Messages
    最后消息ID = 历史.LastMessageID
    如果 !历史.HasMore: 跳出循环
  按时间戳排序(所有消息)
  打印所有历史消息
  
  // 7. 交互式聊天循环
  监听 SIGINT/SIGTERM 信号
  循环:
    等待 输入就绪通道
    打印 "You: "
    读取用户输入
    如果 输入为空: 继续
    如果 输入 == "quit" 或 "exit": 退出
    管理器.SendTextMessage(内容=输入)
    如果发送失败:
      打印错误
      输入就绪通道 <- 允许输入
      继续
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

=== Step 5: Loading Chat History ===
Loaded page 1: 10 messages (total: 10)
Loaded page 2: 10 messages (total: 20)

=== Found 20 messages in total ===
--------------------------------------------------------------------------------
[04-13 10:00:01] You: 你好，请介绍一下你自己
[04-13 10:00:05] agent-001: 你好！我是无影 SDK 的 AI Agent...
[04-13 10:00:15] You: 你能帮我做什么？
[04-13 10:00:20] agent-001: 我可以帮助你完成以下任务...
--------------------------------------------------------------------------------

=== Step 6: Interactive Chat (type 'quit' or 'exit' to exit) ===
You: 今天天气怎么样？
我是无影 SDK 的 AI Agent。关于天气，我目前没有实时天气数据...
[agent-001]: 我是无影 SDK 的 AI Agent。关于天气，我目前没有实时天气数据...

You: 谢谢你的回答
[agent-001]: 不客气！如果还有其他问题，随时可以问我。

You: quit
Goodbye!
```

## 注意事项

1. **打字机效果延迟**: 流式消息每个字符延迟 30ms，大量文本可能需要较长时间打印完成
2. **输入阻塞**: 在 Agent 回复期间用户输入被阻塞，必须等待回复完成
3. **IM 数据持久化**: `./.wuying-im-data` 文件夹会持久存储 IM 数据，包括会话状态
4. **信号处理**: 支持 Ctrl+C (SIGINT) 和 SIGTERM 信号优雅退出
5. **空输入处理**: 空行输入会被忽略，不会发送给 Agent
6. **发送失败恢复**: 发送失败时自动重新允许输入，不会卡死
7. **Channel 非阻塞**: `inputReady` channel 使用 `select { default: }` 防止阻塞
8. **历史排序**: 获取的历史消息按时间戳排序，确保展示顺序正确
9. **.env 文件位置**: 根据执行目录不同，.env 文件可能需要放在不同位置
10. **流式消息完整性**: 流式消息的 `IsFinal` 标志表示消息是否完成，需要正确处理

## 变体用法

### 禁用打字机效果
```go
case model.EventTypeStreamMessage:
    if msg.IsFinal {
        fmt.Println()
        streamDone <- struct{}{}
        select {
        case inputReady <- struct{}{}:
        default:
        }
    } else {
        // 直接打印，不使用打字机效果
        fmt.Print(msg.Content)
    }
```

### 添加命令支持
```go
switch strings.ToLower(input) {
case "quit", "exit":
    fmt.Println("Goodbye!")
    return
case "history":
    // 显示最近 10 条消息
case "clear":
    // 清屏
case "help":
    fmt.Println("可用命令: quit, exit, history, clear, help")
default:
    // 发送消息
    mgr.SendTextMessage(ctx, &manager.SendTextMessageRequest{Content: input})
}
```

### 自定义超时时间
```go
// 在发送消息后添加超时逻辑
go func() {
    select {
    case <-streamDone:
        // 正常完成
    case <-time.After(60 * time.Second):
        fmt.Println("\n[提示] Agent 响应超时")
        select {
        case inputReady <- struct{}{}:
        default:
        }
    }
}()
```

### 多 Agent 切换
```go
// 添加 Agent 切换命令
case strings.HasPrefix(input, "/switch "):
    agentID := strings.TrimPrefix(input, "/switch ")
    // 切换到指定 Agent
    mgr = wuyingClient.BuildAgentManager(ctx, agentID)
```

### 添加消息计数
```go
messageCount := 0
// 在回调中
messageCount++
fmt.Printf("\n[消息 #%d] ", messageCount)
// 在聊天循环开头
fmt.Printf("[已发送 %d 条消息] ", messageCount)
```

### 导出聊天记录
```go
var chatLog []string
// 在回调中收集消息
chatLog = append(chatLog, fmt.Sprintf("[%s] %s: %s",
    time.Now().Format("15:04:05"), role, msg.Content))
// 退出时导出
defer func() {
    ioutil.WriteFile("chat_export.txt", []byte(strings.Join(chatLog, "\n")), 0644)
}()
```
