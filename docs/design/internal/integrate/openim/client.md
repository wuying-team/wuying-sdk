# IM 客户端主文件 (client.go)

## 文件概述

`client.go` 是 OpenIM SDK 的 Go 封装核心文件，提供了即时通讯（IM）客户端的主接口。该文件定义了 `Client` 结构体，封装了 OpenIM SDK 的初始化、登录、登出、重登录、连接状态查询等核心生命周期管理功能。

客户端采用 **异步回调 + Channel 阻塞等待** 的模式与底层 OpenIM SDK 交互，将 OpenIM 的异步 API 转换为同步阻塞调用，简化了上层业务的使用方式。

**源文件路径**: `wuying-sdk-go/internal/integrate/openim/client.go`

---

## 类型定义

### Client

IM 客户端主结构体，封装了与 OpenIM SDK 的所有交互。

```go
type Client struct {
    cfg            config.Config
    apiAddr        string
    wsAddr         string
    listener       *connListener
    advMsgListener *advancedMsgListener
    convListener   *convListener
    ready          bool
    syncDone       chan struct{}
    syncFailed     bool
}
```

#### 字段说明

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `cfg` | `config.Config` | SDK 全局配置，包含 IM 平台 ID、数据目录、日志级别、日志路径等配置项 |
| `apiAddr` | `string` | OpenIM API 服务器地址（动态发现） |
| `wsAddr` | `string` | OpenIM WebSocket 服务器地址（动态发现） |
| `listener` | `*connListener` | 连接监听器，处理连接状态变化（连接中、成功、失败、被踢下线、Token 过期） |
| `advMsgListener` | `*advancedMsgListener` | 高级消息监听器，接收新消息和离线消息回调 |
| `convListener` | `*convListener` | 会话监听器，监听会话同步状态（同步开始、完成、失败、进度） |
| `ready` | `bool` | SDK 是否已初始化完成 |
| `syncDone` | `chan struct{}` | 会话同步完成的信号 Channel，容量为 1 的缓冲 Channel |
| `syncFailed` | `bool` | 标记会话同步是否失败 |

---

## 方法说明

### NewClient

创建一个新的 IM 客户端实例。

```go
func NewClient(cfg config.Config, apiAddr, wsAddr string) *Client
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `cfg` | `config.Config` | SDK 配置对象 |
| `apiAddr` | `string` | OpenIM API 服务器地址 |
| `wsAddr` | `string` | OpenIM WebSocket 服务器地址 |

**返回值**: `*Client` — 新创建的客户端实例

**说明**: 此方法仅创建实例，不执行初始化。创建后需依次调用 `Init()` 和 `Login()` 才能正常使用。

---

### Init

初始化 OpenIM SDK。必须在 `Login()` 之前调用。

```go
func (c *Client) Init(ctx context.Context) error
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文，用于传递 Trace 信息 |

**返回值**: `error` — 初始化失败时返回 `SDKError`

**功能描述**:
1. 构建 IM 配置 JSON，包含系统类型（linux）、平台 ID、API/WS 地址、数据目录、日志级别等
2. 调用 `open_im_sdk.InitSDK()` 初始化底层 SDK
3. 初始化同步跟踪 Channel（`syncDone`）和失败标记（`syncFailed`）
4. 设置会话同步完成/失败的回调函数
5. 注册消息监听器和会话监听器

**可能返回的错误**:
- `ErrCodeInternal (1000)`: JSON 序列化配置失败

---

### Login

用户登录。

```go
func (c *Client) Login(ctx context.Context, userID, token string) error
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文 |
| `userID` | `string` | 用户 ID |
| `token` | `string` | 用户认证 Token |

**返回值**: `error` — 登录或同步失败时返回 `SDKError`

**功能描述**:
1. 检查 SDK 是否已初始化（`ready` 标志）
2. 重置同步状态（创建新的 `syncDone` Channel，重置 `syncFailed`）
3. 调用 `open_im_sdk.Login()` 执行登录
4. 等待会话同步完成（`waitForSyncComplete`）

**可能返回的错误**:
- `ErrCodeNotInitialized (1002)`: SDK 未初始化，需先调用 `Init()`
- `ErrCodeIMLoginFailed (4001)`: 登录失败
- `ErrCodeIMNotReady (4005)`: 会话同步超时或失败

---

### ReLogin

Token 过期后的重新登录。

```go
func (c *Client) ReLogin(ctx context.Context, userID, token string) error
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文 |
| `userID` | `string` | 用户 ID |
| `token` | `string` | 新的认证 Token |

**返回值**: `error` — 重新登录失败时返回 `SDKError`

**功能描述**:
1. 先执行 `Logout()` 登出
2. 重置同步状态
3. 使用新 Token 调用 `open_im_sdk.Login()`
4. 等待会话同步完成

**可能返回的错误**:
- `ErrCodeIMReLoginFailed (4002)`: 重新登录失败
- `ErrCodeIMNotReady (4005)`: 会话同步超时或失败

---

### Logout

用户登出。

```go
func (c *Client) Logout(ctx context.Context) error
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文 |

**返回值**: `error` — 登出失败时返回 `SDKError`

---

### Close

释放资源并登出。当前实现等同于调用 `Logout()`。

```go
func (c *Client) Close(ctx context.Context) error
```

---

### GetLoginStatus

获取当前登录状态。

```go
func (c *Client) GetLoginStatus(ctx context.Context) int
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文 |

**返回值**: `int` — 登录状态码（由 OpenIM SDK 定义）

---

### 回调设置方法

| 方法 | 回调类型 | 说明 |
|------|----------|------|
| `SetOnRecvNewMessage(handler func(msgJSON string))` | 新消息 | 设置接收新在线消息的回调 |
| `SetOnRecvOfflineNewMessage(handler func(msgJSON string))` | 离线消息 | 设置接收离线消息的回调 |
| `SetOnUserTokenExpired(handler func())` | Token 过期 | 设置用户 Token 过期的回调 |
| `SetOnKickedOffline(handler func())` | 被踢下线 | 设置账号被踢下线的回调 |
| `SetOnConnectFailed(handler func(code int32, msg string))` | 连接失败 | 设置连接失败的回调 |

---

### waitForSyncComplete（内部方法）

等待会话同步完成。

```go
func (c *Client) waitForSyncComplete(ctx context.Context) error
```

**实现策略**: 采用 **事件驱动 + 轮询回退** 的双重机制

1. **第一阶段：事件等待**（最长 30 秒）
   - 阻塞等待 `syncDone` Channel 收到信号
   - 如果 `syncFailed` 为 true，则立即返回同步失败错误
   - 如果 `ctx` 被取消，返回上下文错误
   - 如果超时（30 秒），进入第二阶段

2. **第二阶段：轮询验证**
   - 以 500ms 为间隔轮询调用 `GetConversationList(0, 1)`
   - 如果调用成功，说明同步已完成
   - 如果错误包含以下关键字，说明资源仍在加载中，继续重试：
     - `"database is closed"`
     - `"not load resource"`
     - `"ResourceLoadNotComplete"`
     - `"10004"` / `"10005"`（SDK 内部错误码）
   - 其他错误立即返回失败
   - 超过最大重试次数后返回超时错误

**超时配置**:
- 最大等待时间: `30 秒`
- 轮询间隔: `500 毫秒`
- 最大轮询次数: `360 次`（30s / 500ms）

---

## OpenIM SDK 交互流程

```
┌─────────────┐
│ NewClient() │  创建客户端实例
└──────┬──────┘
       │
       ▼
┌─────────────┐
│   Init()    │  初始化 SDK
│             │  1. 构建 IM 配置 JSON
│             │  2. 调用 InitSDK()
│             │  3. 创建 syncDone Channel
│             │  4. 设置同步回调
│             │  5. 注册消息/会话监听器
└──────┬──────┘
       │
       ▼
┌─────────────┐
│  Login()    │  用户登录
│             │  1. 检查 ready 状态
│             │  2. 重置同步状态
│             │  3. 调用 Login()
│             │  4. 等待同步完成 ◄──────┐
└──────┬──────┘                        │
       │                               │
       ▼                               │
┌──────────────────────────┐           │
│ waitForSyncComplete()    │           │
│                          │           │
│  事件等待 (30s) ─────超时─┼───────────┘
│      │                   │
│   成功/失败              │
│      │                   │
│      ▼                   ▼
│   返回结果          轮询验证 (500ms)
└──────────────────────────┘
       │
       ▼
┌─────────────┐
│  就绪可用   │  可以发送消息、获取群组等
└──────┬──────┘
       │
       ▼
┌─────────────┐
│ Logout()    │  或 Close()
│             │  Token 过期时调用 ReLogin()
└─────────────┘
```

---

## 回调机制说明

客户端使用 **三层回调体系**：

### 1. 连接层回调 (`connListener`)

由 `open_im_sdk.InitSDK()` 注册，处理连接生命周期事件：

| 回调方法 | 触发时机 | 对外暴露的设置方法 |
|----------|----------|-------------------|
| `OnConnecting` | 正在连接服务器 | 无（内部日志） |
| `OnConnectSuccess` | 连接成功 | 无（内部日志） |
| `OnConnectFailed` | 连接失败 | `SetOnConnectFailed()` |
| `OnKickedOffline` | 账号在其他地方登录被踢 | `SetOnKickedOffline()` |
| `OnUserTokenExpired` | 用户 Token 过期 | `SetOnUserTokenExpired()` |
| `OnUserTokenInvalid` | 用户 Token 无效 | 触发与 `OnUserTokenExpired` 相同的处理 |

### 2. 消息层回调 (`advancedMsgListener`)

由 `open_im_sdk.SetAdvancedMsgListener()` 注册，处理消息事件：

| 回调方法 | 触发时机 | 对外暴露的设置方法 |
|----------|----------|-------------------|
| `OnRecvNewMessage` | 收到新在线消息 | `SetOnRecvNewMessage()` |
| `OnRecvOfflineNewMessage` | 收到离线消息 | `SetOnRecvOfflineNewMessage()` |

其他回调（已读回执、消息撤回、消息删除等）在 `listener.go` 中定义为空实现。

### 3. 会话层回调 (`convListener`)

由 `open_im_sdk.SetConversationListener()` 注册，处理会话同步事件：

| 回调方法 | 触发时机 | 说明 |
|----------|----------|------|
| `OnSyncServerStart` | 会话同步开始 | 内部日志 + 可选回调 |
| `OnSyncServerFinish` | 会话同步完成 | **驱动 `syncDone` Channel** |
| `OnSyncServerFailed` | 会话同步失败 | **驱动 `syncDone` Channel + 设置 `syncFailed`** |
| `OnSyncServerProgress` | 同步进度更新 | 内部日志 + 可选回调 |

---

## 伪代码示例

### 基本使用流程

```
// 1. 创建客户端
client = NewClient(config, apiAddr, wsAddr)

// 2. 初始化
error = client.Init(ctx)
if error != nil {
    return error
}

// 3. 设置回调
client.SetOnRecvNewMessage(func(msgJSON string) {
    print("收到新消息: " + msgJSON)
})

client.SetOnUserTokenExpired(func() {
    // Token 过期，需要重新获取 Token 并调用 ReLogin
    newToken = fetchNewToken()
    client.ReLogin(ctx, userID, newToken)
})

client.SetOnKickedOffline(func() {
    print("账号在其他地方登录")
})

// 4. 登录
error = client.Login(ctx, userID, token)
if error != nil {
    return error
}

// 5. 此时客户端已就绪，可以正常使用
//    - 发送消息
//    - 获取群组列表
//    - 获取历史记录

// 6. 登出
client.Logout(ctx)
```

### 同步等待机制伪代码

```
function waitForSyncComplete(ctx):
    maxWait = 30 seconds
    pollInterval = 500 milliseconds

    // 第一阶段: 事件驱动等待
    select {
        case <-syncDone:
            if syncFailed:
                return Error("sync failed")
            return Success
        case <-ctx.Done:
            return ctx.Error
        case <-time.After(maxWait):
            // 超时, 进入第二阶段
    }

    // 第二阶段: 轮询验证
    maxRetries = maxWait / pollInterval
    for i = 0 to maxRetries:
        result, err = GetConversationList(0, 1)
        if err == nil:
            return Success  // 同步完成

        if err contains "database is closed" or
           err contains "not load resource" or
           err contains "ResourceLoadNotComplete" or
           err contains "10004" or
           err contains "10005":
            sleep(pollInterval)
            continue  // 继续等待

        return Error("sync check failed: " + err)

    return Error("sync timeout")
```

---

## 注意事项

### 1. 异步回调与 Channel 使用

- **`syncDone` 是缓冲 Channel**（容量为 1），使用 `select + default` 模式避免阻塞：
  ```go
  select {
  case c.syncDone <- struct{}{}:
  default:
  }
  ```
  这确保即使多次触发回调，也不会因为 Channel 已满而阻塞 SDK 的回调线程。

- **`syncFailed` 不是线程安全的**。它由回调 goroutine 写入，由 `waitForSyncComplete` 读取。在当前的使用模式下（登录/重登录时等待同步），不存在并发读写问题。但在高并发场景下应考虑使用 `atomic.Bool`。

### 2. 回调线程安全

- OpenIM SDK 的回调在独立的 goroutine 中执行
- 回调函数（如 `SetOnRecvNewMessage` 设置的处理函数）应 **避免执行长时间阻塞操作**，否则会影响 SDK 内部事件处理
- 如果回调中需要执行耗时操作，应将其放入独立的 goroutine 或 channel 中异步处理

### 3. 登录顺序

必须严格按照以下顺序调用：
```
NewClient() -> Init() -> Login()
```
跳过 `Init()` 直接调用 `Login()` 会返回 `ErrCodeNotInitialized` 错误。

### 4. 重登录场景

`ReLogin()` 在 Token 过期时自动调用。使用流程：
1. 通过 `SetOnUserTokenExpired()` 设置回调
2. 在回调中获取新 Token
3. 调用 `ReLogin(ctx, userID, newToken)`

`ReLogin()` 内部会自动先 Logout，再 Login，并等待同步完成。

### 5. 资源释放

- `Close()` 当前仅调用 `Logout()`，不释放 SDK 内部资源
- 如需完全释放资源，应确保在进程退出前调用 `Close()`
- 登出后如需再次使用，需要重新调用 `Login()`（不需要重新 `Init()`）

### 6. 错误处理

所有方法返回的错误统一包装为 `model.SDKError`，包含：
- `Code`: 数字错误码（4000-4999 为 IM 相关错误）
- `CodeStr`: 错误码字符串描述
- `Message`: 详细错误信息（包含底层错误）

---

## 相关错误码

| 错误码 | 常量名 | 说明 |
|--------|--------|------|
| 1000 | `ErrCodeInternal` | 内部错误（JSON 序列化失败等） |
| 1002 | `ErrCodeNotInitialized` | SDK 未初始化 |
| 4000 | `ErrCodeIMInitFailed` | IM 初始化失败 |
| 4001 | `ErrCodeIMLoginFailed` | IM 登录失败 |
| 4002 | `ErrCodeIMReLoginFailed` | IM 重新登录失败 |
| 4005 | `ErrCodeIMNotReady` | IM 未就绪（同步超时） |
