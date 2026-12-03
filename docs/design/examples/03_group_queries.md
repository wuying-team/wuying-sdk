# 03_group_queries - 群组和会话查询

## 文件概述

**对应源码**: `wuying-sdk-go/examples/03_group_queries/main.go`

本示例演示了会话和群组相关的查询操作，包括获取历史消息列表和演示游标分页功能。与 02_sdk_client 类似，但更专注于查询场景的验证。

**测试的 API**:
- GetAuthCode（AK/SK 签名）
- wuying.NewClient（SDK 客户端创建）
- BuildSingleAgentManager（构建单 Agent 管理器）
- GetSessionHistoryMessageList（会话历史消息查询，支持游标分页）

**适用场景**:
- 查询会话历史消息
- 验证游标分页功能
- 理解会话数据结构和消息格式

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
- 存在历史会话数据（否则查询结果为空）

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
[步骤 5] 获取历史消息（第一页）
  ├─ 输入: PageSize=10
  └─ 输出: 消息列表、Total、HasMore、LastMessageID
  ↓
[步骤 6] (可选) 演示分页 - 获取下一页
  ├─ 条件: HasMore=true
  ├─ 输入: PageSize=10, LastMessageID=上页返回值
  └─ 输出: 第二页消息列表
  ↓
[步骤 7] 关闭 SDK 客户端
  ↓
结束
```

## API 调用序列

| 步骤 | API/方法 | 客户端类型 | 签名方式 | 说明 |
|------|---------|-----------|---------|------|
| 1 | GetAuthCode | cloudapi.Client | AK/SK HMAC-SHA1 | 获取 AuthCode |
| 2 | NewClient | wuying.Client | 自动处理 | 创建 SDK 客户端 |
| 3 | BuildSingleAgentManager | wuying.Client | 内部调用 | 构建管理器 |
| 4 | GetSessionHistoryMessageList | manager | 内部 IM 调用 | 查询历史消息（第一页） |
| 5 | GetSessionHistoryMessageList | manager | 内部 IM 调用 | 查询历史消息（第二页，可选） |

## 关键代码段说明

### 获取历史消息
```go
history, err := mgr.GetSessionHistoryMessageList(ctx, &manager.GetSessionHistoryRequest{
    PageSize: 10,
})
```
**说明**: 获取会话的历史消息列表。`PageSize` 参数控制每页返回的消息数量。返回结果包含消息列表、总消息数（`Total`）、是否有更多消息（`HasMore`）和用于下一页查询的游标（`LastMessageID`）。

### 遍历消息列表
```go
for i, msg := range history.Messages {
    fmt.Printf("  [%d] %s: %s\n", i+1, msg.Role, msg.Content)
}
```
**说明**: 遍历消息列表，打印每条消息的序号、角色（user/assistant）和内容。消息按时间顺序返回。

### 游标分页演示
```go
if history.HasMore {
    fmt.Println("\nFetching next page...")
    history2, err := mgr.GetSessionHistoryMessageList(ctx, &manager.GetSessionHistoryRequest{
        PageSize:      10,
        LastMessageID: history.LastMessageID,
    })
}
```
**说明**: 使用上一页返回的 `LastMessageID` 作为游标获取下一页数据。这是基于游标的分页模式，相比传统的 offset/limit 分页，在大数据量下性能更好。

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
GetSessionHistoryMessageList (PageSize=10)
  ↓
历史消息响应 {Messages, Total, HasMore, LastMessageID}
  ↓ (如果 HasMore=true)
GetSessionHistoryMessageList (LastMessageID=游标)
  ↓
第二页历史消息响应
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
  
  // 5. 查询历史消息
  历史消息 = 管理器.GetSessionHistoryMessageList(PageSize=10)
  打印("总消息数: " + 历史消息.Total + ", 有更多: " + 历史消息.HasMore)
  
  // 6. 打印消息
  遍历 历史消息.Messages:
    打印("[序号] " + 消息.Role + ": " + 消息.Content)
  
  // 7. 如果有更多消息，获取下一页
  如果 历史消息.HasMore:
    打印("获取下一页...")
    第二页 = 管理器.GetSessionHistoryMessageList(
      PageSize=10,
      LastMessageID=历史消息.LastMessageID
    )
    打印("第二页: " + len(第二页.Messages) + " 条消息, 有更多: " + 第二页.HasMore)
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
Total messages: 18, HasMore: true
  [1] user: 你好，请帮我分析一下数据
  [2] assistant: 好的，请告诉我需要分析什么数据
  [3] user: 这是上个月的销售数据
  [4] assistant: 我看到数据包含销售额、客户数等指标
  [5] user: 能总结一下趋势吗？
  [6] assistant: 整体趋势是上升的，月增长率约 15%
  [7] user: 哪些产品表现最好？
  [8] assistant: 产品 A 和 B 表现突出，占总销售额的 60%
  [9] user: 有什么改进建议？
  [10] assistant: 建议重点关注产品 C 的市场推广

Fetching next page...
Page 2: 8 messages, HasMore: false
  [1] user: 谢谢你的分析
  [2] assistant: 不客气，有其他问题随时问我
  [3] user: 好的，再见
  [4] assistant: 再见，祝你工作顺利！

=== Test Completed ===
```

## 注意事项

1. **空结果处理**: 如果没有历史消息，`history.Messages` 将为空列表
2. **游标有效性**: `LastMessageID` 是一次性游标，每次查询后需要更新为最新返回的游标
3. **PageSize 限制**: PageSize 不宜设置过大，建议保持在 10-50 之间
4. **消息顺序**: 消息按时间顺序返回，最早的消息在前
5. **角色类型**: 消息角色通常为 `user`（用户发送）或 `assistant`（Agent 回复）
6. **性能考虑**: 大量历史消息建议使用分页查询，避免一次性加载全部数据

## 变体用法

### 获取特定数量的历史消息
```go
// 只获取最新的 5 条消息
history, _ := mgr.GetSessionHistoryMessageList(ctx, &manager.GetSessionHistoryRequest{
    PageSize: 5,
})
```

### 获取所有历史消息（完整遍历）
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
fmt.Printf("共获取 %d 条消息\n", len(allMessages))
```

### 按角色过滤消息
```go
history, _ := mgr.GetSessionHistoryMessageList(ctx, &manager.GetSessionHistoryRequest{
    PageSize: 20,
})
// 在客户端过滤只保留用户消息
userMessages := []*model.Message{}
for _, msg := range history.Messages {
    if msg.Role == "user" {
        userMessages = append(userMessages, msg)
    }
}
```

### 查询最近的对话上下文
```go
// 获取最近的 20 条消息作为对话上下文
history, _ := mgr.GetSessionHistoryMessageList(ctx, &manager.GetSessionHistoryRequest{
    PageSize: 20,
})
// 可用于构建上下文传递给新的对话
contextMessages := history.Messages
```
