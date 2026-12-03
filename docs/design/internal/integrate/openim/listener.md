# OpenIM Listener 模块文档

## 文件概述

**对应源文件**: `/Users/zhaowenqiang/AI/wuying-sdk/wuying-sdk-go/internal/integrate/openim/listener.go`

`listener.go` 提供了 OpenIM SDK 所需的各种事件监听器和回调接口的实现。该模块不直接提供业务 API，而是作为事件处理的基础设施，用于：

- 监听 OpenIM 连接状态变化（连接中、成功、失败、踢下线、Token 过期等）
- 监听新消息接收（在线消息、离线消息）
- 监听会话同步状态（同步开始、进度、完成、失败）
- 提供简单的操作回调（登录/登出等）

这些监听器在 SDK 初始化时注册到 OpenIM SDK，当对应事件发生时触发回调。

---

## 类型定义

### connListener

```go
type connListener struct {
    onConnecting       func()
    onSuccess          func()
    onFailed           func(int32, string)
    onKickedOffline    func()
    onUserTokenExpired func()
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| onConnecting | func() | 正在连接时的回调 |
| onSuccess | func() | 连接成功时的回调 |
| onFailed | func(int32, string) | 连接失败时的回调，参数为错误码和错误消息 |
| onKickedOffline | func() | 被踢下线时的回调（其他设备登录） |
| onUserTokenExpired | func() | 用户 Token 过期时的回调 |

**说明**: 实现了 `open_im_sdk_callback.OnConnListener` 接口，用于监听 OpenIM 的连接状态变化。每个字段都是可选的回调函数，如果未设置则仅打印日志。

**实现的接口方法**:
- `OnConnecting()` - 连接中
- `OnConnectSuccess()` - 连接成功
- `OnConnectFailed(errCode int32, errMsg string)` - 连接失败
- `OnKickedOffline()` - 被踢下线
- `OnUserTokenExpired()` - Token 过期
- `OnUserTokenInvalid(errMsg string)` - Token 无效（内部委托给 `onUserTokenExpired`）

---

### baseCallback

```go
type baseCallback struct {
    op  string
    err error
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| op | string | 操作名称（如 "join_group"），用于错误信息中 |
| err | error | 操作结果错误 |

**说明**: 简单的操作回调，用于登录/登出/加群等不需要返回数据的操作。实现了 `open_im_sdk_callback.Base` 接口。

**实现的接口方法**:
- `OnError(errCode int32, errMsg string)` - 操作失败
- `OnSuccess(data string)` - 操作成功（空实现）

---

### advancedMsgListener

```go
type advancedMsgListener struct {
    onRecvNewMessage        func(msgJSON string)
    onRecvOfflineNewMessage func(msgJSON string)
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| onRecvNewMessage | func(msgJSON string) | 收到新在线消息时的回调 |
| onRecvOfflineNewMessage | func(msgJSON string) | 收到离线新消息时的回调（登录后拉取的离线消息） |

**说明**: 实现了 `open_im_sdk_callback.OnAdvancedMsgListener` 接口，用于监听消息接收事件。仅实现了两个核心方法，其他消息事件（已读回执、撤回、删除等）为空实现。

**实现的接口方法**:
- `OnRecvNewMessage(message string)` - 收到新消息
- `OnRecvOfflineNewMessage(message string)` - 收到离线新消息
- `OnRecvC2CReadReceipt(...)` - C2C 已读回执（空实现）
- `OnRecvGroupReadReceipt(...)` - 群聊已读回执（空实现）
- `OnNewRecvMessageRevoked(...)` - 消息被撤回（空实现）
- `OnMsgDeleted(...)` - 消息被删除（空实现）
- `OnRecvOnlineOnlyMessage(...)` - 仅在线消息（空实现）
- `OnRecvMessageExtensionsAdded/Changed/Deleted(...)` - 消息扩展变更（空实现）

---

### msgConversationListener

```go
type msgConversationListener struct {
    onSyncStart    func()
    onSyncFinish   func()
    onSyncFailed   func()
    onSyncProgress func(progress int)
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| onSyncStart | func() | 会话同步开始时的回调 |
| onSyncFinish | func() | 会话同步完成时的回调 |
| onSyncFailed | func() | 会话同步失败时的回调 |
| onSyncProgress | func(progress int) | 会话同步进度回调，参数为百分比（0-100） |

**说明**: 实现了 `open_im_sdk_callback.OnConversationListener` 接口，用于监听服务器会话同步状态。提供了设置回调的方法。

**实现的接口方法**:
- `OnSyncServerStart()` - 同步开始
- `OnSyncServerFinish()` - 同步完成
- `OnSyncServerProgress(progress int)` - 同步进度
- `OnSyncServerFailed()` - 同步失败
- `OnNewConversation(conversationList string)` - 新会话（空实现，仅打印日志）
- `OnConversationChanged(...)` - 会话变更（空实现）
- `OnTotalUnreadMessageCountChanged(...)` - 总未读数变更（空实现）
- `OnConversationUserInputStatusChanged(...)` - 输入状态变更（空实现）

---

## 方法说明

### connListener 的接口方法

#### OnConnecting()

```go
func (l *connListener) OnConnecting()
```

**功能**: 打印连接中日志，如果设置了 `onConnecting` 回调则执行。

---

#### OnConnectSuccess()

```go
func (l *connListener) OnConnectSuccess()
```

**功能**: 打印连接成功日志，如果设置了 `onSuccess` 回调则执行。

---

#### OnConnectFailed()

```go
func (l *connListener) OnConnectFailed(errCode int32, errMsg string)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| errCode | int32 | 连接失败错误码 |
| errMsg | string | 连接失败错误消息 |

**功能**: 打印连接失败日志，如果设置了 `onFailed` 回调则执行。

---

#### OnKickedOffline()

```go
func (l *connListener) OnKickedOffline()
```

**功能**: 打印被踢下线日志（其他设备登录导致），如果设置了 `onKickedOffline` 回调则执行。

---

#### OnUserTokenExpired()

```go
func (l *connListener) OnUserTokenExpired()
```

**功能**: 打印 Token 过期日志，如果设置了 `onUserTokenExpired` 回调则执行。

---

#### OnUserTokenInvalid()

```go
func (l *connListener) OnUserTokenInvalid(errMsg string)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| errMsg | string | Token 无效的错误消息 |

**功能**: 打印 Token 无效日志，委托给 `onUserTokenExpired` 回调（与 Token 过期共用同一个回调）。

---

### baseCallback 的接口方法

#### OnError()

```go
func (c *baseCallback) OnError(errCode int32, errMsg string)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| errCode | int32 | 错误码 |
| errMsg | string | 错误消息 |

**功能**: 格式化为 `"op: error code: msg"` 形式的错误，设置到 `err` 字段。

---

#### OnSuccess()

```go
func (c *baseCallback) OnSuccess(data string)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| data | string | 响应数据（忽略） |

**功能**: 空实现，成功时不保存数据。

---

### advancedMsgListener 的接口方法

#### OnRecvNewMessage()

```go
func (l *advancedMsgListener) OnRecvNewMessage(message string)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| message | string | 新消息的 JSON 字符串 |

**功能**: 如果设置了 `onRecvNewMessage` 回调则执行。

---

#### OnRecvOfflineNewMessage()

```go
func (l *advancedMsgListener) OnRecvOfflineNewMessage(message string)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| message | string | 离线消息的 JSON 字符串 |

**功能**: 如果设置了 `onRecvOfflineNewMessage` 回调则执行。

---

### msgConversationListener 的接口方法

#### OnSyncServerStart()

```go
func (l *msgConversationListener) OnSyncServerStart()
```

**功能**: 打印同步开始日志，如果设置了 `onSyncStart` 回调则执行。

---

#### OnSyncServerFinish()

```go
func (l *msgConversationListener) OnSyncServerFinish()
```

**功能**: 打印同步完成日志，如果设置了 `onSyncFinish` 回调则执行。

---

#### OnSyncServerProgress()

```go
func (l *msgConversationListener) OnSyncServerProgress(progress int)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| progress | int | 同步进度百分比（0-100） |

**功能**: 打印同步进度日志，如果设置了 `onSyncProgress` 回调则执行。

---

#### OnSyncServerFailed()

```go
func (l *msgConversationListener) OnSyncServerFailed()
```

**功能**: 打印同步失败日志，如果设置了 `onSyncFailed` 回调则执行。

---

### msgConversationListener 的设置方法

#### SetOnSyncStart()

```go
func (l *msgConversationListener) SetOnSyncStart(handler func())
```

| 参数 | 类型 | 说明 |
|------|------|------|
| handler | func() | 同步开始回调函数 |

**功能**: 设置同步开始的回调处理函数。

---

#### SetOnSyncFinish()

```go
func (l *msgConversationListener) SetOnSyncFinish(handler func())
```

| 参数 | 类型 | 说明 |
|------|------|------|
| handler | func() | 同步完成回调函数 |

**功能**: 设置同步完成的回调处理函数。

---

#### SetOnSyncFailed()

```go
func (l *msgConversationListener) SetOnSyncFailed(handler func())
```

| 参数 | 类型 | 说明 |
|------|------|------|
| handler | func() | 同步失败回调函数 |

**功能**: 设置同步失败的回调处理函数。

---

#### SetOnSyncProgress()

```go
func (l *msgConversationListener) SetOnSyncProgress(handler func(int))
```

| 参数 | 类型 | 说明 |
|------|------|------|
| handler | func(int) | 同步进度回调函数 |

**功能**: 设置同步进度的回调处理函数。

---

## 关键流程说明

### 连接状态监听流程

```
[OpenIM SDK]                 [connListener]                [业务层回调]
     |                             |                              |
     |-- OnConnecting() ---------> |                              |
     |                             |-- 打印日志                   |
     |                             |-- onConnecting() ----------> |
     |                             |                              |
     |-- OnConnectSuccess() ----> |                              |
     |                             |-- 打印日志                   |
     |                             |-- onSuccess() ------------> |
     |                             |                              |
     |-- OnConnectFailed() -----> |                              |
     |                             |-- 打印日志                   |
     |                             |-- onFailed(code, msg) ----> |
```

### 消息接收监听流程

```
[OpenIM SDK]                 [advancedMsgListener]          [业务层回调]
     |                             |                              |
     |-- OnRecvNewMessage() ----> |                              |
     |                             |-- onRecvNewMessage(json) -> |
     |                             |                              |
     |                             |                    解析 JSON  |
     |                             |                    处理消息   |
```

### 会话同步流程

```
[OpenIM SDK]                 [msgConversationListener]      [业务层]
     |                             |                              |
     |-- OnSyncServerStart() ---> |                              |
     |                             |-- 打印日志                   |
     |                             |-- onSyncStart() ----------> | 显示加载状态
     |                             |                              |
     |-- OnSyncServerProgress() ->|                              |
     |                             |-- onSyncProgress(pct) ----> | 更新进度条
     |                             |                              |
     |-- OnSyncServerFinish() --> |                              |
     |                             |-- onSyncFinish() ---------> | 隐藏加载状态
```

---

## 伪代码示例

### 设置连接监听器

```
listener = &connListener{
    onConnecting: func() {
        print("正在连接服务器...")
        show_loading("连接中...")
    },
    onSuccess: func() {
        print("连接成功！")
        hide_loading()
    },
    onFailed: func(code, msg) {
        print("连接失败:", code, msg)
        show_error("连接失败，请检查网络")
    },
    onKickedOffline: func() {
        print("账号在其他设备登录")
        show_alert("您的账号已在其他设备登录，请重新登录")
    },
    onUserTokenExpired: func() {
        print("Token 已过期，需要重新登录")
        navigate_to_login()
    },
}

// 注册到 OpenIM SDK
open_im_sdk.InitSDK(listener, config)
```

### 设置消息监听器

```
msgListener = &advancedMsgListener{
    onRecvNewMessage: func(msgJSON string) {
        // 解析消息
        msg = json.Unmarshal(msgJSON)
        print("收到新消息:", msg.SenderID, msg.Content)
        
        // 根据会话类型处理
        if msg.SessionType == 1 {
            // 单聊消息
            update_single_chat(msg.SenderID, msg.Content)
        } else if msg.SessionType == 3 {
            // 群聊消息
            update_group_chat(msg.GroupID, msg.Content)
        }
    },
    onRecvOfflineNewMessage: func(msgJSON string) {
        // 处理离线消息（登录后拉取）
        msg = json.Unmarshal(msgJSON)
        print("收到离线消息:", msg.SenderID)
        batch_process_offline_messages(msg)
    },
}

// 注册消息监听器
open_im_sdk.SetAdvancedMsgListener(msgListener)
```

### 设置会话同步监听器

```
convListener = &msgConversationListener{}

// 使用 setter 方法设置回调
convListener.SetOnSyncStart(func() {
    show_sync_progress(0)
})

convListener.SetOnSyncProgress(func(progress int) {
    show_sync_progress(progress)
})

convListener.SetOnSyncFinish(func() {
    hide_sync_progress()
    load_conversations()
})

convListener.SetOnSyncFailed(func() {
    hide_sync_progress()
    show_error("同步失败")
})

// 注册会话监听器
open_im_sdk.SetConversationListener(convListener)
```

### 使用 baseCallback 进行简单操作

```
// 登录
loginCallback = &baseCallback{op: "login"}
open_im_sdk.Login(loginCallback, operationID, userID, token)

if loginCallback.err != nil {
    print("登录失败:", loginCallback.err)
} else {
    print("登录成功")
}

// 登出
logoutCallback = &baseCallback{op: "logout"}
open_im_sdk.Logout(logoutCallback, operationID)

if logoutCallback.err != nil {
    print("登出失败:", logoutCallback.err)
}
```

---

## 注意事项

1. **接口实现校验**: 文件末尾使用 `var _ Interface = (*Type)(nil)` 在编译时验证接口实现，如果接口不匹配会在编译期报错
2. **日志输出**: 所有监听器都会打印日志到标准输出（使用 `log.Printf`），格式为 `[OpenIM] ...`
3. **空回调安全**: 所有回调方法在执行自定义回调前都会检查是否为 nil，避免 panic
4. **部分实现策略**: `advancedMsgListener` 和 `msgConversationListener` 只实现了部分接口方法，其余方法为空实现。这是合理的设计，因为不是所有事件都需要处理
5. **Token 处理**: `OnUserTokenInvalid` 委托给 `onUserTokenExpired`，两者使用相同的回调处理函数
6. **数据格式**: 消息相关回调返回的数据都是 JSON 字符串，需要调用方自行解析
7. **同步进度**: 会话同步进度是百分比值（0-100），可用于 UI 进度条展示
8. **单例使用**: 监听器通常在 SDK 初始化时创建并注册，整个生命周期复用
9. **线程安全**: 回调方法在 OpenIM SDK 的 goroutine 中调用，业务层回调需要注意线程安全
