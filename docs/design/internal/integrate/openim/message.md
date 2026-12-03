# OpenIM Message 模块文档

## 文件概述

**对应源文件**: `/Users/zhaowenqiang/AI/wuying-sdk/wuying-sdk-go/internal/integrate/openim/message.go`

`message.go` 提供了 OpenIM 即时消息的发送和历史消息查询功能。该模块是 OpenIM 集成的核心组件之一，封装了 OpenIM SDK 的消息相关 API，包括：

- 发送文本消息（单聊/群聊）
- 获取历史消息列表（游标分页）
- 异步回调处理机制

所有操作都通过 `Client` 类型的方法调用，内部使用 OpenIM SDK 的 `open_im_sdk` 包进行底层通信。

---

## 类型定义

### historyMsgCallback

```go
type historyMsgCallback struct {
    err   error
    data  string
    isEnd bool
    done  chan struct{}
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| err | error | 操作错误信息 |
| data | string | 返回的历史消息 JSON 字符串 |
| isEnd | bool | 是否已到达历史消息末尾 |
| done | chan struct{} | 异步完成信号通道 |

**说明**: 用于处理获取历史消息列表的异步回调。当 OpenIM SDK 异步返回结果时，通过 `OnSuccess` 或 `OnError` 设置对应字段并关闭 `done` 通道，通知调用方操作完成。

---

### sendMsgCallback

```go
type sendMsgCallback struct {
    err    error
    done   chan struct{}
    logger *slog.Logger
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| err | error | 操作错误信息 |
| done | chan struct{} | 异步完成信号通道 |
| logger | *slog.Logger | 日志记录器 |

**说明**: 用于处理发送消息的异步回调。实现了 `open_im_sdk_callback.SendMsgCallBack` 接口，包含 `OnError`、`OnSuccess` 和 `OnProgress` 三个回调方法。

---

## 方法说明

### SendTextMessage()

```go
func (c *Client) SendTextMessage(ctx context.Context, recvID, groupID, text string) error
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文，用于追踪和操作 ID |
| recvID | string | 接收者用户 ID（单聊时使用，群聊时留空） |
| groupID | string | 群组 ID（群聊时使用，单聊时留空） |
| text | string | 要发送的文本消息内容 |

**返回值**:

| 类型 | 说明 |
|------|------|
| error | 发送失败时返回错误；成功返回 nil |

**功能描述**: 向指定用户或群组发送文本消息。支持单聊和群聊两种模式，通过 `recvID` 和 `groupID` 参数区分。

**关键流程**:

1. 使用 `open_im_sdk.CreateTextMessage` 创建文本消息 JSON
2. 如果创建失败，返回 `ErrCodeIMSendFailed` 错误
3. 如果是群聊（`groupID != ""`），修改消息 JSON 中的 `sessionType` 为 3（群聊），并添加 `groupID` 字段
4. 创建 `sendMsgCallback` 回调对象
5. 调用 `open_im_sdk.SendMessage` 异步发送消息
6. 阻塞等待 `<-callback.done`，直到回调完成
7. 检查回调错误，包装为 `model.SDKError` 返回

---

### GetAdvancedHistoryMessageList()

```go
func (c *Client) GetAdvancedHistoryMessageList(ctx context.Context, conversationID, startClientMsgID string, count int) (string, bool, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文，用于追踪和操作 ID |
| conversationID | string | 会话 ID（如群聊的群组 ID） |
| startClientMsgID | string | 起始消息 ID（空字符串表示从最新消息开始） |
| count | int | 要获取的消息数量 |

**返回值**:

| 类型 | 说明 |
|------|------|
| string | 历史消息列表的 JSON 字符串 |
| bool | 是否已到达历史消息末尾（isEnd） |
| error | 查询失败时返回错误；成功返回 nil |

**功能描述**: 获取指定会话的历史消息列表，支持游标分页。通过 `startClientMsgID` 指定起始位置，实现向前翻页查询历史消息。

**关键流程**:

1. 构建查询参数 map：`conversationID`、`startClientMsgID`、`count`、`viewType`（固定为 0）
2. 将参数序列化为 JSON
3. 创建 `historyMsgCallback` 回调对象
4. 调用 `open_im_sdk.GetAdvancedHistoryMessageList` 异步查询
5. 阻塞等待 `<-callback.done`
6. 检查回调错误，包装为 `model.SDKError` 返回
7. 返回消息 JSON 数据、是否结束标志

---

## 回调方法

### historyMsgCallback.OnError()

```go
func (c *historyMsgCallback) OnError(errCode int32, errMsg string)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| errCode | int32 | 错误码 |
| errMsg | string | 错误消息 |

**功能**: 设置错误信息并关闭 done 通道，通知等待的调用方操作失败。

---

### historyMsgCallback.OnSuccess()

```go
func (c *historyMsgCallback) OnSuccess(data string)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| data | string | 历史消息 JSON 数据 |

**功能**: 保存返回数据并关闭 done 通道，通知等待的调用方操作成功。

---

### sendMsgCallback.OnError()

```go
func (c *sendMsgCallback) OnError(errCode int32, errMsg string)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| errCode | int32 | 错误码 |
| errMsg | string | 错误消息 |

**功能**: 记录调试日志，设置错误信息并关闭 done 通道。

---

### sendMsgCallback.OnSuccess()

```go
func (c *sendMsgCallback) OnSuccess(data string)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| data | string | 发送成功后的响应数据 |

**功能**: 记录调试日志并关闭 done 通道。

---

### sendMsgCallback.OnProgress()

```go
func (c *sendMsgCallback) OnProgress(progress int)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| progress | int | 发送进度（百分比） |

**功能**: 空实现，当前不处理发送进度。

---

## 伪代码示例

### 发送单聊消息

```
ctx = context.Background()
recv_id = "user_123"
group_id = ""  // 单聊留空
text = "你好！"

err = client.SendTextMessage(ctx, recv_id, group_id, text)

if err != nil {
    // 处理错误: err.Code, err.Message
    print("发送失败:", err)
} else {
    print("发送成功")
}
```

### 发送群聊消息

```
ctx = context.Background()
recv_id = ""  // 群聊留空
group_id = "group_456"
text = "大家好！"

err = client.SendTextMessage(ctx, recv_id, group_id, text)

// 内部流程:
// 1. 创建文本消息 JSON
// 2. 修改 JSON: sessionType = 3, groupID = "group_456"
// 3. 异步发送，等待回调
// 4. 返回结果
```

### 获取历史消息

```
ctx = context.Background()
conversation_id = "sg_320038364"
start_msg_id = ""  // 空表示从最新开始
count = 20

data, is_end, err = client.GetAdvancedHistoryMessageList(ctx, conversation_id, start_msg_id, count)

if err != nil {
    print("查询失败:", err)
} else {
    // data 是 JSON 字符串，需要反序列化
    messages = json.Unmarshal(data)
    print("获取到", len(messages), "条消息")
    print("是否到底:", is_end)
    
    // 分页获取下一页
    if !is_end && len(messages) > 0 {
        next_start_id = messages[len(messages)-1].ClientMsgID
        data2, is_end2, err2 = client.GetAdvancedHistoryMessageList(
            ctx, conversation_id, next_start_id, count
        )
    }
}
```

---

## 注意事项

1. **阻塞等待**: 所有方法内部都使用 `<-callback.done` 阻塞等待异步回调完成，对外表现为同步调用
2. **单聊/群聊区分**: 发送消息时，单聊传 `recvID`，群聊传 `groupID`，两者互斥
3. **群聊 sessionType**: 群聊消息的 `sessionType` 硬编码为 3，这是 OpenIM 的约定
4. **JSON 处理**: 群聊消息需要通过反序列化-修改-重新序列化的方式添加群聊字段，存在一定性能开销
5. **错误包装**: 所有错误都统一包装为 `model.SDKError`，包含 `Code`（数字错误码）、`CodeStr`（错误码字符串）和 `Message`（详细消息）
6. **日志级别**: 发送消息的成功/失败日志使用 `Debug` 级别，生产环境默认不输出
7. **分页机制**: 历史消息使用游标分页（基于 `startClientMsgID`），而非传统的 offset/limit 分页
