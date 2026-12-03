# 02_sdk_client - SDK 客户端生命周期

## 文件概述

**对应源码**: `wuying-sdk-go/examples/02_sdk_client/main.go`

本示例演示了无影 SDK 客户端的完整生命周期，从获取 AuthCode 到创建 SDK 客户端、构建管理器，再到使用游标分页查询历史消息。重点展示了 SDK 高层封装如何简化认证流程。

**测试的 API**:
- GetAuthCode（AK/SK 签名）
- wuying.NewClient（SDK 客户端创建，自动完成 Token 交换和 IM 登录）
- BuildSingleAgentManager（构建单 Agent 管理器）
- GetSessionHistoryMessageList（基于游标的分页消息查询）

**适用场景**:
- 了解 SDK 客户端的初始化和生命周期管理
- 验证自动 Token 交换和 IM 登录流程
- 测试基于游标的历史消息分页查询

## 依赖说明

### 环境变量
```bash
ALIBABA_CLOUD_ACCESS_KEY_ID="your-access-key-id"
ALIBABA_CLOUD_ACCESS_KEY_SECRET="your-access-key-secret"
```

### 前置条件
- 有效的阿里云 AK/SK
- 网络可达 appstream-center.cn-hangzhou.aliyuncs.com
- Go 运行环境（1.21+）
- SDK 依赖已安装（`go mod tidy`）

## 执行流程

```
开始
  ↓
[步骤 1] 读取环境变量 AK/SK
  ↓
[步骤 2] 调用 GetAuthCode（AK/SK 签名）
  ├─ 输入: EndUserId="fengyu", TokenType="LoginToken", AutoCreateUser=true
  └─ 输出: AuthCode
  ↓
[步骤 3] 创建 SDK 客户端（自动完成 Token 交换 + IM 登录）
  ├─ 输入: ClientOptions{AuthCode: authCode}
  └─ 输出: wuying.Client 实例
  ↓
[步骤 4] 构建 SingleAgentManager
  ├─ 输入: context
  └─ 输出: manager 实例
  ↓
[步骤 5] 获取历史消息（第一页）
  ├─ 输入: PageSize=10
  └─ 输出: 消息列表、HasMore、LastMessageID
  ↓
[步骤 6] (可选) 获取历史消息（第二页）
  ├─ 输入: PageSize=10, LastMessageID=上页返回值
  └─ 输出: 第二页消息列表
  ↓
[步骤 7] 关闭 SDK 客户端（defer client.Close()）
  ↓
结束
```

## API 调用序列

| 步骤 | API/方法 | 客户端类型 | 签名方式 | 说明 |
|------|---------|-----------|---------|------|
| 1 | GetAuthCode | cloudapi.Client | AK/SK HMAC-SHA1 | 获取 AuthCode |
| 2 | NewClient | wuying.Client | 自动处理 | 自动完成 Token 交换和 IM 登录 |
| 3 | BuildSingleAgentManager | wuying.Client | 内部调用 | 构建单 Agent 管理器 |
| 4 | GetSessionHistoryMessageList | manager | 内部 IM 调用 | 查询历史消息（第一页） |
| 5 | GetSessionHistoryMessageList | manager | 内部 IM 调用 | 查询历史消息（第二页） |

## 关键代码段说明

### SDK 客户端创建
```go
client, err := wuying.NewClient(
    wuying.ClientOptions{AuthCode: authCode},
    nil, // use default config
)
```
**说明**: 与 01_auth_chain 中手动调用多个底层 API 不同，SDK 客户端封装了完整的认证链。只需传入 AuthCode，SDK 内部会自动完成 GetStsToken、RefreshLoginToken、ConsumerUserGetExtToken 等步骤，并完成 IM 登录。

### 构建管理器
```go
mgr, err := client.BuildSingleAgentManager(ctx)
```
**说明**: 构建单 Agent 管理器，用于后续的聊天和历史消息查询操作。返回的 manager 封装了所有与 Agent 交互的高级 API。

### 游标分页查询（第一页）
```go
history, err := mgr.GetSessionHistoryMessageList(ctx, &manager.GetSessionHistoryRequest{
    PageSize: 10,
})
```
**说明**: 获取第一页历史消息，PageSize 控制每页消息数量。返回的 `history` 包含消息列表、`HasMore`（是否有更多消息）和 `LastMessageID`（用于下一页的游标）。

### 游标分页查询（第二页）
```go
if history.HasMore {
    history2, err := mgr.GetSessionHistoryMessageList(ctx, &manager.GetSessionHistoryRequest{
        PageSize:      10,
        LastMessageID: history.LastMessageID,
    })
}
```
**说明**: 使用上一页返回的 `LastMessageID` 作为游标获取下一页数据，这是典型的游标分页模式。

## 数据流

```
AK/SK 环境变量
  ↓
AuthCode (GetAuthCode)
  ↓
SDK Client (自动完成 Token 交换 + IM 登录)
  ↓
SingleAgentManager
  ↓
历史消息列表 (第一页: PageSize=10)
  ↓ (如果 HasMore=true)
历史消息列表 (第二页: LastMessageID=游标)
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
  
  // 3. 创建 SDK 客户端（自动认证）
  SDK客户端 = wuying.NewClient(AuthCode=AuthCode, 配置=nil)
  defer SDK客户端.Close()
  
  // 4. 构建管理器
  管理器 = SDK客户端.BuildSingleAgentManager()
  
  // 5. 获取第一页历史消息
  历史消息 = 管理器.GetSessionHistoryMessageList(PageSize=10)
  打印("总消息数: " + 历史消息.Total + ", 有更多: " + 历史消息.HasMore)
  遍历 历史消息.Messages:
    打印("[序号] " + 消息.Role + ": " + 消息.Content)
  
  // 6. 如果有更多，获取第二页
  如果 历史消息.HasMore:
    第二页 = 管理器.GetSessionHistoryMessageList(
      PageSize=10,
      LastMessageID=历史消息.LastMessageID
    )
    打印("第二页消息数: " + len(第二页.Messages))
    遍历 第二页.Messages:
      打印("[序号] " + 消息.Role + ": " + 消息.Content)
```

## 输出示例

```
=== Step 1: GetAuthCode ===
AuthCode: abc123def456...

=== Step 2: Create SDK Client ===
SDK client created successfully!

=== Step 3: Build SingleAgentManager ===
Manager initialized successfully!

=== Step 4: GetSessionHistoryMessageList ===
Total messages: 25, HasMore: true
  [1] user: Hello, how are you?
  [2] assistant: I'm doing well, thank you for asking!
  [3] user: Can you help me with a task?
  [4] assistant: Of course! What task would you like help with?
  [5] user: I need to analyze some data.
  [6] assistant: I'd be happy to help with data analysis.
  [7] user: Let me share the details.
  [8] assistant: Please go ahead and share the data.
  [9] user: Here is the first dataset...
  [10] assistant: I can see the data structure.

=== Fetching second page ===
Page 2 messages: 10, HasMore: true
  [1] user: Can you summarize the findings?
  [2] assistant: Based on the analysis...
  [3] user: What about the trends?
  [4] assistant: The trends show...
  [5] user: Interesting observations.
  [6] assistant: Yes, there are several key insights.
  [7] user: Can you visualize this?
  [8] assistant: I can describe the visualization...
  [9] user: That helps a lot.
  [10] assistant: Glad I could help!

=== Test Completed ===
```

## 注意事项

1. **资源清理**: 必须调用 `defer client.Close()` 来释放 IM 连接和相关资源
2. **游标分页**: 使用 `LastMessageID` 作为游标，而不是传统的 offset/limit 分页
3. **自动认证**: SDK 客户端内部自动完成完整的认证链，无需手动调用底层 API
4. **默认配置**: 传入 `nil` 作为配置参数时使用 SDK 默认配置
5. **EndUserId 固定**: 示例中使用固定的 EndUserId "fengyu"，生产环境应使用实际用户 ID
6. **错误处理**: 第二页查询使用 `fmt.Printf` 而非 `log.Fatalf`，允许部分失败继续执行

## 变体用法

### 自定义 IM 数据存储路径
```go
client, err := wuying.NewClient(
    wuying.ClientOptions{AuthCode: authCode},
    &config.UserConfig{
        IMDataDir: "/path/to/custom/im-data",
    },
)
```

### 遍历所有历史消息
```go
var allMessages []*model.Message
var lastMessageID string
for {
    history, err := mgr.GetSessionHistoryMessageList(ctx, &manager.GetSessionHistoryRequest{
        PageSize:      20,
        LastMessageID: lastMessageID,
    })
    if err != nil || len(history.Messages) == 0 {
        break
    }
    allMessages = append(allMessages, history.Messages...)
    if !history.HasMore {
        break
    }
    lastMessageID = history.LastMessageID
}
```

### 调整分页大小
```go
// 获取更大批量的消息
history, _ := mgr.GetSessionHistoryMessageList(ctx, &manager.GetSessionHistoryRequest{
    PageSize: 50,  // 默认 10，可调整为更大的值
})
```
