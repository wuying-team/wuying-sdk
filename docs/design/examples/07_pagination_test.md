# 07_pagination_test - 游标分页测试

## 文件概述

**对应源码**: `wuying-sdk-go/examples/07_pagination_test/main.go`

本示例专门测试基于游标的分页功能，通过循环获取多页历史消息，演示游标分页的正确使用方式。与 02_sdk_client 和 03_group_queries 中的简单分页不同，此示例使用循环自动遍历多个页面，是理解和验证分页行为的专门测试。

**测试的 API**:
- GetAuthCode（AK/SK 签名）
- wuying.NewClient（SDK 客户端创建）
- BuildSingleAgentManager（构建单 Agent 管理器）
- GetSessionHistoryMessageList（基于游标的分页消息查询）

**适用场景**:
- 验证游标分页的正确性和可靠性
- 测试多页数据遍历
- 理解游标分页与 offset/limit 分页的区别
- 调试分页相关问题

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
- 存在足够的历史消息用于分页测试（建议至少 15 条以上）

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
[步骤 5] 游标分页测试循环
  ├─ 初始化: PageSize=5, lastMessageID="", pageNum=1
  ├─ 循环条件: HasMore=true 且 pageNum<3 (演示限制)
  │   ↓
  │   打印当前页号
  │   ↓
  │   构造请求 {PageSize=5, LastMessageID=游标}
  │   ↓
  │   调用 GetSessionHistoryMessageList
  │   ↓
  │   打印: 消息数、总数、是否有更多
  │   ↓
  │   如果无消息: 跳出循环
  │   ↓
  │   遍历打印每条消息（序号、角色、时间、内容）
  │   ↓
  │   更新游标: lastMessageID = history.LastMessageID
  │   ↓
  │   pageNum++
  │   ↓
  │   检查: !HasMore 或 pageNum>=3 → 跳出循环
  └─ 循环结束
  ↓
[步骤 6] 关闭 SDK 客户端
  ↓
结束
```

## API 调用序列

| 步骤 | API/方法 | 客户端类型 | 签名方式 | 说明 |
|------|---------|-----------|---------|------|
| 1 | GetAuthCode | cloudapi.Client | AK/SK HMAC-SHA1 | 获取 AuthCode |
| 2 | NewClient | wuying.Client | 自动处理 | 创建 SDK 客户端 |
| 3 | BuildSingleAgentManager | wuying.Client | 内部调用 | 构建管理器 |
| 4 | GetSessionHistoryMessageList | manager | 内部 IM 调用 | 第 1 页（PageSize=5） |
| 5 | GetSessionHistoryMessageList | manager | 内部 IM 调用 | 第 2 页（LastMessageID=游标） |
| 6 | GetSessionHistoryMessageList | manager | 内部 IM 调用 | 第 3 页（LastMessageID=游标） |

## 关键代码段说明

### 分页循环初始化
```go
pageSize := 5
var lastMessageID string
pageNum := 1
```
**说明**: 设置每页 5 条消息（较小的值便于观察分页效果），`lastMessageID` 初始为空字符串表示从第一页开始，`pageNum` 用于跟踪当前页号。

### 分页循环主体
```go
for {
    fmt.Printf("\n--- Page %d ---\n", pageNum)

    req := &manager.GetSessionHistoryRequest{
        PageSize:      pageSize,
        LastMessageID: lastMessageID,
    }

    history, err := mgr.GetSessionHistoryMessageList(ctx, req)
    if err != nil {
        fmt.Printf("GetSessionHistoryMessageList failed: %v\n", err)
        break
    }

    fmt.Printf("Messages: %d, Total: %d, HasMore: %v\n",
        len(history.Messages), history.Total, history.HasMore)

    if len(history.Messages) == 0 {
        fmt.Println("No more messages")
        break
    }

    for i, msg := range history.Messages {
        fmt.Printf("  [%d] %s (%s): %s\n",
            i+1, msg.Role, msg.Timestamp.Format("15:04:05"), msg.Content)
    }

    // Update cursor for next page
    lastMessageID = history.LastMessageID

    // Stop if no more messages or after 3 pages for demo
    if !history.HasMore || pageNum >= 3 {
        fmt.Println("\nPagination test completed")
        break
    }

    pageNum++
}
```
**说明**: 这是游标分页的核心实现。每次循环使用上一次的 `LastMessageID` 作为游标获取下一页。循环终止条件有三个：发生错误、没有更多消息、或达到演示限制（3 页）。

### 消息详细展示
```go
for i, msg := range history.Messages {
    fmt.Printf("  [%d] %s (%s): %s\n",
        i+1, msg.Role, msg.Timestamp.Format("15:04:05"), msg.Content)
}
```
**说明**: 每条消息显示序号、角色、时间戳（时分秒格式）和内容。时间戳有助于理解消息的时间顺序。

### 游标更新
```go
lastMessageID = history.LastMessageID
```
**说明**: 每次查询后必须更新游标为最新返回的 `LastMessageID`，这是游标分页的关键步骤。使用旧的游标会导致数据重复或遗漏。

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
┌─────────────────── 分页循环 ───────────────────┐
│                                                 │
│  GetSessionHistoryMessageList(PageSize=5)       │
│       ↓                                         │
│  响应 {Messages, Total, HasMore, LastMessageID} │
│       ↓                                         │
│  打印消息列表                                    │
│       ↓                                         │
│  更新游标: lastMessageID = LastMessageID        │
│       ↓                                         │
│  检查: HasMore && pageNum < 3                   │
│       ↓ (是)                                    │
│  pageNum++ → 回到循环开头                        │
│       ↓ (否)                                    │
│  跳出循环                                        │
└─────────────────────────────────────────────────┘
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
  
  // 5. 游标分页测试
  PageSize = 5
  lastMessageID = ""
  pageNum = 1
  
  循环:
    打印("--- 第 " + pageNum + " 页 ---")
    
    历史 = 管理器.GetSessionHistoryMessageList(
      PageSize=PageSize,
      LastMessageID=lastMessageID
    )
    
    如果 错误:
      打印错误
      跳出循环
    
    打印("消息数: " + len(历史.Messages) +
         ", 总数: " + 历史.Total +
         ", 有更多: " + 历史.HasMore)
    
    如果 len(历史.Messages) == 0:
      打印("没有更多消息")
      跳出循环
    
    遍历 历史.Messages:
      打印("[序号] 角色 (时间): 内容")
    
    // 更新游标
    lastMessageID = 历史.LastMessageID
    
    // 检查终止条件
    如果 !历史.HasMore 或 pageNum >= 3:
      打印("分页测试完成")
      跳出循环
    
    pageNum++
```

## 输出示例

```
=== Step 1: GetAuthCode ===
AuthCode: abc123def456...

=== Step 2: Create SDK Client ===
SDK client created successfully!

=== Step 3: Build SingleAgentManager ===
Manager initialized successfully!

=== Step 4: Test Cursor-Based Pagination ===

--- Page 1 ---
Messages: 5, Total: 15, HasMore: true
  [1] user (10:00:01): 你好，请帮我分析一下数据
  [2] assistant (10:00:05): 好的，请提供需要分析的数据
  [3] user (10:00:15): 这是上个月的销售报表
  [4] assistant (10:00:20): 我看到销售额环比增长了 15%
  [5] user (10:00:30): 能详细说一下各个产品的表现吗？

--- Page 2 ---
Messages: 5, Total: 15, HasMore: true
  [1] assistant (10:00:35): 产品 A 增长 25%，产品 B 增长 10%
  [2] user (10:00:45): 产品 C 呢？
  [3] assistant (10:00:50): 产品 C 下降了 5%，需要关注
  [4] user (10:01:00): 有什么改进建议？
  [5] assistant (10:01:05): 建议加强产品 C 的市场推广

--- Page 3 ---
Messages: 5, Total: 15, HasMore: false
  [1] user (10:01:15): 谢谢你的分析
  [2] assistant (10:01:20): 不客气，有其他问题随时问我
  [3] user (10:01:30): 好的，下次再聊
  [4] assistant (10:01:35): 再见！
  [5] user (10:01:40): 再见

Pagination test completed

=== Test Completed ===
```

## 注意事项

1. **游标更新时机**: 必须在每次查询后立即更新 `lastMessageID`，否则会导致数据重复
2. **演示限制**: 示例中限制最多获取 3 页（`pageNum >= 3`），用于演示目的，生产环境应去掉此限制
3. **PageSize 选择**: 设置为 5 便于观察分页效果，实际使用可设置为 10-50
4. **Total 字段**: `history.Total` 表示总消息数，但可能随新消息到达而变化
5. **空页处理**: 如果某页返回空消息列表，说明已无更多数据，应终止循环
6. **HasMore 标志**: `HasMore=false` 表示已到达最后一页
7. **错误处理**: 分页过程中发生错误应记录错误并安全退出循环
8. **并发安全**: 如果在分页过程中有新消息到达，可能影响分页结果

## 变体用法

### 获取所有页（无限制）
```go
pageNum := 1
for {
    history, err := mgr.GetSessionHistoryMessageList(ctx, &manager.GetSessionHistoryRequest{
        PageSize:      10,
        LastMessageID: lastMessageID,
    })
    if err != nil || len(history.Messages) == 0 || !history.HasMore {
        break
    }
    lastMessageID = history.LastMessageID
    pageNum++
}
fmt.Printf("共获取 %d 页\n", pageNum)
```

### 收集所有消息
```go
var allMessages []*model.Message
lastMessageID := ""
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
fmt.Printf("共收集 %d 条消息\n", len(allMessages))
```

### 自定义 PageSize
```go
// 测试不同 PageSize 的效果
pageSizes := []int{1, 3, 5, 10, 20}
for _, size := range pageSizes {
    history, _ := mgr.GetSessionHistoryMessageList(ctx, &manager.GetSessionHistoryRequest{
        PageSize: size,
    })
    fmt.Printf("PageSize=%d: 返回 %d 条消息\n", size, len(history.Messages))
}
```

### 分页进度显示
```go
pageNum := 1
for {
    history, _ := mgr.GetSessionHistoryMessageList(ctx, &manager.GetSessionHistoryRequest{
        PageSize:      10,
        LastMessageID: lastMessageID,
    })
    // 计算进度
    progress := float64(len(allMessages)) / float64(history.Total) * 100
    fmt.Printf("进度: %.1f%% (%d/%d)\n", progress, len(allMessages), history.Total)
    
    if !history.HasMore {
        break
    }
    lastMessageID = history.LastMessageID
    pageNum++
}
```

### 带超时保护的分页
```go
ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
defer cancel()

lastMessageID := ""
pageNum := 1
for {
    select {
    case <-ctx.Done():
        fmt.Println("分页超时")
        return
    default:
    }
    
    history, err := mgr.GetSessionHistoryMessageList(ctx, &manager.GetSessionHistoryRequest{
        PageSize:      10,
        LastMessageID: lastMessageID,
    })
    if err != nil || !history.HasMore {
        break
    }
    lastMessageID = history.LastMessageID
    pageNum++
}
```
