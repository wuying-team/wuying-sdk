# MessageRoutes 逻辑文档

## 文件概述

`message_routes.go` 实现了消息相关的路由方法，包括发送文本消息、获取会话历史消息列表和获取群组信息。消息操作通过 OpenIM 客户端完成，历史消息获取支持基于游标的分页，并包含消息过滤（流式消息中间状态）和去重逻辑。

**文件路径**: `internal/router/message_routes.go`

## 依赖导入

```go
import (
    "context"
    "encoding/json"
    "fmt"
    "sort"
    "strings"
    "time"

    "github.com/aliyun/wuying-sdk-go/model"
)
```

## 方法签名和说明

### GetGroupInfo

```go
func (r *CapabilityRouter) GetGroupInfo(ctx context.Context, groupIDs []string) ([]*model.GroupInfo, error)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `ctx context.Context` — 请求上下文<br>`groupIDs []string` — 群组 ID 列表 |
| **返回值** | `[]*model.GroupInfo` — 群组信息列表<br>`error` — 错误信息 |
| **功能描述** | 获取指定群组的详细信息。通过 OpenIM 客户端查询群组数据 |

#### 处理流程

1. 权限检查 `CapGetHistory`
2. 初始化 OpenIM 客户端
3. 调用 `GetSpecifiedGroupsInfo()` 获取群组信息
4. 将返回的群组数据映射到 `model.GroupInfo` 结构

### SendTextMessage

```go
func (r *CapabilityRouter) SendTextMessage(ctx context.Context, sessionID, content string) (*model.Message, error)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `ctx context.Context` — 请求上下文<br>`sessionID string` — 会话 ID（即 GroupID）<br>`content string` — 消息文本内容 |
| **返回值** | `*model.Message` — 发送的消息对象<br>`error` — 错误信息 |
| **功能描述** | 在指定会话中发送文本消息。通过 OpenIM 客户端发送，返回本地构造的消息对象 |

#### 处理流程

1. 权限检查 `CapSendMessage`
2. 初始化 OpenIM 客户端
3. 调用 `SendTextMessage(ctx, "", sessionID, content)` 发送消息（`recvID` 为空，因为是群组消息）
4. 构造并返回 `model.Message` 对象

### GetSessionHistoryMessageList

```go
func (r *CapabilityRouter) GetSessionHistoryMessageList(ctx context.Context, sessionID string, lastMessageID string, pageSize int) ([]*model.Message, int, string, bool, error)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `ctx context.Context` — 请求上下文<br>`sessionID string` — 会话 ID（即 ConversationID）<br>`lastMessageID string` — 上一页最后一条消息的 ID（游标），空字符串表示从最新开始<br>`pageSize int` — 每页消息数量 |
| **返回值** | `[]*model.Message` — 消息列表（按时间升序排列）<br>`int` — 当前页实际返回的消息数量<br>`string` — 下一页的游标（最后一条消息的 ID）<br>`bool` — 是否还有更多消息<br>`error` — 错误信息 |
| **功能描述** | 使用游标分页获取会话的历史消息。消息从新到旧获取，但返回时按时间升序排列。会自动过滤流式消息的中间状态并去重 |

#### 分页机制详解

```
用户请求: pageSize = N, lastMessageID = cursor

1. 每次获取 pageSize * 2 条消息（预留过滤和去重的空间）
2. 从 cursor 开始向前（向旧消息方向）获取
3. 过滤掉流式消息的中间块（is_streaming=true 且 is_run_final=false）
4. 去重（基于 clientMsgID）
5. 按时间升序排序
6. 取最新的 pageSize 条消息（从排序后数组的末尾截取）
7. 游标设置为当前页第一条消息的 ID（最旧的消息）
```

#### 消息过滤与去重规则

- **流式消息去重**: 同一个 `stream_group_id` 的流式消息可能有多个中间块（`is_run_final=false`）。SDK 会保留 `cumulative_length` 最大的那个中间块。当收到 `is_run_final=true` 的最终块时，直接加入结果并清除缓存的中间块。
- **循环内去重**: 在消息拉取循环中，非流式消息和最终流式块直接加入 `resultMsgs`，中间流式块缓存在 `bestStreamChunk` 中。循环结束后将剩余的最佳中间块 flush 到结果中。
- **消息标记**: 在去重阶段给流式消息打上 `_isStreamMsg` 标记，解析阶段根据标记正确区分消息类型，避免重复解析 `ex` 字段导致的类型误判。
- **去重**: 使用 `clientMsgID` 作为唯一标识进行去重

#### 时间戳解析

支持多种时间戳格式：
1. `sendTime` 字段（优先）
2. `createTime` 字段（备选）
3. 格式：`float64`（毫秒或秒）或 `string`（可解析的整数）
4. 判断逻辑：如果值 > 1e12，视为毫秒；否则视为秒

#### 角色判断

- 发送者昵称不等于 "user" 且不以前缀 "user_" 开头 → `MessageRoleAssistant`
- 否则 → `MessageRoleUser`

### 内部辅助方法

```go
func parseInt64(s string) (int64, error)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `s string` — 要解析的字符串 |
| **返回值** | `int64` — 解析后的整数<br>`error` — 解析错误 |
| **功能描述** | 将字符串解析为 int64 整数 |

```go
func getMessageTimestamp(msg map[string]interface{}) time.Time
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `msg map[string]interface{}` — 消息的原始 JSON 映射 |
| **返回值** | `time.Time` — 解析后的时间戳 |
| **功能描述** | 从消息映射中提取时间戳。优先使用 `sendTime`，备选 `createTime` |

## 权限检查流程

```
SendTextMessage 请求
    -> authType = container.Credential().Type()
    -> authChecker.Check(CapSendMessage, authType)
        -> 允许: [AuthTypeAuthCode]
    -> InitOpenIMClient()
    -> client.SendTextMessage("", sessionID, content)
    -> 构造 Message 对象返回
```

```
GetSessionHistoryMessageList 请求
    -> authType = container.Credential().Type()
    -> authChecker.Check(CapGetHistory, authType)
        -> 允许: [AuthTypeAuthCode]
    -> InitOpenIMClient()
    -> 循环获取消息（直到收集到足够数量或到达末尾）
        -> 过滤流式中间消息
        -> 去重
    -> 按时间升序排序
    -> 截取最新 pageSize 条
    -> 计算游标和 hasMore
    -> 解析消息为 model.Message 列表
    -> 返回结果
```

## 伪代码

```
METHOD SendTextMessage(ctx, sessionID, content) -> (message, error):
    // 1. 权限检查
    authType = container.Credential().Type()
    err = authChecker.Check(CapSendMessage, authType)
    IF err != nil:
        RETURN nil, err

    // 2. AuthCode 类型处理
    IF authType == AuthTypeAuthCode:
        // 2.1 初始化 OpenIM 客户端
        client, err = InitOpenIMClient()
        IF err != nil:
            RETURN nil, err

        // 2.2 发送消息（群组消息，recvID 为空）
        err = client.SendTextMessage(ctx, "", sessionID, content)
        IF err != nil:
            RETURN nil, err

        // 2.3 构造返回消息
        RETURN NEW Message{
            SessionID: sessionID,
            Role:      MessageRoleUser,
            Content:   content,
            Type:      MessageTypeText,
            Timestamp: NOW(),
        }, nil

    RETURN nil, errNotImplemented


METHOD GetSessionHistoryMessageList(ctx, sessionID, lastMessageID, pageSize) -> (messages, count, nextCursor, hasMore, error):
    // 1. 权限检查
    authType = container.Credential().Type()
    err = authChecker.Check(CapGetHistory, authType)
    IF err != nil:
        RETURN nil, 0, "", false, err

    // 2. AuthCode 类型处理
    IF authType == AuthTypeAuthCode:
        // 2.1 初始化客户端
        client, err = InitOpenIMClient()
        IF err != nil:
            RETURN nil, 0, "", false, err

        conversationID = sessionID
        allMsgs = []
        cursor = lastMessageID
        isEnd = false
        seenMsgIDs = {}  // 去重集合

        // 2.2 循环获取消息（游标分页）
        WHILE NOT isEnd AND len(allMsgs) < pageSize * 2:
            fetchCount = pageSize * 2
            data, isEnd, err = client.GetAdvancedHistoryMessageList(
                ctx, conversationID, cursor, fetchCount
            )
            IF err != nil:
                // 处理新创建会话未同步的情况
                IF err contains "record not found" OR "GetConversation failed":
                    RETURN [], 0, "", false, nil
                RETURN nil, 0, "", false, err

            // 2.3 解析响应
            resp = JSON.parse(data)
            IF len(resp.MessageList) == 0:
                BREAK

            // 更新游标
            IF resp.MessageList[0].clientMsgID EXISTS:
                cursor = resp.MessageList[0].clientMsgID

            // 2.4 过滤和去重
            FOR msg IN resp.MessageList:
                // 过滤流式中间消息
                IF msg.ex EXISTS:
                    exData = JSON.parse(msg.ex)
                    IF exData.is_streaming == true AND exData.is_run_final == false:
                        CONTINUE

                // 去重
                msgID = msg.clientMsgID
                IF seenMsgIDs[msgID] EXISTS:
                    CONTINUE
                seenMsgIDs[msgID] = true

                allMsgs.add(msg)

        // 2.5 按时间升序排序
        SORT allMsgs BY timestamp ASC

        // 2.6 取最新 pageSize 条
        msgs = allMsgs
        IF len(msgs) > pageSize:
            msgs = msgs[len(msgs) - pageSize : ]

        // 2.7 计算游标和 hasMore
        hasMore = NOT isEnd OR len(allMsgs) >= pageSize * 2
        nextCursor = ""
        IF len(msgs) > 0:
            nextCursor = msgs[0].clientMsgID  // 最旧的消息 ID

        // 2.8 解析消息
        result = []
        FOR msg IN msgs:
            content = msg.textElem.content
            role = MessageRoleUser
            IF msg.senderNickname != "user" AND NOT startsWith("user_"):
                role = MessageRoleAssistant

            timestamp = parseTimestamp(msg.sendTime OR msg.createTime)
            IF timestamp is invalid (year < 2020 OR year > 2030):
                logger.Warn("invalid timestamp")

            result.add(NEW Message{
                ID:        msg.clientMsgID,
                SessionID: sessionID,
                Role:      role,
                Content:   content,
                Type:      MessageTypeText,
                Sender:    msg.senderNickname,
                Timestamp: timestamp,
            })

        RETURN result, len(msgs), nextCursor, hasMore, nil

    RETURN nil, 0, "", false, errNotImplemented


METHOD GetGroupInfo(ctx, groupIDs) -> (groupInfos, error):
    // 1. 权限检查
    authType = container.Credential().Type()
    err = authChecker.Check(CapGetHistory, authType)
    IF err != nil:
        RETURN nil, err

    // 2. AuthCode 类型处理
    IF authType == AuthTypeAuthCode:
        client, err = InitOpenIMClient()
        IF err != nil:
            RETURN nil, err

        groups, err = client.GetSpecifiedGroupsInfo(ctx, groupIDs)
        IF err != nil:
            RETURN nil, err

        result = []
        FOR g IN groups:
            result.add(NEW GroupInfo{
                GroupID:   g.GroupID,
                GroupName: g.GroupName,
                Ex:        g.Ex,
            })

        RETURN result, nil

    RETURN nil, errNotImplemented
```

## 注意事项

1. **游标分页**: 使用 `lastMessageID` 作为游标实现分页，而不是传统的 offset。这种方式更适合消息列表这种数据量大的场景
2. **过度获取**: 每次获取 `pageSize * 2` 条消息，以补偿过滤和去重后可能不足的情况
3. **排序方向**: 内部从新到旧获取，但返回时按时间升序（旧到新），符合大多数聊天界面的展示需求
4. **流式消息处理**: 自动过滤掉流式输出的中间块（`is_streaming=true && is_run_final=false`），只保留最终消息或完整消息
5. **新会话处理**: 对于刚创建还未同步到本地数据库的会话，返回空列表而不是错误
6. **时间戳容错**: 支持毫秒和秒两种单位，自动判断。对于异常时间戳（年份不在 2020-2030 范围）会记录警告日志但不会中断处理
7. **角色推断**: 通过发送者昵称判断消息角色，非 "user" 开头的都视为 Assistant 消息
