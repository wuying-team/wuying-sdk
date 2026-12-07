# ErrorHandler 逻辑文档

## 文件概述

`error_handler.go` 实现了 SDK 的错误分类机制。它将来自底层的原始错误（网络错误、HTTP 响应错误、超时错误等）转换为 SDK 定义的标准错误类型，使得调用方可以通过类型断言精确地识别和处理不同类型的错误。

该组件是 SDK 错误体系的核心枢纽，连接了底层传输层错误和上层业务错误处理。

文件路径：`wuying-sdk-go/internal/service/error_handler.go`

---

## 类型定义

### ErrorHandler

错误分类器。无状态结构体，所有分类逻辑通过方法参数完成。

| 字段 | 类型 | 说明 |
|------|------|------|
| （无） | — | 该结构体不包含任何字段 |

---

## 方法签名与说明

### NewErrorHandler

```go
func NewErrorHandler() *ErrorHandler
```

**返回值：** `*ErrorHandler` — 新创建的错误分类器实例

**功能描述：** 创建一个 ErrorHandler。由于该结构体无状态，每次调用返回的都是相同行为的新实例。

---

### Classify

```go
func (h *ErrorHandler) Classify(err error, operation string) error
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `err` | `error` | 原始错误 |
| `operation` | `string` | 操作名称（如 "GetAgentList"），用于构建错误消息 |

**返回值：** `error` — 分类后的 SDK 标准错误类型。如果输入为 `nil`，返回 `nil`。

**功能描述：** 核心分类方法。按以下优先级依次检查原始错误，将其转换为对应的 SDK 错误类型。

---

### classifyAPIError

```go
func (h *ErrorHandler) classifyAPIError(apiErr *model.APIError, operation string) error
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `apiErr` | `*model.APIError` | API 错误响应 |
| `operation` | `string` | 操作名称 |

**返回值：** `error` — 分类后的具体 API 错误类型

**功能描述：** 专门处理 `model.APIError` 类型错误，根据 HTTP 状态码进一步细分错误类型。

---

## 业务流程图

### Classify 分类流程

```
输入: err (error), operation (string)
  │
  ├── err == nil ──► 返回 nil
  │
  ▼
errors.As(err, *model.APIError)?
  │
  ├── 是 ──► classifyAPIError(apiErr, operation)
  │           │
  │           ▼
  │        根据 StatusCode 分类:
  │           │
  │           ├── 401 或 403 ──► AuthError (错误码: 2000)
  │           ├── 429 ─────────► RateLimitError (错误码: 3002)
  │           ├── >= 500 ──────► ServerError (错误码: 3003)
  │           └── 其他 ────────► BusinessError (错误码: 5999)
  │
  ▼
errors.As(err, *net.OpError)?
  │
  ├── 是 ──► NetworkError (错误码: 3000)
  │           └── Cause = netErr
  │
  ▼
os.IsTimeout(err) 或 包含 "timeout" 字符串?
  │
  ├── 是 ──► TimeoutError (错误码: 3001)
  │           └── Cause = err
  │
  ▼
errors.Is(err, os.ErrDeadlineExceeded)?
  │
  ├── 是 ──► TimeoutError (错误码: 3001)
  │           └── Cause = err
  │
  ▼
默认: SDKError (错误码: 9000)
```

---

## 错误分类机制

### 分类层级

```
原始错误
  │
  ├── model.APIError ──────────────────────────────┐
  │    │                                            │
  │    ├── StatusCode 401/403 ──► AuthError         │
  │    ├── StatusCode 429 ──────► RateLimitError    │
  │    ├── StatusCode >= 500 ───► ServerError       │
  │    └── 其他 ────────────────► BusinessError     │
  │                                                  │
  ├── net.OpError ───────────────► NetworkError     │
  │                                                  │
  ├── os.IsTimeout() ────────────► TimeoutError     │
  │    或包含 "timeout"                               │
  │                                                  │
  ├── os.ErrDeadlineExceeded ────► TimeoutError     │
  │                                                  │
  └── 其他 ──────────────────────► SDKError          │
```

### 错误类型详细对照表

#### 传输层错误分类

| 原始错误 | 目标错误类型 | 错误码 | 错误码字符串 | Message 格式 |
|----------|-------------|--------|-------------|-------------|
| `net.OpError` | `NetworkError` | 3000 | "network error" | `{operation}: {netErr.Error()}` |
| 超时错误（`os.IsTimeout` 或包含 "timeout"） | `TimeoutError` | 3001 | "request timeout" | `{operation}: request timed out` |
| 上下文超时（`os.ErrDeadlineExceeded`） | `TimeoutError` | 3001 | "request timeout" | `{operation}: deadline exceeded` |

#### API 错误分类

| HTTP 状态码 | 目标错误类型 | 错误码 | 错误码字符串 | Message 格式 |
|-------------|-------------|--------|-------------|-------------|
| 401 | `AuthError` | 2000 | "authentication failed" | `{operation}: {apiErr.Message}` |
| 403 | `AuthError` | 2000 | "authentication failed" | `{operation}: {apiErr.Message}` |
| 429 | `RateLimitError` | 3002 | "rate limited" | `{operation}: {apiErr.Message}` |
| 500~599 | `ServerError` | 3003 | "server error" | `{operation}: {apiErr.Message}` |
| 其他 | `BusinessError` | 5999 | "business error" | `{operation}: {apiErr.Message}` |

### 错误类型结构

#### SDKError（基础错误类型）

| 字段 | 类型 | 说明 |
|------|------|------|
| `Code` | `int` | 数字错误码 |
| `CodeStr` | `string` | 字符串错误码（已废弃，保留兼容） |
| `Message` | `string` | 错误描述信息 |
| `RequestID` | `string` | 请求 ID（部分错误类型包含） |

#### NetworkError

| 字段 | 类型 | 说明 |
|------|------|------|
| `SDKError` | 内嵌 | 基础错误信息 |
| `Cause` | `error` | 原始网络错误 |

#### TimeoutError

| 字段 | 类型 | 说明 |
|------|------|------|
| `SDKError` | 内嵌 | 基础错误信息 |
| `Cause` | `error` | 原始超时错误 |

#### AuthError

| 字段 | 类型 | 说明 |
|------|------|------|
| `SDKError` | 内嵌 | 基础错误信息（包含 RequestID） |

#### RateLimitError

| 字段 | 类型 | 说明 |
|------|------|------|
| `SDKError` | 内嵌 | 基础错误信息（包含 RequestID） |
| `RetryAfterMs` | `int64` | 建议重试等待时间（毫秒） |

#### ServerError

| 字段 | 类型 | 说明 |
|------|------|------|
| `SDKError` | 内嵌 | 基础错误信息（包含 RequestID） |
| `StatusCode` | `int` | HTTP 状态码 |

#### BusinessError

| 字段 | 类型 | 说明 |
|------|------|------|
| `SDKError` | 内嵌 | 基础错误信息（包含 RequestID） |
| `ErrorCode` | `string` | 业务错误码 |

---

## 伪代码示例

### 基本使用

```go
// 创建错误分类器
errorHandler := NewErrorHandler()

// 模拟一个网络错误
netErr := &net.OpError{
    Op:  "dial",
    Net: "tcp",
    Err: errors.New("connection refused"),
}
classified := errorHandler.Classify(netErr, "GetAgentList")

// 类型断言
var nErr *model.NetworkError
if errors.As(classified, &nErr) {
    fmt.Println("网络错误:", nErr.Message)
    fmt.Println("原始错误:", nErr.Cause)
}
// 输出: 网络错误: GetAgentList: connection refused
```

### 处理 API 错误

```go
errorHandler := NewErrorHandler()

// 模拟 401 认证错误
apiErr := &model.APIError{
    StatusCode: 401,
    Code:       "InvalidToken",
    Message:    "Token has expired",
    RequestID:  "req-abc123",
}
classified := errorHandler.Classify(apiErr, "CreateSession")

var authErr *model.AuthError
if errors.As(classified, &authErr) {
    fmt.Println("认证失败:", authErr.Message)
    fmt.Println("请求 ID:", authErr.RequestID)
}
// 输出: 认证失败: CreateSession: Token has expired
//       请求 ID: req-abc123
```

### 在 AgentService 中的使用

```go
// 这是 AgentService 中每个方法的标准模式：
func (s *AgentService) GetAgentList(ctx context.Context, pageNum, pageSize int) ([]*model.Agent, int, error) {
    var agents []*model.Agent
    var total int

    err := s.retryer.Do(ctx, func() error {
        var e error
        agents, total, e = s.container.AgentRouter().GetAgentList(ctx, pageNum, pageSize)
        if e != nil {
            // 关键步骤：将原始错误分类为 SDK 标准错误
            return s.errorHandler.Classify(e, "GetAgentList")
        }
        return nil
    })

    if err != nil {
        s.logger.Debug("operation failed", "op", "GetAgentList", "error", err)
        return nil, 0, err
    }
    return agents, total, nil
}
```

### 调用方的错误处理

```go
agents, total, err := agentService.GetAgentList(ctx, 1, 20)
if err != nil {
    switch {
    case isAuthError(err):
        log.Println("认证失败，请检查凭证:", err)
        // 可能需要重新登录
    case isRateLimitError(err):
        log.Println("请求过于频繁，请稍后重试:", err)
        // RateLimitError 包含 RetryAfterMs 字段
    case isServerError(err):
        log.Println("服务端错误，可稍后重试:", err)
    case isTimeoutError(err):
        log.Println("请求超时:", err)
    default:
        log.Println("未知错误:", err)
    }
    return
}
```

### 完整的错误处理示例

```go
package main

import (
    "errors"
    "fmt"
    "log"

    "github.com/aliyun/wuying-sdk-go/model"
)

func handleSDKError(err error) {
    var netErr *model.NetworkError
    var timeoutErr *model.TimeoutError
    var authErr *model.AuthError
    var rateLimitErr *model.RateLimitError
    var serverErr *model.ServerError
    var businessErr *model.BusinessError
    var sdkErr *model.SDKError

    switch {
    case errors.As(err, &netErr):
        fmt.Printf("[网络错误] %s, 原因: %v\n", sdkErr.Message, netErr.Cause)
    case errors.As(err, &timeoutErr):
        fmt.Printf("[超时错误] %s\n", timeoutErr.Message)
    case errors.As(err, &authErr):
        fmt.Printf("[认证错误] %s (RequestID: %s)\n", authErr.Message, authErr.RequestID)
    case errors.As(err, &rateLimitErr):
        fmt.Printf("[频率限制] %s (建议等待 %dms)\n", rateLimitErr.Message, rateLimitErr.RetryAfterMs)
    case errors.As(err, &serverErr):
        fmt.Printf("[服务端错误] HTTP %d: %s\n", serverErr.StatusCode, serverErr.Message)
    case errors.As(err, &businessErr):
        fmt.Printf("[业务错误] 错误码: %s: %s\n", businessErr.ErrorCode, businessErr.Message)
    case errors.As(err, &sdkErr):
        fmt.Printf("[未知错误] [%d] %s: %s\n", sdkErr.Code, sdkErr.CodeStr, sdkErr.Message)
    default:
        fmt.Printf("[非SDK错误] %v\n", err)
    }
}
```

---

## 注意事项

1. **分类优先级**：`Classify` 方法按固定优先级检查错误类型。`model.APIError` 的检查优先级最高，其次是 `net.OpError`，然后是超时检查。如果一个错误同时匹配多种类型，只有优先级最高的匹配生效。

2. **operation 参数**：`operation` 参数会被拼接到错误消息的前面，格式为 `{operation}: {原始错误消息}`。这有助于在日志中快速定位是哪个操作失败。

3. **错误链**：`NetworkError` 和 `TimeoutError` 实现了 `Unwrap()` 方法，保留了原始错误的引用。调用方可以通过 `errors.Unwrap()` 或 `errors.As()` 获取原始错误。

4. **超时检测**：超时错误通过两种方式检测：
   - `os.IsTimeout(err)` — Go 标准库的超时检测
   - `strings.Contains(err.Error(), "timeout")` — 字符串匹配兜底
   第二种方式可能误判包含 "timeout" 字符串的非超时错误，但在实践中是一种有效的兜底策略。

5. **APIError 的 RequestID 传递**：从 `APIError` 分类而来的错误（`AuthError`、`RateLimitError`、`ServerError`、`BusinessError`）都会保留原始 `RequestID`，便于问题排查。

6. **NetworkError 的 Cause**：`NetworkError.Cause` 存储的是原始的 `*net.OpError`，调用方可以从中获取更详细的网络错误信息（如目标地址、操作类型等）。

7. **默认兜底**：所有未匹配的错误都会被归类为 `SDKError`（错误码 9000，"unknown error"），确保不会丢失错误信息。

8. **与重试机制的协作**：`ErrorHandler.Classify()` 的输出是 `Retryer` 判断是否可重试的输入。`isRetryable()` 函数根据分类后的错误类型决定是否重试，两者紧密协作。

9. **无状态设计**：`ErrorHandler` 是无状态的，可以安全地在多个 goroutine 之间共享同一个实例。

10. **错误码分类体系**：
    - 1000-1999: SDK 核心错误
    - 2000-2999: 认证错误
    - 3000-3999: 网络/传输错误
    - 4000-4999: IM 错误
    - 5000-5999: Agent/业务错误
    - 6000-6999: 配置错误
    - 9000-9999: 未知错误
