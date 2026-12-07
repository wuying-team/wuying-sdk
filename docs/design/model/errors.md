# errors.md - 错误模型文档

## 1. 文件概述

**文件路径**: `wuying-sdk-go/model/errors.go`

本文件定义了无影 SDK 的完整错误体系。它采用结构化的错误设计，以 `SDKError` 为基础错误类型，通过嵌入（embedding）派生出多种具体错误类型，覆盖网络、超时、认证、权限、业务逻辑、限流、服务端等各个维度的错误场景。此外，还提供了丰富的辅助构造函数，方便 SDK 各模块统一创建和包装错误。

**核心职责**:
- 定义基础错误类型 `SDKError` 及其通用字段
- 定义 7 种具体错误子类型（`NetworkError`、`TimeoutError`、`AuthError`、`PermissionError`、`BusinessError`、`RateLimitError`、`ServerError`）
- 定义 `APIError` 用于表示远程 API 的错误响应
- 提供 `NewSDKError`、`NewSDKErrorWithRequestID`、`WrapError` 等辅助构造函数
- 所有错误类型均实现 Go 标准 `error` 接口

---

## 2. 类型定义

### 2.1 SDKError（基础错误类型）

```go
type SDKError struct {
    Code      int    `json:"code"`
    CodeStr   string `json:"code_str"`
    Message   string `json:"message"`
    RequestID string `json:"request_id,omitempty"`
}
```

SDK 所有错误的基类。包含数字错误码、字符串错误码、错误描述和请求 ID。

### 2.2 NetworkError（网络错误）

```go
type NetworkError struct {
    SDKError
    Cause error
}
```

表示网络连接问题（如 DNS 解析失败、连接被拒绝等）。嵌入 `SDKError`，并额外包含底层错误原因。

### 2.3 TimeoutError（超时错误）

```go
type TimeoutError struct {
    SDKError
    Cause error
}
```

表示请求超时。嵌入 `SDKError`，并包含底层错误原因。

### 2.4 AuthError（认证错误）

```go
type AuthError struct {
    SDKError
}
```

表示认证或授权失败（如 Token 无效、签名错误等）。仅嵌入 `SDKError`，无额外字段。

### 2.5 PermissionError（权限错误）

```go
type PermissionError struct {
    SDKError
    Required string
    Current  string
}
```

表示权限不足。额外包含所需权限（`Required`）和当前权限（`Current`）。

### 2.6 BusinessError（业务错误）

```go
type BusinessError struct {
    SDKError
    ErrorCode string `json:"error_code"`
}
```

表示来自 API 的业务逻辑错误。额外包含业务错误码（`ErrorCode`）。

### 2.7 RateLimitError（限流错误）

```go
type RateLimitError struct {
    SDKError
    RetryAfterMs int64
}
```

表示请求频率受限（触发了限流策略）。额外包含建议的重试等待时间（毫秒）。

### 2.8 ServerError（服务端错误）

```go
type ServerError struct {
    SDKError
    StatusCode int
}
```

表示服务端内部错误（HTTP 5xx）。额外包含 HTTP 状态码。

### 2.9 APIError（API 错误）

```go
type APIError struct {
    StatusCode int
    Action     string
    Version    string
    Endpoint   string
    Code       string `json:"Code"`
    Message    string `json:"Message"`
    RequestID  string `json:"RequestId"`
    RawBody    []byte
}
```

表示远程 API 返回的错误响应，包含完整的上下文信息。与其他错误类型不同，`APIError` 不继承 `SDKError`，是一个独立的错误类型。

### 2.10 ErrorCode（错误码枚举，来自 internal/errors/codes.go）

```go
type ErrorCode int
```

定义了 SDK 各模块使用的数字错误码，按类别划分：

| 范围 | 类别 | 说明 |
|------|------|------|
| 1000-1999 | SDK Core | SDK 核心错误 |
| 2000-2999 | Authentication | 认证错误 |
| 3000-3999 | Network/Transport | 网络/传输错误 |
| 4000-4999 | IM | 即时通讯错误 |
| 5000-5999 | Agent/Business | Agent/业务错误 |
| 6000-6999 | Configuration | 配置错误 |
| 9000-9999 | Unknown/Generic | 未知错误 |

**已定义的错误码常量**:

| 常量名 | 值 | 说明 |
|--------|-----|------|
| `ErrCodeUnknown` | 9000 | 未知错误 |
| `ErrCodeInternal` | 1000 | 内部错误 |
| `ErrCodeInvalidParameter` | 1001 | 参数无效 |
| `ErrCodeNotInitialized` | 1002 | 未初始化 |
| `ErrCodeClosed` | 1003 | 已关闭 |
| `ErrCodeAuthFailed` | 2000 | 认证失败 |
| `ErrCodeTokenExpired` | 2001 | Token 过期 |
| `ErrCodeTokenInvalid` | 2002 | Token 无效 |
| `ErrCodePermissionDenied` | 2003 | 权限不足 |
| `ErrCodeCredentialError` | 2004 | 凭证错误 |
| `ErrCodeNetworkError` | 3000 | 网络错误 |
| `ErrCodeTimeout` | 3001 | 请求超时 |
| `ErrCodeRateLimited` | 3002 | 请求频率受限 |
| `ErrCodeServerError` | 3003 | 服务端错误 |
| `ErrCodeIMInitFailed` | 4000 | IM 初始化失败 |
| `ErrCodeIMLoginFailed` | 4001 | IM 登录失败 |
| `ErrCodeIMReLoginFailed` | 4002 | IM 重新登录失败 |
| `ErrCodeIMSendFailed` | 4003 | IM 发送消息失败 |
| `ErrCodeIMTokenFailed` | 4004 | IM Token 获取失败 |
| `ErrCodeIMNotReady` | 4005 | IM 未就绪 |
| `ErrCodeIMDBClosed` | 4006 | IM 数据库已关闭 |
| `ErrCodeAgentNotFound` | 5000 | Agent 不存在 |
| `ErrCodeSessionNotFound` | 5001 | 会话不存在 |
| `ErrCodeGroupNotFound` | 5002 | 群组不存在 |
| `ErrCodeBusinessError` | 5999 | 业务错误 |
| `ErrCodeConfigInvalid` | 6000 | 配置无效 |
| `ErrCodeConfigMissing` | 6001 | 配置缺失 |

**ErrorCode 的方法**:

| 方法签名 | 返回值 | 说明 |
|----------|--------|------|
| `(c ErrorCode) Message() string` | `string` | 返回错误码对应的默认英文描述 |
| `(c ErrorCode) Code() int` | `int` | 返回错误码的数值 |

---

## 3. 字段说明

### 3.1 SDKError 字段详情

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `Code` | `int` | `code` | 是 | 数字错误码（如 1000, 2000, 3000 等） |
| `CodeStr` | `string` | `code_str` | 是 | 字符串错误码（已废弃，为兼容性保留） |
| `Message` | `string` | `message` | 是 | 错误描述信息 |
| `RequestID` | `string` | `request_id,omitempty` | 否 | 请求 ID，用于追踪排查问题 |

### 3.2 NetworkError 额外字段

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `Cause` | `error` | - | 否 | 底层网络错误原因，可通过 `Unwrap()` 获取 |

### 3.3 TimeoutError 额外字段

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `Cause` | `error` | - | 否 | 底层超时错误原因，可通过 `Unwrap()` 获取 |

### 3.4 PermissionError 额外字段

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `Required` | `string` | - | 是 | 所需的权限 |
| `Current` | `string` | - | 是 | 当前拥有的权限 |

### 3.5 BusinessError 额外字段

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `ErrorCode` | `string` | `error_code` | 否 | 业务错误码 |

### 3.6 RateLimitError 额外字段

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `RetryAfterMs` | `int64` | - | 否 | 建议重试等待时间（毫秒） |

### 3.7 ServerError 额外字段

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `StatusCode` | `int` | - | 否 | HTTP 状态码（5xx） |

### 3.8 APIError 字段详情

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `StatusCode` | `int` | - | 是 | HTTP 响应状态码 |
| `Action` | `string` | - | 否 | API 操作名称（如 `"GetAuthCode"`） |
| `Version` | `string` | - | 否 | API 版本（如 `"2021-02-18"`） |
| `Endpoint` | `string` | - | 否 | 目标端点 URL |
| `Code` | `string` | `Code` | 是 | API 返回的错误码 |
| `Message` | `string` | `Message` | 是 | API 返回的错误描述 |
| `RequestID` | `string` | `RequestId` | 否 | 请求 ID |
| `RawBody` | `[]byte` | - | 否 | 原始响应体，用于详细错误排查 |

---

## 4. 方法签名与说明

### 4.1 SDKError.Error

```go
func (e *SDKError) Error() string
```

| 项目 | 说明 |
|------|------|
| **输入参数** | 无 |
| **返回值** | `string` - 格式化的错误描述 |
| **功能描述** | 实现 Go `error` 接口。如果 `RequestID` 不为空，输出格式为 `"wuying: [code] codeStr: message (request_id: xxx)"`；否则为 `"wuying: [code] codeStr: message"`。 |

### 4.2 SDKError.GetCode

```go
func (e *SDKError) GetCode() int
```

| 项目 | 说明 |
|------|------|
| **输入参数** | 无 |
| **返回值** | `int` - 数字错误码 |
| **功能描述** | 便捷获取错误码数值，避免直接访问 `Code` 字段。 |

### 4.3 NetworkError.Error

```go
func (e *NetworkError) Error() string
```

| 项目 | 说明 |
|------|------|
| **输入参数** | 无 |
| **返回值** | `string` - 格式化的错误描述 |
| **功能描述** | 输出格式为 `"wuying: [code] codeStr: message: cause"`，包含底层错误原因。 |

### 4.4 NetworkError.Unwrap

```go
func (e *NetworkError) Unwrap() error
```

| 项目 | 说明 |
|------|------|
| **输入参数** | 无 |
| **返回值** | `error` - 底层错误 |
| **功能描述** | 实现 Go 1.13+ 的 `Unwrap` 接口，支持 `errors.Is()` 和 `errors.As()` 进行错误链匹配。 |

### 4.5 TimeoutError.Error

```go
func (e *TimeoutError) Error() string
```

| 项目 | 说明 |
|------|------|
| **输入参数** | 无 |
| **返回值** | `string` - 格式化的错误描述 |
| **功能描述** | 输出格式为 `"wuying: [code] codeStr: message"`（与 SDKError 相同）。 |

### 4.6 TimeoutError.Unwrap

```go
func (e *TimeoutError) Unwrap() error
```

| 项目 | 说明 |
|------|------|
| **输入参数** | 无 |
| **返回值** | `error` - 底层错误 |
| **功能描述** | 实现 `Unwrap` 接口，支持错误链匹配。 |

### 4.7 AuthError.Error

```go
func (e *AuthError) Error() string
```

| 项目 | 说明 |
|------|------|
| **输入参数** | 无 |
| **返回值** | `string` - 格式化的错误描述 |
| **功能描述** | 输出格式为 `"wuying: [code] codeStr: message"`。 |

### 4.8 PermissionError.Error

```go
func (e *PermissionError) Error() string
```

| 项目 | 说明 |
|------|------|
| **输入参数** | 无 |
| **返回值** | `string` - 格式化的错误描述 |
| **功能描述** | 输出格式为 `"wuying: [code] codeStr: message (required: xxx, current: yyy)"`，包含权限对比信息。 |

### 4.9 BusinessError.Error

```go
func (e *BusinessError) Error() string
```

| 项目 | 说明 |
|------|------|
| **输入参数** | 无 |
| **返回值** | `string` - 格式化的错误描述 |
| **功能描述** | 输出格式为 `"wuying: [code] codeStr: [errorCode] message"`，包含业务错误码。 |

### 4.10 RateLimitError.Error

```go
func (e *RateLimitError) Error() string
```

| 项目 | 说明 |
|------|------|
| **输入参数** | 无 |
| **返回值** | `string` - 格式化的错误描述 |
| **功能描述** | 输出格式为 `"wuying: [code] codeStr: message (retry after xxxms)"`，包含建议重试时间。 |

### 4.11 ServerError.Error

```go
func (e *ServerError) Error() string
```

| 项目 | 说明 |
|------|------|
| **输入参数** | 无 |
| **返回值** | `string` - 格式化的错误描述 |
| **功能描述** | 输出格式为 `"wuying: [code] codeStr: [statusCode] message"`，包含 HTTP 状态码。 |

### 4.12 APIError.Error

```go
func (e *APIError) Error() string
```

| 项目 | 说明 |
|------|------|
| **输入参数** | 无 |
| **返回值** | `string` - 格式化的错误描述 |
| **功能描述** | 基础格式为 `"api error [statusCode] code: message"`。如果 `Action` 不为空，追加 `"(action: xxx)"`；如果 `RequestID` 不为空，追加 `"(request_id: xxx)"`；如果 `Endpoint` 不为空，追加 `"(endpoint: xxx)"`。 |

### 4.13 NewSDKError

```go
func NewSDKError(code sdkerr.ErrorCode, message string) *SDKError
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `code sdkerr.ErrorCode` - 错误码枚举值；`message string` - 错误描述 |
| **返回值** | `*SDKError` - 新创建的 SDKError 指针 |
| **功能描述** | 从 `ErrorCode` 枚举创建 `SDKError`。自动从枚举中获取数字码和默认描述。 |

### 4.14 NewSDKErrorWithRequestID

```go
func NewSDKErrorWithRequestID(code sdkerr.ErrorCode, message, requestID string) *SDKError
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `code sdkerr.ErrorCode` - 错误码枚举值；`message string` - 错误描述；`requestID string` - 请求 ID |
| **返回值** | `*SDKError` - 新创建的 SDKError 指针 |
| **功能描述** | 与 `NewSDKError` 类似，额外设置 `RequestID` 字段，便于追踪。 |

### 4.15 WrapError

```go
func WrapError(code sdkerr.ErrorCode, message string, err error) *SDKError
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `code sdkerr.ErrorCode` - 错误码枚举值；`message string` - 错误描述；`err error` - 被包装的原始错误 |
| **返回值** | `*SDKError` - 新创建的 SDKError 指针 |
| **功能描述** | 将原始错误包装为 `SDKError`。错误描述格式为 `"message: originalError"`。 |

---

## 5. 使用场景

### 场景一：网络请求失败

```
[HTTP 请求] ──► [连接失败] ──► [NewSDKError(ErrCodeNetworkError, "无法连接服务器")]
                                      │
                                      ▼
                              [NetworkError{Cause: underlyingErr}]
```

### 场景二：请求超时

```
[HTTP 请求] ──► [超时] ──► [TimeoutError{Cause: context.DeadlineExceeded}]
```

### 场景三：认证失败

```
[SignRequest] ──► [Token 无效] ──► [AuthError] ──► [返回给用户]
```

### 场景四：权限不足

```
[执行操作] ──► [权限检查失败] ──► [PermissionError{Required: "admin", Current: "user"}]
```

### 场景五：限流重试

```
[API 请求] ──► [429 Too Many Requests] ──► [RateLimitError{RetryAfterMs: 5000}]
                                                │
                                                ▼
                                        [sleep(5000ms)] ──► [重试]
```

### 场景六：服务端 5xx 错误

```
[API 请求] ──► [500 Internal Server Error] ──► [ServerError{StatusCode: 500}]
```

### 场景七：API 错误响应

```
[API 请求] ──► [API 返回错误 JSON] ──► [解析为 APIError]
                                          │
                                          ▼
                                  [包含 StatusCode, Action, Code, Message, RequestID, RawBody]
```

---

## 6. 数据流转图

### 6.1 错误继承关系

```
                    error (Go 标准接口)
                         │
              ┌──────────┴──────────┐
              │                     │
         SDKError               APIError (独立类型)
              │
    ┌─────────┼─────────┬──────────┬──────────┬──────────┐
    │         │         │          │          │          │
NetworkError TimeoutError AuthError PermissionError BusinessError RateLimitError ServerError
    │              │
  Unwrap         Unwrap
```

### 6.2 错误处理流程

```
[API 调用]
    │
    ▼
[发生错误?]
    │
    ├─ Yes ──► 判断错误类型
    │              │
    │              ├─ 网络错误 ──► [NetworkError]
    │              ├─ 超时 ─────► [TimeoutError]
    │              ├─ 认证失败 ─► [AuthError]
    │              ├─ 权限不足 ─► [PermissionError]
    │              ├─ 业务错误 ─► [BusinessError]
    │              ├─ 限流 ─────► [RateLimitError]
    │              ├─ 服务端错误 ► [ServerError]
    │              └─ API 错误 ─► [APIError]
    │
    ▼
[返回给用户 / 日志记录 / 错误处理]
```

### 6.3 ErrorCode 到 SDKError 的映射

```
[ErrorCode 枚举] ──► Code() ──► 数字码 (int)
                      │
                      └─► Message() ──► 默认描述 (string)
                                              │
                                              ▼
                                    [NewSDKError(code, detail)]
                                              │
                                              ▼
                                        [SDKError{
                                            Code: code.Code(),
                                            CodeStr: code.Message(),
                                            Message: detail
                                        }]
```

### 6.4 错误链匹配（Go 1.13+）

```
[底层错误: net.OpError]
        │
        ▼ (Wrap / Embed)
[NetworkError{Cause: net.OpError}]
        │
        ▼ errors.Unwrap()
[net.OpError] ◄── errors.Is() / errors.As() 可匹配
```

---

## 7. 伪代码示例

### 7.1 SDKError.Error 格式化

```
FUNCTION (e *SDKError) Error() string:
    IF e.RequestID IS NOT EMPTY:
        RETURN sprintf("wuying: [%d] %s: %s (request_id: %s)",
                       e.Code, e.CodeStr, e.Message, e.RequestID)
    ELSE:
        RETURN sprintf("wuying: [%d] %s: %s",
                       e.Code, e.CodeStr, e.Message)
```

### 7.2 APIError.Error 格式化

```
FUNCTION (e *APIError) Error() string:
    IF e.Action IS NOT EMPTY:
        base = sprintf("api error [%d] %s: %s (action: %s)",
                       e.StatusCode, e.Code, e.Message, e.Action)
    ELSE:
        base = sprintf("api error [%d] %s: %s",
                       e.StatusCode, e.Code, e.Message)

    IF e.RequestID IS NOT EMPTY:
        base = base + sprintf(" (request_id: %s)", e.RequestID)

    IF e.Endpoint IS NOT EMPTY:
        base = base + sprintf(" (endpoint: %s)", e.Endpoint)

    RETURN base
```

### 7.3 NewSDKError 构造

```
FUNCTION NewSDKError(code ErrorCode, message string) *SDKError:
    RETURN &SDKError{
        Code:    code.Code(),      // 如 3000
        CodeStr: code.Message(),   // 如 "network error"
        Message: message           // 自定义详细描述
    }
```

### 7.4 WrapError 构造

```
FUNCTION WrapError(code ErrorCode, message string, err error) *SDKError:
    RETURN &SDKError{
        Code:    code.Code(),
        CodeStr: code.Message(),
        Message: message + ": " + err.Error()  // 追加原始错误信息
    }
```

### 7.5 限流错误重试

```
FUNCTION HandleRateLimit(err *RateLimitError):
    waitMs = err.RetryAfterMs
    IF waitMs <= 0:
        waitMs = 1000  // 默认等待 1 秒

    SLEEP(waitMs 毫秒)
    RETRY request
```

### 7.6 错误类型判断

```
FUNCTION HandleError(err error):
    SWITCH true:
        CASE err IS *NetworkError:
            LOG "网络错误:", err.Cause
            RETRY with backoff

        CASE err IS *TimeoutError:
            LOG "请求超时:", err.Cause
            INCREASE timeout and RETRY

        CASE err IS *AuthError:
            LOG "认证失败"
            REFRESH credential and RETRY

        CASE err IS *RateLimitError:
            LOG "限流, 等待:", err.RetryAfterMs, "ms"
            SLEEP(err.RetryAfterMs) and RETRY

        CASE err IS *PermissionError:
            LOG "权限不足, 需要:", err.Required, "当前:", err.Current
            RETURN error to user

        CASE err IS *APIError:
            LOG "API 错误:", err.Action, err.Code, err.Message
            IF err.StatusCode >= 500:
                RETRY with backoff
            ELSE:
                RETURN error to user

        DEFAULT:
            LOG "未知错误:", err
```

---

## 8. 注意事项和边界条件

### 8.1 错误类型设计

1. **嵌入 vs 独立类型**: `NetworkError`、`TimeoutError`、`AuthError`、`PermissionError`、`BusinessError`、`RateLimitError`、`ServerError` 都通过嵌入 `SDKError` 继承其字段和方法。但 `APIError` 是独立类型，不继承 `SDKError`，因为它有完全不同的字段结构和来源（直接来自远程 API 响应）。
2. **Unwrap 实现**: 只有 `NetworkError` 和 `TimeoutError` 实现了 `Unwrap()` 方法，支持 Go 1.13+ 的错误链机制。其他类型如果需要错误链匹配，也需要实现 `Unwrap()`。

### 8.2 JSON 序列化

1. **`CodeStr` 已废弃**: `SDKError.CodeStr` 的 JSON 标签注释标明 `deprecated`，为兼容性保留。新代码应优先使用 `Code`（数字错误码）。
2. **`omitempty` 字段**: `SDKError.RequestID` 带有 `omitempty` 标签，空值时不序列化。
3. **`APIError` 的 JSON 标签**: `APIError` 的 `Code`、`Message`、`RequestID` 使用大驼峰 JSON 标签（`Code`、`Message`、`RequestId`），这是因为它们直接映射远程 API 的响应格式（如阿里云 POP API）。

### 8.3 ErrorCode 使用

1. **错误码范围**: 不同范围的错误码对应不同类别，使用时应选择对应范围的 `ErrorCode` 常量。如果现有常量不满足需求，应在 `internal/errors/codes.go` 中新增。
2. **Message() 默认描述**: `ErrorCode.Message()` 返回的默认描述为英文。如果需要中文描述，应在 `message` 参数中自行传入。
3. **codeMessages 映射**: 新增 `ErrorCode` 常量后，必须在 `codeMessages` map 中添加对应的默认描述，否则 `Message()` 将返回 `"unknown error"`。

### 8.4 错误处理建议

1. **错误匹配**: 使用 `errors.As()` 进行类型匹配，而非 `type switch` 的默认分支。例如：
   ```go
   var rateLimitErr *model.RateLimitError
   if errors.As(err, &rateLimitErr) {
       // 处理限流
   }
   ```
2. **重试策略**: 对于 `NetworkError`、`TimeoutError`、`ServerError`、`RateLimitError`，建议使用指数退避重试。对于 `AuthError`、`PermissionError`、`BusinessError`，通常不应重试。
3. **RateLimitError.RetryAfterMs**: 重试前应检查 `RetryAfterMs` 是否为正数，如果为 0 或负数，使用默认等待时间（如 1000ms）。

### 8.5 APIError 的特殊性

1. **RawBody 用途**: `RawBody` 保存了原始响应体，可用于调试和详细错误分析。注意 `RawBody` 不会出现在 `Error()` 方法的输出中。
2. **不实现 Unwrap**: `APIError` 没有实现 `Unwrap()` 方法，因为它不是通过包装其他错误创建的，而是直接从 API 响应解析而来。

### 8.6 线程安全

1. **错误对象不可变**: 所有错误类型在创建后不应被修改，这保证了它们在多 goroutine 之间安全传递。
2. **RawBody 字节切片**: `APIError.RawBody` 是一个字节切片，创建后不应修改其内容，否则可能影响其他持有该错误引用的代码。
