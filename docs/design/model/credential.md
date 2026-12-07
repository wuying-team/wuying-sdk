# credential.md - 凭证模型文档

## 1. 文件概述

**文件路径**: `wuying-sdk-go/model/credential.go`

本文件定义了无影 SDK 中认证凭证（Credential）的核心抽象。它通过接口的方式统一了不同认证方式的公共行为，为 SDK 提供了可扩展的认证架构。当前支持 AuthCode（授权码）鉴权模式，未来可以方便地扩展其他认证方式。

**核心职责**:
- 定义认证类型枚举（AuthType）
- 定义权限级别枚举（PermissionLevel）
- 定义 `Credential` 接口，规范所有认证实现必须提供的方法
- 为 HTTP 请求签名、凭证过期检测、凭证刷新等提供统一的抽象

---

## 2. 类型定义

### 2.1 AuthType（认证类型枚举）

```go
type AuthType int
```

表示认证方式的类型。

| 常量名 | 值 | 说明 |
|--------|-----|------|
| `AuthTypeAuthCode` | `1` | AuthCode（授权码）鉴权模式 |

### 2.2 PermissionLevel（权限级别枚举）

```go
type PermissionLevel int
```

表示凭证的权限级别。

| 常量名 | 值 | 说明 |
|--------|-----|------|
| `PermissionUser` | `2` | 用户级权限 |

### 2.3 Credential（凭证接口）

```go
type Credential interface {
    Type() AuthType
    PermissionLevel() PermissionLevel
    SignRequest(req *http.Request) error
    IsExpired() bool
    Refresh(ctx context.Context) error
}
```

所有认证方法必须实现的接口。该接口定义了认证的核心行为：获取类型、获取权限级别、签名请求、检测过期、刷新凭证。

---

## 3. 字段说明

本文件不包含结构体字段定义（`AuthType` 和 `PermissionLevel` 为枚举类型，`Credential` 为接口类型）。具体实现该接口的结构体（如 `AuthCodeCredential`）会在其他文件中定义。

---

## 4. 方法签名与说明

### 4.1 AuthType.String

```go
func (t AuthType) String() string
```

| 项目 | 说明 |
|------|------|
| **输入参数** | 无（接收者为 `AuthType` 值） |
| **返回值** | `string` - 认证类型的字符串表示 |
| **功能描述** | 返回 `AuthType` 的可读字符串。对于 `AuthTypeAuthCode`（值 1）返回 `"AuthCode"`，对于未知值返回 `"Unknown"`。 |

**实现逻辑**:
```
FUNCTION (t AuthType) String():
    SWITCH t:
        CASE AuthTypeAuthCode:
            RETURN "AuthCode"
        DEFAULT:
            RETURN "Unknown"
```

### 4.2 Credential.Type

```go
func (c Credential) Type() AuthType
```

| 项目 | 说明 |
|------|------|
| **输入参数** | 无 |
| **返回值** | `AuthType` - 该凭证的认证类型 |
| **功能描述** | 返回凭证的认证类型，用于判断当前凭证使用的是哪种认证方式。 |

### 4.3 Credential.PermissionLevel

```go
func (c Credential) PermissionLevel() PermissionLevel
```

| 项目 | 说明 |
|------|------|
| **输入参数** | 无 |
| **返回值** | `PermissionLevel` - 该凭证的权限级别 |
| **功能描述** | 返回凭证的权限级别，用于判断该凭证具有的操作权限范围。 |

### 4.4 Credential.SignRequest

```go
func (c Credential) SignRequest(req *http.Request) error
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `req *http.Request` - 需要签名的 HTTP 请求对象 |
| **返回值** | `error` - 签名失败时返回错误，成功时返回 nil |
| **功能描述** | 对 HTTP 请求进行签名处理。通常包括添加认证头（如 Authorization、Token）、计算签名值、设置时间戳等操作。这是每次发送 API 请求前必须调用的方法。 |

### 4.5 Credential.IsExpired

```go
func (c Credential) IsExpired() bool
```

| 项目 | 说明 |
|------|------|
| **输入参数** | 无 |
| **返回值** | `bool` - `true` 表示凭证已过期，`false` 表示凭证有效 |
| **功能描述** | 检测凭证是否已过期。通常在发送请求前调用，如果返回 `true` 则需要先调用 `Refresh()` 刷新凭证。 |

### 4.6 Credential.Refresh

```go
func (c Credential) Refresh(ctx context.Context) error
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `ctx context.Context` - 上下文，用于控制超时和取消 |
| **返回值** | `error` - 刷新失败时返回错误，成功时返回 nil |
| **功能描述** | 刷新凭证。当凭证即将过期或已过期时调用，通过重新获取授权码或 Token 来更新凭证状态。 |

---

## 5. 使用场景

### 场景一：SDK 初始化时创建凭证

```
[用户配置] ──► [根据 AuthType 创建对应 Credential 实现] ──► [注入到 SDK Client]
```

### 场景二：发送请求前签名

```
[构造 HTTP 请求] ──► [Credential.SignRequest(req)] ──► [发送签名后的请求]
```

### 场景三：自动刷新过期凭证

```
[发送请求前] ──► [Credential.IsExpired()]
                     │
                     ├─ true  ──► [Credential.Refresh(ctx)] ──► [继续发送]
                     │
                     └─ false ──► [直接发送]
```

### 场景四：权限校验

```
[执行操作前] ──► [Credential.PermissionLevel()] ──► [检查是否有足够权限]
                     │
                     ├─ PermissionUser ──► [允许用户级操作]
                     └─ 其他 ──► [拒绝或降级处理]
```

---

## 6. 数据流转图

### 6.1 凭证生命周期

```
[创建 Credential]
        │
        ▼
[IsExpired?] ── No ──► [SignRequest] ──► [发送请求]
        │                                        │
       Yes                                       ▼
        │                                 [处理响应]
        ▼
[Refresh(ctx)] ──► [SignRequest] ──► [发送请求]
```

### 6.2 请求签名流程

```
[原始 HTTP Request]
        │
        ▼
[credential.SignRequest(req)]
        │
        ├──► 检查 IsExpired()
        │       │
        │      过期 ──► Refresh() ──► 获取新凭证
        │
        ├──► 在 Request Header 中添加认证信息
        │       ├── Authorization: Bearer <token>
        │       ├── X-Auth-Type: <type>
        │       └── 其他签名头...
        │
        ▼
[已签名的 HTTP Request]
```

### 6.3 接口实现关系

```
          ┌─────────────────────┐
          │   Credential        │  (接口)
          │  ─────────────────  │
          │  Type()             │
          │  PermissionLevel()  │
          │  SignRequest()      │
          │  IsExpired()        │
          │  Refresh()          │
          └─────────┬───────────┘
                    │ implements
                    ▼
        ┌───────────────────────┐
        │ AuthCodeCredential    │  (具体实现，在其他文件中)
        │  ───────────────────  │
        │  authCode string      │
        │  token string         │
        │  expiresAt time.Time  │
        │  ...                  │
        └───────────────────────┘
```

---

## 7. 伪代码示例

### 7.1 AuthType 字符串转换

```
FUNCTION (t AuthType) String():
    IF t == 1:  // AuthTypeAuthCode
        RETURN "AuthCode"
    ELSE:
        RETURN "Unknown"
```

### 7.2 典型的 Credential 实现（伪代码）

```
STRUCT AuthCodeCredential:
    authCode  string
    token     string
    expiresAt time.Time
    apiClient APIClient

    FUNCTION Type() AuthType:
        RETURN AuthTypeAuthCode

    FUNCTION PermissionLevel() PermissionLevel:
        RETURN PermissionUser

    FUNCTION SignRequest(req *http.Request) error:
        IF this.IsExpired():
            err = this.Refresh(req.Context())
            IF err IS NOT nil:
                RETURN err

        req.Header.Set("Authorization", "Bearer " + this.token)
        req.Header.Set("X-Auth-Type", "AuthCode")
        RETURN nil

    FUNCTION IsExpired() bool:
        RETURN now() >= this.expiresAt

    FUNCTION Refresh(ctx context.Context) error:
        response, err = this.apiClient.GetToken(ctx, this.authCode)
        IF err IS NOT nil:
            RETURN err

        this.token = response.Token
        this.expiresAt = now() + response.ExpiresIn
        RETURN nil
```

### 7.3 SDK Client 使用 Credential

```
CLASS SDKClient:
    credential Credential

    FUNCTION NewClient(cred Credential):
        this.credential = cred

    FUNCTION DoRequest(method, url, body):
        req = CreateRequest(method, url, body)

        // 签名请求（自动处理过期刷新）
        err = this.credential.SignRequest(req)
        IF err IS NOT nil:
            RETURN nil, err

        // 发送请求
        resp = SendRequest(req)
        RETURN resp, nil
```

### 7.4 权限检查逻辑

```
FUNCTION CheckPermission(cred Credential, requiredLevel PermissionLevel) bool:
    currentLevel = cred.PermissionLevel()

    SWITCH currentLevel:
        CASE PermissionUser:
            IF requiredLevel <= PermissionUser:
                RETURN true
            ELSE:
                RETURN false
        DEFAULT:
            RETURN false
```

---

## 8. 注意事项和边界条件

### 8.1 接口设计

1. **接口隔离**: `Credential` 接口仅包含认证相关的方法，遵循接口隔离原则。每个方法都有明确的职责。
2. **实现透明性**: SDK 的上层代码只依赖 `Credential` 接口，不依赖具体实现。这使得未来添加新的认证方式（如 OAuth2、AK/SK 等）时无需修改上层代码。

### 8.2 请求签名

1. **线程安全**: `SignRequest` 可能在多个 goroutine 中并发调用，实现时需要确保线程安全，特别是在检查和刷新过期凭证时。
2. **签名副作用**: `SignRequest` 会修改传入的 `*http.Request` 对象（添加 Header），调用者需要确保该请求对象在签名后不会被其他代码修改。

### 8.3 过期与刷新

1. **过期检测时机**: 建议在每次发送请求前调用 `IsExpired()`，而不是依赖定时刷新。这样可以确保凭证始终有效。
2. **刷新并发**: 当多个请求同时发现凭证过期时，应避免并发刷新（多个 goroutine 同时调用 `Refresh`）。实现时可以使用 `sync.Once` 或分布式锁来保证只刷新一次。
3. **刷新失败处理**: `Refresh` 失败时应返回错误，由调用方决定重试策略。不应在 `Refresh` 内部无限重试。

### 8.4 AuthType 扩展

1. **当前仅支持 AuthCode**: 目前 `AuthType` 只定义了 `AuthTypeAuthCode`（值 1）。如果新增认证类型，需要在此处添加常量，并实现对应的 `Credential`。
2. **String 方法维护**: 新增 `AuthType` 后，需要同步更新 `String()` 方法中的 switch 分支。

### 8.5 PermissionLevel 扩展

1. **当前仅支持用户级权限**: `PermissionLevel` 目前只定义了 `PermissionUser`（值 2）。未来可能扩展管理员级、系统级等更高权限级别。
2. **权限比较**: 权限级别使用整数表示，可以支持大小比较（数值越大权限越高）。但具体比较逻辑应由业务层决定。

### 8.6 上下文传递

1. **`Refresh` 方法的 `ctx` 参数**: `Refresh` 接收 `context.Context` 参数，支持超时控制和取消。实现时应遵守 context 的生命周期，避免在 context 取消后继续执行。
