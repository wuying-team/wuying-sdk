# Retryer 逻辑文档

## 文件概述

`retry.go` 实现了基于**指数退避（Exponential Backoff）+ 随机抖动（Jitter）**的重试机制。它是 Wuying SDK 中所有网络请求的通用重试组件，用于处理临时性故障（如网络抖动、服务端瞬时过载、超时等），提高系统的容错能力和可用性。

该组件的核心特点是：
- 支持通过 `context.Context` 实现取消控制
- 智能判断哪些错误应该重试，哪些应该立即失败
- 延迟计算包含随机抖动，避免"惊群效应"

文件路径：`wuying-sdk-go/internal/service/retry.go`

---

## 类型定义

### Retryer

重试器，封装了重试策略的所有配置和执行逻辑。

| 字段 | 类型 | 说明 |
|------|------|------|
| `MaxAttempts` | `int` | 最大尝试次数（包含首次尝试，必须 >= 1） |
| `BaseDelay` | `time.Duration` | 基础延迟时间，指数退避的基数 |
| `MaxDelay` | `time.Duration` | 最大延迟时间，延迟的上限 |
| `retryableCheck` | `func(error) bool` | 可重试判断函数，默认为 `isRetryable` |

---

## 方法签名与说明

### NewRetryer

```go
func NewRetryer(maxAttempts int, baseDelay, maxDelay time.Duration) *Retryer
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `maxAttempts` | `int` | 最大尝试次数。如果 <= 0，则自动设为 1（至少尝试一次） |
| `baseDelay` | `time.Duration` | 基础延迟（如 100ms） |
| `maxDelay` | `time.Duration` | 最大延迟上限（如 30s） |

**返回值：** `*Retryer` — 配置好的重试器实例

**功能描述：** 创建一个新的 Retryer，使用默认的 `isRetryable` 函数判断错误是否可重试。

---

### Do

```go
func (r *Retryer) Do(ctx context.Context, fn func() error) error
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文，用于取消和超时控制 |
| `fn` | `func() error` | 需要执行的操作函数 |

**返回值：** `error` — 最后一次尝试的错误，或上下文取消错误

**功能描述：** 执行带有重试逻辑的操作。按以下步骤执行：
1. 调用 `fn()`
2. 如果成功（返回 `nil`），立即返回
3. 如果失败，检查是否可重试
   - 不可重试 → 立即返回错误
   - 可重试 → 等待延迟后继续下一次尝试
4. 如果所有尝试均失败，返回最后一次错误

---

### calcDelay

```go
func (r *Retryer) calcDelay(attempt int) time.Duration
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `attempt` | `int` | 当前尝试次数（从 0 开始） |

**返回值：** `time.Duration` — 计算后的等待延迟

**功能描述：** 计算指数退避 + 随机抖动的延迟时间。计算公式：

```
delay = min(baseDelay * 2^attempt, maxDelay)
jitter = delay * 0.25 * (2 * rand.Float64() - 1)  // +/- 25% 随机抖动
result = delay + jitter
```

---

### isRetryable

```go
func isRetryable(err error) bool
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `err` | `error` | 待判断的错误 |

**返回值：** `bool` — 该错误是否应该重试

**功能描述：** 判断错误是否属于可重试类型。这是一个**包级私有函数**，通过 `errors.As()` 进行类型断言检查。

---

## 业务流程图

### Do 重试执行流程

```
调用 Do(ctx, fn)
  │
  ▼
for attempt = 0 to MaxAttempts-1:
  │
  ▼
  lastErr = fn()
  │
  ├── lastErr == nil ──► 成功！返回 nil
  │
  ▼
  retryableCheck(lastErr)?
  │
  ├── 不可重试 ──► 立即返回 lastErr
  │
  ▼
  attempt < MaxAttempts-1?
  │
  ├── false (最后一次尝试) ──► 循环结束
  │
  ▼
  计算延迟: delay = calcDelay(attempt)
  │
  ▼
  select:
    ├── ctx.Done() ──► 返回 ctx.Err() (取消/超时)
    │
    └── time.After(delay) ──► 等待延迟结束
         │
         ▼
       进入下一次循环
  │
  ▼
返回 lastErr (所有尝试均失败)
```

### 延迟计算流程 (calcDelay)

```
输入: attempt (int)
  │
  ▼
delay = BaseDelay * 2^attempt
  │
  ▼
delay > MaxDelay?
  │
  ├── 是 ──► delay = MaxDelay
  │
  ▼
jitter = delay * 0.25 * (2 * rand - 1)
  │         ↑
  │         └── 范围: [-0.25*delay, +0.25*delay]
  │
  ▼
返回: delay + jitter

示例 (BaseDelay=100ms, MaxDelay=30s):
  attempt=0: delay = 100ms ± 25ms   → 75ms ~ 125ms
  attempt=1: delay = 200ms ± 50ms   → 150ms ~ 250ms
  attempt=2: delay = 400ms ± 100ms  → 300ms ~ 500ms
  attempt=3: delay = 800ms ± 200ms  → 600ms ~ 1000ms
  attempt=4: delay = 1600ms ± 400ms → 1200ms ~ 2000ms
  ...
  达到 MaxDelay 后不再增长
```

### 可重试错误判断流程 (isRetryable)

```
输入: err (error)
  │
  ├── err == nil ──► 返回 false (nil 错误不重试)
  │
  ▼
errors.As(err, *NetworkError)?
  │
  ├── 是 ──► 返回 true (网络错误可重试)
  │
  ▼
errors.As(err, *TimeoutError)?
  │
  ├── 是 ──► 返回 true (超时可重试)
  │
  ▼
errors.As(err, *ServerError)?
  │
  ├── 是 ──► 返回 true (服务端错误可重试)
  │
  ▼
errors.As(err, *RateLimitError)?
  │
  ├── 是 ──► 返回 true (限流可重试)
  │
  ▼
返回 false (其他错误不可重试)
```

---

## 重试机制说明

### 重试参数配置

| 参数 | 说明 | 建议值 |
|------|------|--------|
| `MaxAttempts` | 总尝试次数（含首次） | 3~5 次 |
| `BaseDelay` | 首次重试的延迟基数 | 100ms ~ 1s |
| `MaxDelay` | 延迟上限 | 30s ~ 60s |

### 延迟计算公式

```
第 N 次重试的延迟 = min(BaseDelay × 2^N + jitter, MaxDelay)

其中 jitter ∈ [-25%, +25%] × delay
```

### 为什么加入随机抖动？

当大量客户端同时遭遇错误（如服务端短暂不可用）时，如果没有抖动，所有客户端会在同一时刻重试，导致服务端被二次压垮。随机抖动将重试时间分散，避免"惊群效应"。

### 可重试错误类型

| 错误类型 | 错误码 | 说明 | 是否可重试 |
|----------|--------|------|------------|
| `NetworkError` | 3000 | 网络连接错误 | ✅ 是 |
| `TimeoutError` | 3001 | 请求超时 | ✅ 是 |
| `ServerError` | 3003 | 服务端 5xx 错误 | ✅ 是 |
| `RateLimitError` | 3002 | 请求频率限制 | ✅ 是 |
| `AuthError` | 2000 | 认证失败 | ❌ 否 |
| `BusinessError` | 5999 | 业务逻辑错误 | ❌ 否 |
| `SDKError` (unknown) | 9000 | 未知错误 | ❌ 否 |
| `PermissionError` | 2003 | 权限不足 | ❌ 否 |

### 上下文取消

重试过程中，如果 `ctx` 被取消（调用 `cancel()` 或超时），`select` 语句会捕获 `ctx.Done()` 信号并立即返回 `ctx.Err()`，不会继续等待延迟。

---

## 伪代码示例

### 基本使用

```go
// 创建重试器：最多 3 次尝试，基础延迟 100ms，最大延迟 30s
retryer := NewRetryer(3, 100*time.Millisecond, 30*time.Second)

// 执行带有重试的操作
err := retryer.Do(ctx, func() error {
    // 这里执行实际的网络请求
    resp, err := http.Get("https://api.example.com/data")
    if err != nil {
        return &model.NetworkError{
            SDKError: model.SDKError{
                Code:    3000,
                CodeStr: "network error",
                Message: "connection failed",
            },
            Cause: err,
        }
    }
    if resp.StatusCode >= 500 {
        return &model.ServerError{
            SDKError: model.SDKError{
                Code:    3003,
                CodeStr: "server error",
                Message: "internal server error",
            },
            StatusCode: resp.StatusCode,
        }
    }
    return nil
})

if err != nil {
    // 所有重试均失败
    log.Println("操作失败:", err)
}
```

### 使用自定义重试判断

```go
retryer := NewRetryer(5, 200*time.Millisecond, 10*time.Second)

// 可以替换重试判断函数（虽然默认已覆盖主要场景）
retryer.retryableCheck = func(err error) bool {
    // 自定义逻辑：例如只对特定错误码重试
    var sdkErr *model.SDKError
    if errors.As(err, &sdkErr) {
        return sdkErr.Code >= 3000 && sdkErr.Code < 4000
    }
    return false
}
```

### 上下文取消示例

```go
ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
defer cancel()

retryer := NewRetryer(10, 1*time.Second, 30*time.Second)

err := retryer.Do(ctx, func() error {
    // 模拟偶尔失败的请求
    return doSomething()
})

if err == context.DeadlineExceeded {
    log.Println("重试过程中上下文超时")
} else if err == context.Canceled {
    log.Println("重试过程被取消")
}
```

### 延迟计算示例

```go
retryer := NewRetryer(5, 100*time.Millisecond, 1*time.Second)

// 模拟各次重试的延迟（不含 jitter 的理论值）
// attempt 0: 不适用（首次执行，无延迟）
// attempt 1: 100ms * 2^0 = 100ms  (实际: 75ms ~ 125ms)
// attempt 2: 100ms * 2^1 = 200ms  (实际: 150ms ~ 250ms)
// attempt 3: 100ms * 2^2 = 400ms  (实际: 300ms ~ 500ms)
// attempt 4: 100ms * 2^3 = 800ms  (实际: 600ms ~ 1000ms)
// 未超过 MaxDelay(1s)，所以不会触发上限
```

---

## 注意事项

1. **MaxAttempts 含义**：`MaxAttempts` 表示**总尝试次数**（包含首次执行），而非重试次数。`MaxAttempts=3` 意味着最多执行 3 次，重试 2 次。

2. **MaxAttempts 最小值**：传入 `<= 0` 的值会被自动修正为 `1`，保证至少执行一次。

3. **最后一次尝试不延迟**：当 `attempt == MaxAttempts-1` 时（即最后一次尝试），即使失败也不会等待延迟，直接退出循环并返回错误。

4. **延迟在尝试之间**：延迟发生在第 N 次尝试失败后、第 N+1 次尝试之前。首次尝试（attempt=0）不等待。

5. **并发安全**：`calcDelay` 使用 `math/rand` 的包级函数，在 Go 1.20+ 中是并发安全的。但如果多个 `Retryer` 实例同时高频率调用，可能产生随机数竞争，建议在高并发场景中使用 `rand.New(rand.NewSource(...))` 创建独立实例。

6. **可重试判断的可扩展性**：`retryableCheck` 字段是公开的，可以在创建后替换为自定义的判断函数。

7. **错误透传**：`Do` 返回的是最后一次尝试的原始错误（经过 `ErrorHandler.Classify()` 处理后的 SDK 错误），调用方可以通过 `errors.As()` 进行类型断言获取具体错误类型。

8. **不适用于幂等性要求**：重试机制假设被重试的操作是幂等的或可以安全重试的。对于非幂等操作（如创建资源），调用方需要自行处理可能的重复创建问题。
