# OpenIM User 模块文档

## 文件概述

**对应源文件**: `/Users/zhaowenqiang/AI/wuying-sdk/wuying-sdk-go/internal/integrate/openim/user.go`

`user.go` 提供了 OpenIM 用户相关的查询功能，包括：

- 获取会话列表（分页）
- 获取当前登录用户的个人信息
- **订阅用户在线状态**（2026-04-18 新增）

该模块是 OpenIM 集成的用户信息查询组件，所有操作通过 `Client` 类型的方法调用，采用异步回调模式。

---

## 类型定义

### dataCallback

```go
type dataCallback struct {
    err  error
    data string
    done chan struct{}
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| err | error | 操作错误信息 |
| data | string | 返回的响应数据（JSON 字符串） |
| done | chan struct{} | 异步完成信号通道 |

**说明**: 通用的数据回调结构体，用于捕获 OpenIM SDK 异步操作的结果。适用于返回 JSON 字符串的 API 调用。

---

## 方法说明

### GetConversationList()

```go
func (c *Client) GetConversationList(ctx context.Context, offset, count int) (string, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文，用于追踪和操作 ID |
| offset | int | 分页偏移量（从第几条开始） |
| count | int | 每页数量 |

**返回值**:

| 类型 | 说明 |
|------|------|
| string | 会话列表的 JSON 字符串 |
| error | 查询失败时返回错误；成功返回 nil |

**功能描述**: 获取当前用户的会话列表，支持分页查询。

**关键流程**:

1. 创建 `dataCallback` 回调对象
2. 调用 `open_im_sdk.GetConversationListSplit` 异步查询
3. 阻塞等待 `<-callback.done`
4. 检查回调错误，返回标准 error（使用 `fmt.Errorf` 包装）
5. 返回会话列表 JSON 字符串

---

### GetSelfUserInfo()

```go
func (c *Client) GetSelfUserInfo(ctx context.Context) (string, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文，用于追踪和操作 ID |

**返回值**:

| 类型 | 说明 |
|------|------|
| string | 当前用户信息的 JSON 字符串 |
| error | 查询失败时返回错误；成功返回 nil |

**功能描述**: 获取当前登录用户的个人信息。

**关键流程**:

1. 创建 `dataCallback` 回调对象
2. 调用 `open_im_sdk.GetSelfUserInfo` 异步查询
3. 阻塞等待 `<-callback.done`
4. 检查回调错误，返回标准 error
5. 返回用户信息 JSON 字符串

---

### SubscribeUsersStatus()  ⭐ 新增

```go
func (c *Client) SubscribeUsersStatus(ctx context.Context, userIDs []string) (string, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文，用于追踪和操作 ID |
| userIDs | []string | 要订阅的用户 ID 列表 |

**返回值**:

| 类型 | 说明 |
|------|------|
| string | **订阅结果 JSON 字符串，已包含当前状态列表** |
| error | 订阅失败时返回错误；成功返回 nil |

**功能描述**: 订阅指定用户的在线状态，并**立即返回当前状态列表**。

**关键流程**:

1. 将 userIDs 序列化为 JSON
2. 创建 `dataCallback` 回调对象
3. 调用 `open_im_sdk.SubscribeUsersStatus` 异步订阅
4. 阻塞等待 `<-callback.done`
5. 检查回调错误，返回标准 error
6. **返回的 data 已包含状态列表**，格式如下：

```json
[
  {
    "userID": "agi-08sk9cwfsrpeqqeoj",
    "status": 0,
    "platformIDs": null
  },
  {
    "userID": "agi-xxxxxxxxxxxxxxx",
    "status": 1,
    "platformIDs": [1]
  }
]
```

**状态值说明**:
- `status: 0` = 离线
- `status: 1` = 在线
- `platformIDs`: 登录的平台 ID 列表（1 表示 Web 端）

**重要提示**: 
- ✅ `SubscribeUsersStatus` 的返回值**已包含状态列表**，无需再调用 `GetSubscribeUsersStatus`
- 参考 eds-jvs-fe 实现：一次调用完成订阅和获取状态
- 如果 OpenIM 版本不支持此 API（返回 404），调用方应优雅降级处理

---

## 回调方法

### dataCallback.OnError()

```go
func (c *dataCallback) OnError(errCode int32, errMsg string)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| errCode | int32 | 错误码 |
| errMsg | string | 错误消息 |

**功能**: 将错误码和错误消息格式化为 error，设置到 `err` 字段，并关闭 done 通道（带 nil 检查）。

---

### dataCallback.OnSuccess()

```go
func (c *dataCallback) OnSuccess(data string)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| data | string | API 返回的 JSON 数据 |

**功能**: 将响应数据保存到 `data` 字段，并关闭 done 通道（带 nil 检查）。

---

## 伪代码示例

### 获取会话列表（第一页）

```
ctx = context.Background()
offset = 0
count = 20

data, err = client.GetConversationList(ctx, offset, count)

if err != nil {
    print("获取会话列表失败:", err)
} else {
    // data 是 JSON 字符串，需要反序列化
    conversations = json.Unmarshal(data)
    for conv in conversations {
        print("会话ID:", conv.ConversationID)
        print("会话类型:", conv.SessionType)  // 1=单聊, 3=群聊
        print("未读数:", conv.UnreadCount)
    }
}
```

### 分页获取会话列表

```
ctx = context.Background()
page_size = 20
page_num = 0

// 获取第一页
data, err = client.GetConversationList(ctx, 0, page_size)

// 获取第二页
if err == nil {
    offset = page_size  // 跳过前 20 条
    data2, err2 = client.GetConversationList(ctx, offset, page_size)
}
```

### 获取当前用户信息

```
ctx = context.Background()

data, err = client.GetSelfUserInfo(ctx)

if err != nil {
    print("获取用户信息失败:", err)
} else {
    // data 是 JSON 字符串，需要反序列化
    user = json.Unmarshal(data)
    print("用户ID:", user.UserID)
    print("昵称:", user.Nickname)
    print("头像:", user.FaceURL)
}
```

### 结合使用的典型场景

```
// 场景: 登录后初始化用户界面
func initUserProfile(client *openim.Client) {
    ctx = context.Background()
    
    // 1. 获取当前用户信息
    user_data, err = client.GetSelfUserInfo(ctx)
    if err != nil {
        print("获取用户信息失败")
        return
    }
    user = json.Unmarshal(user_data)
    display_name = user.Nickname
    
    // 2. 获取最近的会话列表
    conv_data, err = client.GetConversationList(ctx, 0, 10)
    if err != nil {
        print("获取会话列表失败")
        return
    }
    conversations = json.Unmarshal(conv_data)
    
    // 3. 渲染 UI
    render_user_profile(display_name, conversations)
}
```

### 订阅用户在线状态（2026-04-18 新增）

```
// 场景: 获取 Agent 列表时订阅并获取在线状态
func enrichAgentStatus(client *openim.Client, agents []*Agent) {
    ctx = context.Background()
    
    // 1. 提取所有 Agent 的 IMID
    imIDs = []string{}
    for agent in agents {
        if agent.IMID != "" {
            imIDs.append(agent.IMID)
        }
    }
    
    if len(imIDs) == 0 {
        return agents
    }
    
    // 2. 订阅并获取状态（一次调用完成）
    statusJSON, err = client.SubscribeUsersStatus(ctx, imIDs)
    if err != nil {
        print("订阅用户状态失败（API 可能不支持）:", err)
        return agents  // 优雅降级：返回原始 agents
    }
    
    // 3. 解析状态列表
    statusList = json.Unmarshal(statusJSON)
    statusMap = {}
    for status in statusList {
        if status.Status == 1 {
            statusMap[status.UserID] = "online"
        } else {
            statusMap[status.UserID] = "offline"
        }
    }
    
    // 4. 更新 Agent 状态
    for agent in agents {
        if agent.IMID in statusMap {
            agent.Status = statusMap[agent.IMID]
        }
    }
    
    return agents
}
```

### 实时监听用户状态变更

```
// 场景: 监听用户在线状态变更推送
func setupStatusListener(sdk *OpenIMSDK) {
    sdk.setUserListener((event, data) => {
        if event === "onUserStatusChanged" {
            statusList = json.Unmarshal(data)
            for status in statusList {
                userID = status.userID
                newStatus = status.status == 1 ? "online" : "offline"
                print("用户", userID, "状态变更为:", newStatus)
                
                // 更新 UI 或缓存
                updateUserStatusInCache(userID, newStatus)
            }
        }
    })
}
```

---

## 注意事项

1. **返回值类型**: 本模块的方法返回原始 JSON 字符串，调用方需要自行反序列化为结构体
2. **错误处理差异**: 与 `message.go` 和 `group.go` 不同，本模块使用标准 `fmt.Errorf` 包装错误，而非 `model.SDKError`
3. **异步转同步**: 所有方法内部使用 `<-callback.done` 阻塞等待，对外表现为同步调用
4. **空值安全**: `OnError` 和 `OnSuccess` 中对 `done` 通道进行了 nil 检查
5. **接口校验**: 通过 `var _ open_im_sdk_callback.Base = (*dataCallback)(nil)` 确保编译时接口实现正确
6. **分页参数**: `offset` 和 `count` 用于分页，`offset` 表示跳过多少条，`count` 表示返回多少条
7. **会话类型**: 会话 JSON 中的 `SessionType` 字段：1=单聊，2=群聊通知，3=群聊
8. **轻量设计**: `dataCallback` 是通用回调，不解析具体数据结构，保持灵活性和复用性
9. **SubscribeUsersStatus（2026-04-18 新增）**:
   - ✅ 返回值**已包含状态列表**，无需再调用 `GetSubscribeUsersStatus`
   - 参考 eds-jvs-fe 实现，一次调用完成订阅和获取状态
   - 状态值：`0` = 离线，`1` = 在线
   - 如果 OpenIM 版本不支持此 API（返回 404），应优雅降级处理，不影响主流程
   - 实时状态变更通过 `setUserListener` 监听 `onUserStatusChanged` 事件
