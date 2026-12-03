# AuthCodeCredential 模块文档

> 对应源码：`internal/auth/auth_code.go`

---

## 文件概述

`auth_code.go` 实现了基于 AuthCode 的认证凭证管理机制。该模块负责：

1. **AuthCode 到 LoginToken 的兑换**：将短期有效的 AuthCode 兑换为 SessionId、EndUserId 和 LoginToken
2. **LoginToken 自动续期**：提供定时自动刷新 LoginToken 的能力，防止令牌过期导致 API 调用失败
3. **HTTP 请求签名**：在发送 HTTP 请求时自动附加 Bearer Token 认证头
4. **依赖注入友好的初始化**：通过 `SetupAuthCodeCredential` 函数完成凭证的配置和启动

该模块采用**延迟初始化 + 自动续期**的设计模式，确保在整个 SDK 生命周期内认证令牌始终有效。

---

## 类型定义详解

### 1. LoginTokenRefresher

```go
type LoginTokenRefresher func(ctx context.Context, authCode string) (sessionId, endUserId, loginToken string, expiresAt time.Time, err error)
```

| 属性 | 说明 |
|------|------|
| 类型 | 函数类型 |
| 用途 | 将 AuthCode 兑换为 LoginToken 的回调函数 |
| 调用时机 | 首次调用 `Refresh()` 时执行 |

**参数说明：**

| 参数名 | 类型 | 说明 |
|--------|------|------|
| ctx | context.Context | 上下文，用于控制请求的生命周期 |
| authCode | string | 待兑换的授权码 |

**返回值说明：**

| 返回值 | 类型 | 说明 |
|--------|------|------|
| sessionId | string | 会话 ID |
| endUserId | string | 终端用户 ID |
| loginToken | string | 登录令牌 |
| expiresAt | time.Time | 令牌过期时间 |
| err | error | 错误信息 |

---

### 2. LoginTokenRefresherFunc

```go
type LoginTokenRefresherFunc func(ctx context.Context, sessionId, endUserId, loginToken string) (newLoginToken string, expiresAt time.Time, err error)
```

| 属性 | 说明 |
|------|------|
| 类型 | 函数类型 |
| 用途 | 刷新已有 LoginToken 的回调函数 |
| 调用时机 | 自动续期定时器触发时执行 |

**参数说明：**

| 参数名 | 类型 | 说明 |
|--------|------|------|
| ctx | context.Context | 上下文 |
| sessionId | string | 当前会话 ID |
| endUserId | string | 当前终端用户 ID |
| loginToken | string | 当前登录令牌 |

**返回值说明：**

| 返回值 | 类型 | 说明 |
|--------|------|------|
| newLoginToken | string | 新登录令牌 |
| expiresAt | time.Time | 新令牌过期时间 |
| err | error | 错误信息 |

---

### 3. AuthCodeCredential

```go
type AuthCodeCredential struct {
    authCode        string
    sessionId       string
    endUserId       string
    loginToken      string
    tokenExpiresAt  time.Time
    tokenRefresher  LoginTokenRefresher
    refreshFunc     LoginTokenRefresherFunc
    mu              sync.RWMutex
    stopCh          chan struct{}
    refreshInterval time.Duration
    logger          *slog.Logger
}
```

**字段说明：**

| 字段名 | 类型 | 可见性 | 说明 |
|--------|------|--------|------|
| authCode | string | 私有 | 原始授权码，创建时传入 |
| sessionId | string | 私有 | 兑换后获得的会话 ID |
| endUserId | string | 私有 | 兑换后获得的终端用户 ID |
| loginToken | string | 私有 | 登录令牌，用于 API 认证 |
| tokenExpiresAt | time.Time | 私有 | 登录令牌的过期时间 |
| tokenRefresher | LoginTokenRefresher | 私有 | AuthCode -> LoginToken 兑换函数 |
| refreshFunc | LoginTokenRefresherFunc | 私有 | LoginToken 刷新函数 |
| mu | sync.RWMutex | 私有 | 读写互斥锁，保护并发访问 |
| stopCh | chan struct{} | 私有 | 停止信号通道，用于终止自动刷新 |
| refreshInterval | time.Duration | 私有 | 自动刷新间隔，默认 30 分钟 |
| logger | *slog.Logger | 私有 | 结构化日志记录器 |

---

### 4. TokenAPI

```go
type TokenAPI interface {
    GetStsToken(ctx context.Context, authCode string) (sessionId, endUserId, loginToken string, err error)
    RefreshLoginToken(ctx context.Context, clientId, sessionId, endUserId, loginToken string) (newLoginToken string, err error)
}
```

| 属性 | 说明 |
|------|------|
| 类型 | 接口 |
| 用途 | 定义令牌交换 API 的最小接口，避免导入 cloudapi 造成循环依赖 |

**方法说明：**

| 方法名 | 说明 |
|--------|------|
| GetStsToken | 通过 AuthCode 获取 STS 令牌（SessionId + EndUserId + LoginToken） |
| RefreshLoginToken | 使用现有令牌信息刷新 LoginToken |

---

### 5. AuthCodeSetupConfig

```go
type AuthCodeSetupConfig interface {
    Logger() *slog.Logger
    ClientID() string
    AuthCodeRefreshInterval() time.Duration
    LoginTokenDefaultExpiry() time.Duration
}
```

| 属性 | 说明 |
|------|------|
| 类型 | 接口 |
| 用途 | 定义凭证初始化所需的最小配置接口 |

**方法说明：**

| 方法名 | 返回值 | 说明 |
|--------|--------|------|
| Logger() | *slog.Logger | 获取日志记录器 |
| ClientID() | string | 获取客户端 ID |
| AuthCodeRefreshInterval() | time.Duration | 获取 AuthCode 刷新间隔 |
| LoginTokenDefaultExpiry() | time.Duration | 获取 LoginToken 默认过期时长 |

---

### 6. authError（内部错误类型）

```go
type authError struct {
    code    int
    codeStr string
    message string
}
```

| 字段名 | 类型 | 说明 |
|--------|------|------|
| code | int | 数字错误码 |
| codeStr | string | 字符串错误码 |
| message | string | 错误描述信息 |

---

## 方法签名和说明

### NewAuthCodeCredential

```go
func NewAuthCodeCredential(authCode string) *AuthCodeCredential
```

| 属性 | 说明 |
|------|------|
| 功能 | 创建一个新的 AuthCode 凭证实例 |
| 输入 | authCode (string) - 授权码 |
| 返回 | *AuthCodeCredential - 凭证实例 |
| 说明 | 实际的令牌兑换发生在调用 `Refresh()` 或首次 `SignRequest()` 时。默认刷新间隔为 30 分钟 |

---

### SetLogger

```go
func (c *AuthCodeCredential) SetLogger(logger *slog.Logger)
```

| 属性 | 说明 |
|------|------|
| 功能 | 注入结构化日志记录器 |
| 输入 | logger (*slog.Logger) - 日志记录器 |
| 返回 | 无 |
| 线程安全 | 是（使用 mu.Lock 保护） |

---

### SetTokenRefresher

```go
func (c *AuthCodeCredential) SetTokenRefresher(fn LoginTokenRefresher)
```

| 属性 | 说明 |
|------|------|
| 功能 | 注入 AuthCode 到 LoginToken 的兑换函数 |
| 输入 | fn (LoginTokenRefresher) - 兑换函数 |
| 返回 | 无 |
| 说明 | 由 Client 层在初始化期间调用 |
| 线程安全 | 是（使用 mu.Lock 保护） |

---

### SetLoginTokenRefresher

```go
func (c *AuthCodeCredential) SetLoginTokenRefresher(fn LoginTokenRefresherFunc)
```

| 属性 | 说明 |
|------|------|
| 功能 | 注入 LoginToken 刷新函数 |
| 输入 | fn (LoginTokenRefresherFunc) - 刷新函数 |
| 返回 | 无 |
| 线程安全 | 是（使用 mu.Lock 保护） |

---

### SetRefreshInterval

```go
func (c *AuthCodeCredential) SetRefreshInterval(interval time.Duration)
```

| 属性 | 说明 |
|------|------|
| 功能 | 设置令牌自动刷新间隔 |
| 输入 | interval (time.Duration) - 刷新间隔 |
| 返回 | 无 |
| 说明 | 必须在 `StartAutoRefresh()` 之前调用 |
| 线程安全 | 是（使用 mu.Lock 保护） |

---

### TokenInfo

```go
func (c *AuthCodeCredential) TokenInfo() (sessionId, endUserId, loginTokenPrefix string, expiresAt time.Time, isExpired bool)
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回当前令牌信息（用于调试） |
| 输入 | 无 |
| 返回 | sessionId, endUserId, loginTokenPrefix（截断至 20 字符）, expiresAt, isExpired |
| 线程安全 | 是（使用 mu.RLock 保护） |

---

### LoginToken

```go
func (c *AuthCodeCredential) LoginToken() string
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回完整的 LoginToken 字符串 |
| 输入 | 无 |
| 返回 | string - 完整的登录令牌 |
| 线程安全 | 是（使用 mu.RLock 保护） |

---

### SessionID

```go
func (c *AuthCodeCredential) SessionID() string
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回完整的 SessionId 字符串 |
| 输入 | 无 |
| 返回 | string - 完整的会话 ID |
| 线程安全 | 是（使用 mu.RLock 保护） |

---

### Type

```go
func (c *AuthCodeCredential) Type() model.AuthType
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回认证类型 |
| 返回 | model.AuthTypeAuthCode |

---

### PermissionLevel

```go
func (c *AuthCodeCredential) PermissionLevel() model.PermissionLevel
```

| 属性 | 说明 |
|------|------|
| 功能 | 返回权限级别 |
| 返回 | model.PermissionUser（用户级权限） |

---

### IsExpired

```go
func (c *AuthCodeCredential) IsExpired() bool
```

| 属性 | 说明 |
|------|------|
| 功能 | 检查令牌是否已过期 |
| 返回 | bool - true 表示已过期或未初始化 |
| 线程安全 | 是（使用 mu.RLock 保护） |

---

### Refresh

```go
func (c *AuthCodeCredential) Refresh(ctx context.Context) error
```

| 属性 | 说明 |
|------|------|
| 功能 | 兑换 AuthCode 或刷新已有 LoginToken |
| 输入 | ctx (context.Context) - 上下文 |
| 返回 | error - 兑换/刷新失败时返回错误 |

**逻辑说明：**
- 如果 `sessionId` 或 `loginToken` 为空：调用 `tokenRefresher` 执行首次 AuthCode -> LoginToken 兑换
- 如果已有令牌：调用 `refreshFunc` 刷新现有 LoginToken
- 如果对应的回调函数未配置，返回 `authError`

---

### StartAutoRefresh

```go
func (c *AuthCodeCredential) StartAutoRefresh(ctx context.Context) error
```

| 属性 | 说明 |
|------|------|
| 功能 | 启动后台 goroutine 定期自动刷新 LoginToken |
| 输入 | ctx (context.Context) - 上下文 |
| 返回 | error - 首次刷新失败时返回错误 |

**执行流程：**
1. 首先调用 `Refresh(ctx)` 执行初始令牌兑换
2. 启动 `autoRefreshLoop(ctx)` 后台 goroutine

---

### StopAutoRefresh

```go
func (c *AuthCodeCredential) StopAutoRefresh()
```

| 属性 | 说明 |
|------|------|
| 功能 | 停止自动令牌刷新 |
| 说明 | 关闭 stopCh 通道，触发后台 goroutine 退出 |

---

### SignRequest

```go
func (c *AuthCodeCredential) SignRequest(req *http.Request) error
```

| 属性 | 说明 |
|------|------|
| 功能 | 为 HTTP 请求添加认证头 |
| 输入 | req (*http.Request) - HTTP 请求 |
| 返回 | error - 刷新失败时返回错误 |

**逻辑说明：**
1. 读取当前令牌，检查是否过期
2. 如果过期，先调用 `Refresh()` 刷新令牌
3. 设置 `Authorization: Bearer <token>` 请求头

---

### SetupAuthCodeCredential

```go
func SetupAuthCodeCredential(
    cred *AuthCodeCredential,
    cfg AuthCodeSetupConfig,
    api TokenAPI,
) error
```

| 属性 | 说明 |
|------|------|
| 功能 | 配置 AuthCodeCredential 并启动自动令牌刷新 |
| 输入 | cred - 凭证实例, cfg - 配置接口, api - 令牌 API 接口 |
| 返回 | error - 配置或启动失败时返回错误 |
| 调用者 | 由 ServiceContainer 在初始化期间调用 |

**执行流程：**
1. 注入日志记录器
2. 设置刷新间隔（如果配置中提供了）
3. 配置 `tokenRefresher` 回调（先调用 `GetStsToken`，再调用 `RefreshLoginToken`）
4. 配置 `refreshFunc` 回调（调用 `RefreshLoginToken`）
5. 启动自动令牌刷新

---

### truncate（内部函数）

```go
func truncate(s string, maxLen int) string
```

| 属性 | 说明 |
|------|------|
| 功能 | 将字符串截断至指定长度，超出部分用 "..." 替代 |
| 输入 | s (string) - 原始字符串, maxLen (int) - 最大长度 |
| 返回 | string - 截断后的字符串 |

---

## 认证流程

### AuthCode 认证时序

```
用户/App                  SDK Client                 AuthCodeCredential              TokenAPI (CloudAPI)
  |                          |                               |                              |
  |-- NewAuthCode(authCode)-->|                               |                              |
  |                          |-- NewAuthCodeCredential ----->|                              |
  |                          |                               |                              |
  |                          |-- NewServiceContainer ------>|                              |
  |                          |                               |-- SetupAuthCodeCredential -->|
  |                          |                               |                              |
  |                          |                               |-- tokenRefresher ----------->|
  |                          |                               |                              |-- GetStsToken(authCode)
  |                          |                               |<-- sessionId,userId,token ---|
  |                          |                               |                              |-- RefreshLoginToken(...)
  |                          |                               |<-- newLoginToken ------------|
  |                          |                               |                              |
  |                          |                               |-- autoRefreshLoop 启动       |
  |                          |                               |   (每30分钟刷新)              |
  |                          |                               |                              |
  |-- 发起 API 请求 --------->|                               |                              |
  |                          |-- SignRequest(req) ---------->|                              |
  |                          |                               |-- [检查过期?]                |
  |                          |                               |-- [如需刷新则 Refresh()]     |
  |                          |                               |-- req.Header.Set("Bearer...")|
  |                          |<-- 已签名的请求 --------------|                              |
```

### 首次令牌兑换详细流程

```
1. SetupAuthCodeCredential 被调用
2. 配置 tokenRefresher 匿名函数:
   a. 调用 api.GetStsToken(ctx, authCode)
      返回: sessionId, endUserId, loginToken
   b. 调用 api.RefreshLoginToken(ctx, clientId, sessionId, endUserId, loginToken)
      返回: newLoginToken
   c. 计算 expiresAt = now + cfg.LoginTokenDefaultExpiry()
   d. 返回: sessionId, endUserId, newLoginToken, expiresAt
3. 配置 refreshFunc 匿名函数:
   a. 调用 api.RefreshLoginToken(ctx, clientId, sessionId, endUserId, loginToken)
      返回: newLoginToken
   b. 计算 expiresAt = now + cfg.LoginTokenDefaultExpiry()
   c. 返回: newLoginToken, expiresAt
4. 调用 StartAutoRefresh(context.Background())
   a. 执行首次 Refresh() -> 触发 tokenRefresher
   b. 启动 autoRefreshLoop 后台 goroutine
```

---

## 生命周期管理

### 创建阶段

```go
cred := internalauth.NewAuthCodeCredential(authCode)
// 此时仅存储 authCode，尚未进行令牌兑换
```

### 配置阶段（由 ServiceContainer 自动完成）

```go
err := internalauth.SetupAuthCodeCredential(cred, cfg, adapter)
// 完成令牌兑换，启动自动刷新
```

### 运行阶段

- 后台 goroutine 每 30 分钟自动刷新 LoginToken
- 每次 HTTP 请求通过 `SignRequest` 自动附加认证头
- 如果请求时发现令牌过期，立即同步刷新后再发送请求

### 销毁阶段

```go
cred.StopAutoRefresh()
// 关闭 stopCh 通道，后台 goroutine 退出
```

通常在 `ServiceContainer.Close()` 中自动调用。

---

## 伪代码示例

### 基本使用

```
// 步骤 1: 创建凭证
credential = NewAuthCodeCredential("user-auth-code-xxx")

// 步骤 2: 配置并启动自动刷新（通常由 ServiceContainer 完成）
SetupAuthCodeCredential(credential, config, tokenAPI)
    |
    +-- SetLogger(config.Logger())
    +-- SetRefreshInterval(config.AuthCodeRefreshInterval())
    +-- SetTokenRefresher(anonymous function)
    |       |
    |       +-- api.GetStsToken(authCode) -> sessionId, endUserId, loginToken
    |       +-- api.RefreshLoginToken(clientId, sessionId, endUserId, loginToken) -> newLoginToken
    |       +-- expiresAt = now + LoginTokenDefaultExpiry
    |       +-- return sessionId, endUserId, newLoginToken, expiresAt
    |
    +-- SetLoginTokenRefresher(anonymous function)
    |       |
    |       +-- api.RefreshLoginToken(clientId, sessionId, endUserId, loginToken) -> newLoginToken
    |       +-- expiresAt = now + LoginTokenDefaultExpiry
    |       +-- return newLoginToken, expiresAt
    |
    +-- StartAutoRefresh(context.Background())
            |
            +-- Refresh() --> 执行首次令牌兑换
            +-- go autoRefreshLoop() --> 启动后台定时器

// 步骤 3: 使用凭证发送请求
credential.SignRequest(httpRequest)
    |
    +-- 检查 token 是否过期
    +-- 如果过期: Refresh() --> 刷新令牌
    +-- httpRequest.Header["Authorization"] = "Bearer " + token

// 步骤 4: 清理资源
credential.StopAutoRefresh()
```

### 自动刷新循环

```
autoRefreshLoop(ctx):
    ticker = NewTicker(refreshInterval)  // 默认 30 分钟
    defer ticker.Stop()

    loop:
        select:
            case <- ticker.C:
                err = Refresh(ctx)
                if err != nil:
                    logger.Error("auto-refresh failed", err)

            case <- stopCh:
                return  // 退出循环

            case <- ctx.Done():
                return  // 上下文取消，退出循环
```

---

## 线程安全说明

`AuthCodeCredential` 是**线程安全**的，使用了以下同步机制：

| 场景 | 锁类型 | 说明 |
|------|--------|------|
| 读取令牌信息 | `sync.RWMutex`（读锁） | `TokenInfo()`, `LoginToken()`, `SessionID()`, `IsExpired()` |
| 修改配置 | `sync.RWMutex`（写锁） | `SetLogger()`, `SetTokenRefresher()`, `SetLoginTokenRefresher()`, `SetRefreshInterval()` |
| 刷新令牌 | `sync.RWMutex`（写锁） | `Refresh()` 持有完整的写锁 |
| 请求签名 | `sync.RWMutex`（读锁） | `SignRequest()` 中读取令牌使用读锁，刷新时临时释放读锁再调用 `Refresh()` |

**注意事项：**
- `SignRequest()` 在检测到令牌过期时，先释放读锁，然后调用 `Refresh()`（持有写锁），重新获取读锁读取新令牌。这种设计避免了在持有读锁时尝试获取写锁导致的死锁
- `stopCh` 通道的关闭操作是并发安全的，可以安全地从任何 goroutine 调用 `StopAutoRefresh()`

---

## 注意事项

1. **必须在发起 API 请求前完成初始化**：`SetupAuthCodeCredential` 会执行首次令牌兑换，如果失败则返回错误。ServiceContainer 的创建会因此失败

2. **RefreshInterval 必须在 StartAutoRefresh 之前设置**：如果在自动刷新启动后调用 `SetRefreshInterval`，不会影响已运行的 ticker

3. **stopCh 只能关闭一次**：重复调用 `StopAutoRefresh()` 会导致 panic（关闭已关闭的 channel）。确保只调用一次

4. **ctx 的传递**：`StartAutoRefresh` 使用 `context.Background()`，这意味着自动刷新不会因外部上下文取消而停止，只能通过 `StopAutoRefresh()` 停止

5. **SignRequest 的同步刷新**：当 `SignRequest` 检测到令牌过期时，会同步调用 `Refresh()` 阻塞当前请求。这可能导致请求延迟增加

6. **日志脱敏**：`TokenInfo()` 返回的 `loginTokenPrefix` 会被截断至 20 字符并附加 "..."，防止完整令牌泄露

7. **循环依赖避免**：`TokenAPI` 接口定义在 auth 包中而不是 cloudapi 包中，避免了 auth -> cloudapi -> auth 的循环依赖

8. **错误类型区分**：配置缺失时返回内部 `authError` 类型，API 调用失败时返回 `model.SDKError` 类型
