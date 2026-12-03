> 历史文档：下述旧 mobile 绑定已于 2026-10-15 退役，不能用于新版 IM。新版入口见 [Android](../../../packages/android-sdk/README.md)、[iOS](../../../packages/ios-sdk/README.md) 和 [统一移动绑定合同](../../../packages/go-sdk/docs/MOBILE_BINDING.md)。

# Mobile SingleAgentManager 模块文档

## 文件概述

**对应源文件**: `/Users/zhaowenqiang/AI/wuying-sdk/wuying-sdk-go/mobile/single_agent.go`

`single_agent.go` 提供了 gomobile 兼容的单 Agent 交互 API。它包装了内部的 `manager.SingleAgentManager`，主要功能包括：

- 发送文本消息给 AI Agent
- 获取会话历史消息（游标分页）
- 订阅事件接收 Agent 回复
- 获取 Agent 元数据和会话 ID 信息

所有对外暴露的类型（`Agent`、`Message`、`Event`、`HistoryResult` 等）都使用基本类型字段，确保可以被 Java/ObjC 直接调用。

---

## 类型定义

### SingleAgentManager

```go
type SingleAgentManager struct {
    mgr *manager.SingleAgentManager
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| mgr | *manager.SingleAgentManager | 内部管理器（不导出） |

**说明**: gomobile 兼容的包装器，持有内部 Manager 的引用。

---

### Agent

```go
type Agent struct {
    ID                string
    Name              string
    Type              string
    AvatarUrl         string
    Description       string
    RuntimeID         string
    RuntimeType       string
    RegionID          string
    OsType            string
    IMID              string
    SimplePersonaType string
    SimpleModelType   string
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| ID | string | Agent 唯一标识 |
| Name | string | Agent 名称 |
| Type | string | Agent 类型 |
| AvatarUrl | string | 头像 URL |
| Description | string | 描述信息 |
| RuntimeID | string | 运行时 ID |
| RuntimeType | string | 运行时类型 |
| RegionID | string | 区域 ID |
| OsType | string | 操作系统类型 |
| IMID | string | IM 标识 ID |
| SimplePersonaType | string | 简单人设类型 |
| SimpleModelType | string | 简单模型类型 |

**说明**: gomobile 兼容的 Agent 元数据结构。所有字段均为 string 基本类型，不含 map、time.Time 等 gomobile 不支持的类型。

---

### Message

```go
type Message struct {
    ID        string
    SessionID string
    Role      string
    Content   string
    Type      string
    Sender    string
    IsFinal   bool
    Timestamp int64
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| ID | string | 消息唯一标识 |
| SessionID | string | 所属会话 ID |
| Role | string | 消息角色（"user"、"assistant"、"system"） |
| Content | string | 消息内容 |
| Type | string | 消息类型（"text"） |
| Sender | string | 发送者标识 |
| IsFinal | bool | 是否为最终消息（流式输出时为 true 表示流式完成） |
| Timestamp | int64 | 时间戳（毫秒） |

**说明**: gomobile 兼容的消息结构体。原始 `model.Message` 中的 `time.Time` 类型被转换为 `int64` 毫秒时间戳。

---

### Event

```go
type Event struct {
    Type    string
    Message *Message
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| Type | string | 事件类型（"message" 或 "stream_message"） |
| Message | *Message | 关联的消息对象 |

**说明**: gomobile 兼容的事件结构体。

---

### HistoryResult

```go
type HistoryResult struct {
    messages []*Message
    Total         int
    LastMessageID string
    HasMore       bool
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| messages | []*Message | 消息列表（不导出，通过 GetMessage/GetMessageCount 访问） |
| Total | int | 总消息数（仅第一页准确） |
| LastMessageID | string | 最后一条消息 ID，用于获取下一页 |
| HasMore | bool | 是否还有更多消息 |

**说明**: gomobile 兼容的历史消息结果。由于 gomobile 不支持将切片作为返回值直接暴露给 Java/ObjC，`messages` 字段不导出，通过 `GetMessage()` 和 `GetMessageCount()` 方法访问。

---

### EventCallback

```go
type EventCallback interface {
    OnEvent(event *Event)
}
```

| 方法 | 参数 | 说明 |
|------|------|------|
| OnEvent | event *Event | 接收到事件时调用 |

**说明**: 事件回调接口。Java/ObjC 侧需要实现此接口来接收事件。

---

### eventCallbackWrapper

```go
type eventCallbackWrapper struct {
    callback EventCallback
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| callback | EventCallback | 外部回调 |

**说明**: 内部包装器，用于将内部 `model.EventCallback` 函数签名转换为 gomobile 兼容的 `EventCallback` 接口调用。

---

### EventHandle

```go
type EventHandle struct {
    handle *model.EventHandle
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| handle | *model.EventHandle | 内部事件句柄（不导出） |

**说明**: gomobile 兼容的事件句柄，提供取消订阅功能。

---

## 方法说明

### SendTextMessage()

```go
func (m *SingleAgentManager) SendTextMessage(content string) (*Message, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| content | string | 消息文本内容 |

**返回值**:

| 类型 | 说明 |
|------|------|
| *Message | 发送成功的消息对象 |
| error | 发送失败时返回错误 |

**功能描述**: 向 AI Agent 发送文本消息。Agent 的回复通过已订阅的 `EventCallback` 异步到达。

**关键流程**:

1. 构建内部 `manager.SendTextMessageRequest`
2. 调用内部 `mgr.SendTextMessage()`（使用 `context.Background()`）
3. 将返回的 `*model.Message` 转换为 gomobile 兼容的 `*Message`

---

### GetAgent()

```go
func (m *SingleAgentManager) GetAgent() *Agent
```

| 参数 | 类型 | 说明 |
|------|------|------|
| (接收者) m | *SingleAgentManager | 管理器 |

**返回值**:

| 类型 | 说明 |
|------|------|
| *Agent | Agent 元数据 |

**功能描述**: 返回当前会话关联的 Agent 信息。

---

### GetGroupID()

```go
func (m *SingleAgentManager) GetGroupID() string
```

**返回值**:

| 类型 | 说明 |
|------|------|
| string | OpenIM 群组 ID |

**功能描述**: 返回当前会话的 OpenIM 群组 ID。

---

### GetConversationID()

```go
func (m *SingleAgentManager) GetConversationID() string
```

**返回值**:

| 类型 | 说明 |
|------|------|
| string | OpenIM 会话 ID |

**功能描述**: 返回当前会话的 OpenIM 会话 ID。

---

### GetHistoryMessages()

```go
func (m *SingleAgentManager) GetHistoryMessages(pageSize int, lastMessageID string) (*HistoryResult, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| pageSize | int | 每页消息数（<= 0 时默认 20） |
| lastMessageID | string | 上一页最后一条消息 ID（空字符串表示第一页） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *HistoryResult | 历史消息结果，包含当前页消息和分页信息 |
| error | 查询失败时返回错误 |

**功能描述**: 使用游标分页获取会话历史消息。

**关键流程**:

1. 如果 `pageSize <= 0`，默认设置为 20
2. 构建内部 `manager.GetSessionHistoryRequest`
3. 调用内部 `mgr.GetSessionHistoryMessageList()`
4. 将消息列表转换为 gomobile 兼容的 `[]*Message`
5. 构建并返回 `HistoryResult`

---

### GetMessageCount()

```go
func (r *HistoryResult) GetMessageCount() int
```

**返回值**:

| 类型 | 说明 |
|------|------|
| int | 当前页的消息数量 |

**功能描述**: 返回当前页包含的消息数量。

---

### GetMessage()

```go
func (r *HistoryResult) GetMessage(index int) *Message
```

| 参数 | 类型 | 说明 |
|------|------|------|
| index | int | 消息索引（0 起始） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *Message | 指定索引的消息对象；索引越界返回 nil |

**功能描述**: 返回指定索引的消息。索引越界时安全返回 nil。

---

### SubscribeEvent()

```go
func (m *SingleAgentManager) SubscribeEvent(eventTypes string, callback EventCallback) (*EventHandle, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| eventTypes | string | 逗号分隔的事件类型字符串，如 "stream_message" 或 "message,stream_message" |
| callback | EventCallback | 事件回调接口 |

**返回值**:

| 类型 | 说明 |
|------|------|
| *EventHandle | 事件句柄，用于取消订阅 |
| error | 订阅失败时返回错误 |

**功能描述**: 订阅当前会话的事件。`eventTypes` 是逗号分隔的字符串，支持组合订阅。

**关键流程**:

1. 用逗号分割 `eventTypes` 字符串
2. 去除每个部分的前后空白
3. 过滤空字符串
4. 转换为 `[]model.EventType`
5. 调用 `subscribeEventInternal()`

---

### SubscribeStreamEvents()

```go
func (m *SingleAgentManager) SubscribeStreamEvents(callback EventCallback) (*EventHandle, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| callback | EventCallback | 事件回调接口 |

**返回值**:

| 类型 | 说明 |
|------|------|
| *EventHandle | 事件句柄 |
| error | 订阅失败时返回错误 |

**功能描述**: 便捷方法，仅订阅流式消息事件（`EventTypeStreamMessage`）。这是移动端最常见的使用场景。

---

### SubscribeAllEvents()

```go
func (m *SingleAgentManager) SubscribeAllEvents(callback EventCallback) (*EventHandle, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| callback | EventCallback | 事件回调接口 |

**返回值**:

| 类型 | 说明 |
|------|------|
| *EventHandle | 事件句柄 |
| error | 订阅失败时返回错误 |

**功能描述**: 便捷方法，同时订阅最终消息和流式消息事件。

---

### Unsubscribe()

```go
func (h *EventHandle) Unsubscribe()
```

**功能描述**: 取消事件订阅。包含 nil 检查，可以安全地多次调用。

---

### convertAgent()

```go
func convertAgent(a *model.Agent) *Agent
```

**功能描述**: 将内部 `*model.Agent` 转换为 gomobile 兼容的 `*Agent`。处理 nil 输入。

---

### convertMessage()

```go
func convertMessage(msg *model.Message) *Message
```

**功能描述**: 将内部 `*model.Message` 转换为 gomobile 兼容的 `*Message`。主要转换：
- `Role`、`Type` 从枚举类型转为 string
- `Timestamp` 从 `time.Time` 转为毫秒时间戳（`UnixMilli()`）

---

### convertEvent()

```go
func convertEvent(event *model.Event) *Event
```

**功能描述**: 将内部 `*model.Event` 转换为 gomobile 兼容的 `*Event`。递归调用 `convertMessage` 转换消息。

---

## 伪代码示例

### 发送消息

```
mgr = client.BuildSingleAgentManager()

msg, err = mgr.SendTextMessage("你好，请帮我规划一下明天的行程")
if err != nil {
    print("发送失败:", err)
} else {
    print("消息已发送，ID:", msg.ID)
}
```

### 获取 Agent 信息

```
agent = mgr.GetAgent()
print("Agent 名称:", agent.Name)
print("Agent ID:", agent.ID)
print("描述:", agent.Description)
print("头像:", agent.AvatarUrl)
```

### 获取历史消息（分页）

```
// 获取第一页
result, err = mgr.GetHistoryMessages(20, "")
if err != nil {
    print("获取失败:", err)
} else {
    print("总消息数:", result.Total)
    print("当前页数量:", result.GetMessageCount())
    
    // 遍历消息
    for i = 0; i < result.GetMessageCount(); i++ {
        msg = result.GetMessage(i)
        if msg != nil {
            print("[", msg.Role, "]", msg.Sender, ":", msg.Content)
            print("时间戳:", msg.Timestamp)
        }
    }
    
    // 获取下一页
    if result.HasMore {
        result2, err2 = mgr.GetHistoryMessages(20, result.LastMessageID)
    }
}
```

### 订阅流式消息

```
// 方式一：使用便捷方法
handle, err = mgr.SubscribeStreamEvents(&MyEventCallback{})
if err != nil {
    print("订阅失败:", err)
}

// 方式二：使用通用方法
handle, err = mgr.SubscribeEvent("stream_message", &MyEventCallback{})

// Java 侧实现 EventCallback 接口
class MyEventCallback implements EventCallback {
    @Override
    public void OnEvent(Event event) {
        if (event.Type.equals("stream_message")) {
            Message msg = event.Message;
            if (msg.IsFinal) {
                // 流式完成
                print("\n[完成]");
            } else {
                // 增量内容
                print(msg.Content);
            }
        }
    }
}

// 取消订阅
handle.Unsubscribe()
```

### 订阅所有事件

```
handle, err = mgr.SubscribeAllEvents(&MyEventCallback{})

// Java 侧实现
class MyEventCallback implements EventCallback {
    @Override
    public void OnEvent(Event event) {
        switch (event.Type) {
            case "message":
                // 最终消息
                Message msg = event.Message;
                print("[", msg.Role, "]", msg.Content);
                break;
            case "stream_message":
                // 流式增量
                Message chunk = event.Message;
                if (chunk.IsFinal) {
                    print("\n[流式完成]");
                } else {
                    print(chunk.Content);
                }
                break;
        }
    }
}
```

### 完整交互流程

```
// 1. 创建 Manager
mgr, err = client.BuildSingleAgentManager()

// 2. 获取 Agent 信息
agent = mgr.GetAgent()
print("你好，我是", agent.Name)

// 3. 订阅事件（接收 Agent 回复）
handle, _ = mgr.SubscribeStreamEvents(&StreamCallback{})

// 4. 发送消息
mgr.SendTextMessage("今天天气怎么样？")

// 5. 在 StreamCallback.OnEvent 中接收回复
// (实时流式输出)

// 6. 查看历史
history, _ = mgr.GetHistoryMessages(50, "")

// 7. 清理
handle.Unsubscribe()
```

### Java 侧 EventCallback 实现示例

```java
public class StreamCallback implements EventCallback {
    private StringBuilder content = new StringBuilder();
    
    @Override
    public void OnEvent(Event event) {
        if (event.Type.equals("stream_message")) {
            Message msg = event.Message;
            if (msg.IsFinal) {
                // 流式完成
                Log.d("WuyingSDK", "Stream completed: " + content.toString());
                content.setLength(0);  // 清空
                onStreamCompleted(content.toString());
            } else {
                // 增量内容
                content.append(msg.Content);
                onStreamChunk(msg.Content);
            }
        }
    }
    
    // 自定义回调方法
    public void onStreamChunk(String chunk) {
        // 在 UI 线程更新
        runOnUiThread(() -> textView.append(chunk));
    }
    
    public void onStreamCompleted(String fullContent) {
        // 流式完成，保存完整内容
        saveMessage("assistant", fullContent);
    }
}
```

---

## 注意事项

1. **gomobile 切片限制**: gomobile 不支持将 `[]*Message` 直接暴露给 Java/ObjC，因此 `HistoryResult` 使用 `GetMessage()` 和 `GetMessageCount()` 方法访问消息
2. **时间戳转换**: 内部 `time.Time` 被转换为 `int64` 毫秒时间戳，Java 侧可用 `new Date(msg.Timestamp)` 转换
3. **上下文处理**: 所有内部调用使用 `context.Background()`，移动端不需要传递 context
4. **枚举转字符串**: 内部的枚举类型（如 `Role`、`Type`）转换为字符串，Java 侧使用字符串比较
5. **事件回调线程**: 事件回调在 SDK 内部的 goroutine 中触发，Java/ObjC 侧更新 UI 时需要切换到主线程
6. **索引越界安全**: `GetMessage()` 在索引越界时返回 nil，不会 panic
7. **便捷方法**: `SubscribeStreamEvents()` 和 `SubscribeAllEvents()` 是最常用的订阅方式，避免手动拼接事件类型字符串
8. **消息角色常量**: 使用 `wuyingsdk.MessageRoleUser`、`wuyingsdk.MessageRoleAssistant`、`wuyingsdk.MessageRoleSystem` 常量
9. **IsFinal 标志**: 流式消息中 `IsFinal=true` 表示这是最后一个增量块，之后不再有更多内容
10. **多次 Unsubscribe**: `EventHandle.Unsubscribe()` 包含 nil 检查，可以安全地多次调用
