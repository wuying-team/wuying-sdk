# error_wrap.go - 错误包装

## 文件概述

本文件提供了两个错误包装辅助函数，用于统一处理 API 调用过程中产生的错误。其核心目的是：
1. 保持 `*model.APIError` 的完整上下文信息，防止被 `%w` 包装掩盖
2. 将其他类型的错误转换为结构化的 `*model.SDKError`

**文件路径**: `wuying-sdk-go/internal/integrate/cloudapi/error_wrap.go`

**所属包**: `cloudapi`

**依赖包**:
- `github.com/aliyun/wuying-sdk-go/internal/errors` — 错误码定义
- `github.com/aliyun/wuying-sdk-go/model` — 错误模型

---

## 函数签名

### wrapAPIError

```go
func wrapAPIError(action string, err error) error
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `action` | `string` | API 操作名称（用于上下文信息） |
| `err` | `error` | 原始错误 |

**返回值**: `error` — 包装后的错误

**功能**: 从错误链中提取 `*model.APIError` 并直接返回；如果不是 API 错误，则将其包装为网络错误的 `*model.SDKError`。

**处理逻辑**:
```
输入: action, err
  │
  ├── 如果 err 是 *model.APIError
  │     └── 直接返回该 APIError (不包装)
  │
  └── 否则
        └── 返回 *model.SDKError
              ├── Code:      3000 (ErrCodeNetworkError)
              ├── CodeStr:   "network error"
              └── Message:   "appstream: {action}: {err.Error()}"
```

---

### wrapDecodeError

```go
func wrapDecodeError(action string, err error) error
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `action` | `string` | API 操作名称 |
| `err` | `error` | JSON 解码错误 |

**返回值**: `error` — 结构化的 SDK 解码错误

**功能**: 将 JSON 反序列化失败转换为带有 API 上下文的 `*model.SDKError`。

**返回的错误**:
```go
&model.SDKError{
    Code:      1000,                          // ErrCodeInternal
    CodeStr:   "internal error",
    Message:   "appstream: {action}: decode response: {err.Error()}",
}
```

---

## 错误码参考

本文件使用的错误码：

| 错误码 | 常量名 | 类别 | 说明 |
|--------|--------|------|------|
| 3000 | `ErrCodeNetworkError` | 网络/传输错误 | 网络错误 |
| 1000 | `ErrCodeInternal` | SDK 核心错误 | 内部错误 |

---

## 伪代码示例

### wrapAPIError 使用场景

```go
// 场景 1: API 返回错误 (HTTP 4xx/5xx)
// client.doRPC 返回 *model.APIError
body, err := client.doRPC(ctx, "GetAuthCode", "2021-02-18", params)
if err != nil {
    // err 是 *model.APIError, wrapAPIError 直接返回它
    return nil, wrapAPIError("GetAuthCode", err)
    // 结果: 原始 *model.APIError 保持不变
}

// 场景 2: 网络请求失败
// httpClient.Do 返回标准 error
resp, err := httpClient.Do(req)
if err != nil {
    // err 是标准 error, wrapAPIError 将其包装为 SDKError
    return nil, wrapAPIError("SomeAction", err)
    // 结果: &model.SDKError{
    //     Code:    3000,
    //     CodeStr: "network error",
    //     Message: "appstream: SomeAction: dial tcp ...",
    // }
}
```

### wrapDecodeError 使用场景

```go
// JSON 反序列化失败
var resp GetAuthCodeResp
if err := json.Unmarshal(body, &resp); err != nil {
    return nil, wrapDecodeError("GetAuthCode", err)
    // 结果: &model.SDKError{
    //     Code:    1000,
    //     CodeStr: "internal error",
    //     Message: "appstream: GetAuthCode: decode response: invalid character...",
    // }
}
```

### 完整的错误处理模式

```go
func (c *Client) GetAuthCode(ctx context.Context, req *GetAuthCodeReq) (*GetAuthCodeResp, error) {
    params := make(map[string]string)
    params["EndUserId"] = req.EndUserId

    // 1. 发起 API 调用
    body, err := c.doRPC(ctx, "GetAuthCode", "2021-02-18", params)
    if err != nil {
        // 网络错误或 API 错误
        return nil, wrapAPIError("GetAuthCode", err)
    }

    // 2. 解析响应
    var resp GetAuthCodeResp
    if err := json.Unmarshal(body, &resp); err != nil {
        // JSON 解码错误
        return nil, wrapDecodeError("GetAuthCode", err)
    }

    // 3. 返回成功结果
    return &resp, nil
}
```

### 调用方错误处理

```go
resp, err := client.GetAuthCode(ctx, req)
if err != nil {
    // 判断错误类型
    var apiErr *model.APIError
    if errors.As(err, &apiErr) {
        // API 返回的业务错误
        fmt.Printf("API Error: Code=%s, Message=%s, RequestId=%s\n",
            apiErr.Code, apiErr.Message, apiErr.RequestID)
        // 可以根据 apiErr.Code 进行不同处理
        switch apiErr.Code {
        case "InvalidParameter":
            // 参数错误
        case "UserNotFound":
            // 用户不存在
        }
    } else {
        var sdkErr *model.SDKError
        if errors.As(err, &sdkErr) {
            // SDK 内部错误（网络错误、解码错误等）
            fmt.Printf("SDK Error: Code=%d, Message=%s\n",
                sdkErr.Code, sdkErr.Message)
        } else {
            // 其他未知错误
            fmt.Printf("Unknown error: %v\n", err)
        }
    }
}
```

---

## 设计意图

### 为什么不对 APIError 进行 %w 包装？

```go
// 错误做法:
return nil, fmt.Errorf("failed to get auth code: %w", err)
// 问题: 如果 err 是 *model.APIError, 调用方使用 errors.As 时
//       仍然可以提取，但 Error() 输出会丢失部分上下文信息

// 正确做法 (本文件实现):
return nil, wrapAPIError("GetAuthCode", err)
// 优势: 直接返回原始 *model.APIError, 保留所有字段信息
//       (StatusCode, Action, Version, Endpoint, Code, Message, RequestID, RawBody)
```

### 错误分类策略

```
API 调用错误分类:

1. API 错误 (来自服务端)
   ├── HTTP 4xx: 客户端错误 (参数错误、认证失败等)
   └── HTTP 5xx: 服务端错误
   处理: 保持 *model.APIError 原始结构

2. SDK 内部错误
   ├── 网络错误: 连接失败、DNS 解析失败等 → 错误码 3000
   ├── 解码错误: JSON 解析失败 → 错误码 1000
   └── 请求构建错误: URL 构建失败等 → 错误码 1000
   处理: 包装为 *model.SDKError

3. 参数校验错误 (由业务代码直接返回)
   ├── AuthCode is required
   ├── ClientId is required
   └── ...
   处理: 使用 fmt.Errorf 直接返回
```

---

## 注意事项

1. **APIError 不被包装**: `wrapAPIError` 使用 `errors.As` 检查错误链中是否存在 `*model.APIError`，如果存在则直接返回，确保调用方可以完整访问 `APIError` 的所有字段（包括 `RawBody`）。

2. **错误信息前缀**: 所有包装后的错误消息都以 `"appstream: "` 为前缀，便于在日志中快速识别错误来源。

3. **网络错误归类**: 所有非 `*model.APIError` 的错误都被归类为网络错误（错误码 3000），这是一个简化处理。在实际使用中，可能还需要区分超时错误、连接错误等。

4. **内部错误归类**: JSON 解码失败被归类为内部错误（错误码 1000），因为正常情况下 API 返回的应该是有效的 JSON。

5. **无 panic**: 这两个函数不会触发 panic，所有错误都以 error 接口形式返回。
