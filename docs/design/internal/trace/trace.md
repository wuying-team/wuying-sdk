# Trace 模块文档

## 文件概述

**对应源文件**: `/Users/zhaowenqiang/AI/wuying-sdk/wuying-sdk-go/internal/trace/trace.go`

`trace` 包提供了一个轻量级的链路追踪（Trace）工具，用于在 Go 的 `context.Context` 中传递追踪 ID。该模块主要功能包括：

- 生成短随机追踪 ID（8位十六进制字符）
- 在 context 中存储和提取追踪 ID
- 基于方法名和追踪 ID 构建操作 ID（Operation ID），用于 OpenIM 等需要操作标识的 API 调用

该模块设计简洁，不依赖外部追踪系统（如 OpenTelemetry），适用于 SDK 内部的请求关联和调试。

---

## 类型定义

### contextKey

```go
type contextKey struct{}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| (无) | struct{} | 空结构体，用作 context.Context 的 key，确保类型安全 |

**说明**: 使用自定义的空结构体类型作为 context key，避免与第三方库的 key 发生冲突。这是 Go 中的惯用法，因为 `contextKey{}` 类型是包内私有的，外部包无法构造相同类型的 key。

---

## 函数说明

### ID()

```go
func ID() string
```

| 参数 | 类型 | 说明 |
|------|------|------|
| 无 | - | - |

**返回值**:

| 类型 | 说明 |
|------|------|
| `string` | 8位十六进制随机字符串（如 "a1b2c3d4"） |

**功能描述**: 使用 `crypto/rand` 生成 4 字节的随机数，并将其格式化为 8 位十六进制字符串作为追踪 ID。

---

### FromContext()

```go
func FromContext(ctx context.Context) string
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 携带追踪信息的上下文 |

**返回值**:

| 类型 | 说明 |
|------|------|
| `string` | 提取到的追踪 ID；如果 context 中未设置追踪 ID，返回空字符串 "" |

**功能描述**: 从 `context.Context` 中提取追踪 ID。如果 context 中不存在追踪 ID，则返回空字符串。

---

### WithID()

```go
func WithID(ctx context.Context, id string) context.Context
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 原始上下文 |
| id | string | 要设置的追踪 ID |

**返回值**:

| 类型 | 说明 |
|------|------|
| `context.Context` | 携带追踪 ID 的新上下文 |

**功能描述**: 将追踪 ID 存入 `context.Context`，返回新的 context。原始 context 不会被修改。

---

### OperationID()

```go
func OperationID(ctx context.Context, method string) string
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文，可能携带追踪 ID |
| method | string | 方法名（如 "send_message"） |

**返回值**:

| 类型 | 说明 |
|------|------|
| `string` | 格式为 `{method}_{traceID}` 的操作 ID |

**功能描述**: 构建动态操作 ID。如果 context 中存在追踪 ID，则使用该 ID；否则自动生成一个新的随机 ID。格式为 `{method}_{traceID}`，例如 `"send_message_a1b2c3d4"`。

---

## 关键流程说明

### 追踪 ID 的生命周期

```
[调用方]                           [SDK 内部]
    |                                  |
    |-- 生成 trace ID                  |
    |-- WithID(ctx, id) ---> 新 ctx    |
    |                                  |
    |-- 调用 SDK 方法(新 ctx)          |
    |                              提取 trace ID
    |                              OperationID(ctx, method)
    |                              生成 "method_tid"
    |                              传递给 OpenIM API
```

### OperationID 构建流程

1. 尝试从 context 中提取追踪 ID（`FromContext`）
2. 如果追踪 ID 为空，则生成新的随机 ID（`ID()`）
3. 拼接 `method + "_" + traceID` 返回

---

## 伪代码示例

### 基本使用

```
// 1. 生成追踪 ID
trace_id = trace.ID()
// 示例输出: "a1b2c3d4"

// 2. 将追踪 ID 存入 context
ctx = context.Background()
ctx_with_trace = trace.WithID(ctx, trace_id)

// 3. 从 context 中提取追踪 ID
extracted = trace.FromContext(ctx_with_trace)
// 输出: "a1b2c3d4"

// 4. 构建操作 ID（context 中有 trace）
op_id = trace.OperationID(ctx_with_trace, "send_message")
// 输出: "send_message_a1b2c3d4"

// 5. 构建操作 ID（context 中无 trace，自动生成）
op_id_auto = trace.OperationID(context.Background(), "login")
// 输出: "login_<随机8位十六进制>"
```

### SDK 内部典型用法

```
func (c *Client) SendMessage(ctx context.Context, text string) error {
    // 构建操作 ID 用于 OpenIM API 调用
    op_id = trace.OperationID(ctx, "send_message")
    
    // 调用底层 API
    result = open_im_sdk.SendMessage(callback, op_id, ...)
    
    return result
}
```

---

## 注意事项

1. **随机性**: 使用 `crypto/rand` 而非 `math/rand`，确保追踪 ID 的加密安全性
2. **长度固定**: 始终生成 8 位十六进制字符（32 位随机性）
3. **非唯一保证**: 由于只有 32 位随机性，存在极低的碰撞概率（约 1/4,294,967,296），对于 SDK 内部追踪已足够
4. **Context 不可变性**: `WithID` 返回新的 context，不会修改原始 context
5. **空值安全**: `FromContext` 在追踪 ID 不存在时返回空字符串，不会 panic
6. **无外部依赖**: 不依赖任何分布式追踪系统，纯本地实现
