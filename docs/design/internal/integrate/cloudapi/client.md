# client.go - POP RPC 客户端

## 文件概述

本文件实现了基于阿里云 POP V1 签名协议的 RPC 客户端 `Client`。该客户端使用 AK/SK（AccessKey ID 和 AccessKey Secret）进行身份认证，通过 POST 请求发送 form-encoded 数据到阿里云 API 端点。

**文件路径**: `wuying-sdk-go/internal/integrate/cloudapi/client.go`

**所属包**: `cloudapi`

**依赖包**:
- `github.com/aliyun/wuying-sdk-go/internal/trace` — 请求链路追踪
- `github.com/aliyun/wuying-sdk-go/model` — 错误模型

---

## 类型定义

### Client 结构体

封装了与阿里云 CloudAPI 交互所需的所有状态和配置。

| 字段名 | 类型 | 可见性 | 说明 |
|--------|------|--------|------|
| `endpoint` | `string` | 私有 | API 端点 URL（如 `https://appstream-center.aliyuncs.com`） |
| `accessKeyID` | `string` | 私有 | 阿里云 AccessKey ID |
| `accessKeySecret` | `string` | 私有 | 阿里云 AccessKey Secret |
| `httpClient` | `*http.Client` | 私有 | HTTP 客户端，包含超时配置 |
| `logger` | `*slog.Logger` | 私有 | 结构化日志记录器，用于 API 调用追踪 |

---

## 函数/方法签名

### NewClient

```go
func NewClient(endpoint, accessKeyID, accessKeySecret string, timeout time.Duration) *Client
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `endpoint` | `string` | API 端点 URL |
| `accessKeyID` | `string` | AccessKey ID |
| `accessKeySecret` | `string` | AccessKey Secret |
| `timeout` | `time.Duration` | HTTP 请求超时时间 |

**返回值**: `*Client` — 新创建的客户端实例

---

### SetLogger

```go
func (c *Client) SetLogger(l *slog.Logger)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `l` | `*slog.Logger` | 结构化日志记录器 |

**功能**: 为客户端设置日志记录器，用于追踪 API 调用过程。

---

### doRPC

```go
func (c *Client) doRPC(ctx context.Context, action, version string, params map[string]string) ([]byte, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文，用于取消请求和传递追踪 ID |
| `action` | `string` | API 操作名称（如 `GetAuthCode`） |
| `version` | `string` | API 版本号（如 `2021-02-18`） |
| `params` | `map[string]string` | API 特定的请求参数 |

**返回值**:
- `[]byte` — 响应体（原始 JSON 字节）
- `error` — 错误信息

**HTTP 方法**: `POST`

**Content-Type**: `application/x-www-form-urlencoded`

**功能**: 执行通用的 POP RPC API 调用。该方法是所有认证 API 方法的底层调用入口。

---

### parseAPIError

```go
func parseAPIError(action, version, endpoint string, body []byte, statusCode int) *model.APIError
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `action` | `string` | API 操作名称 |
| `version` | `string` | API 版本号 |
| `endpoint` | `string` | 目标端点 URL |
| `body` | `[]byte` | 响应体 |
| `statusCode` | `int` | HTTP 状态码 |

**返回值**: `*model.APIError` — 解析后的 API 错误对象

**功能**: 将 HTTP 错误响应解析为结构化的 `APIError` 对象。

---

## 核心流程

### doRPC 方法执行流程

```
1. 构建公共参数
   └── PopCommonParams(accessKeyID, action, version)
       ├── Action, Version, Format, AccessKeyId
       ├── SignatureMethod, SignatureVersion
       └── SignatureNonce (UUID v4), Timestamp (UTC)

2. 合并业务参数
   └── allParams += params (业务参数)

3. 计算签名
   └── SignRPC("POST", allParams, accessKeySecret)
       └── HMAC-SHA1 签名算法

4. 构建 HTTP 请求
   ├── Method: POST
   ├── URL: endpoint
   ├── Body: form-encoded (key=value&...)
   ├── Content-Type: application/x-www-form-urlencoded
   ├── Accept: application/json
   ├── User-Agent: wuying-sdk-go/0.1.0
   └── X-Trace-Id: (如果 ctx 中存在 trace ID)

5. 发送请求
   └── httpClient.Do(req)

6. 处理响应
   ├── 状态码 2xx: 返回响应体
   └── 状态码非 2xx: 解析错误并返回 APIError
       ├── >= 500: logger.Error
       └── < 500:  logger.Warn
```

---

## 伪代码示例

### 创建客户端并发起 API 调用

```go
// 1. 创建客户端
client := cloudapi.NewClient(
    "https://appstream-center.aliyuncs.com",
    "LTAI5t...",        // AccessKey ID
    "your-secret-key",  // AccessKey Secret
    30 * time.Second,   // 超时时间
)

// 2. 设置日志（可选）
logger := slog.New(slog.NewTextHandler(os.Stdout, nil))
client.SetLogger(logger)

// 3. 构建请求参数
params := map[string]string{
    "EndUserId":      "user_123",
    "AutoCreateUser": "true",
}

// 4. 发起 RPC 调用
ctx := context.Background()
// 可选: 添加追踪 ID
ctx = trace.WithID(ctx, trace.ID())

body, err := client.doRPC(ctx, "GetAuthCode", "2021-02-18", params)
if err != nil {
    log.Fatalf("API call failed: %v", err)
}

// 5. 解析响应
var resp GetAuthCodeResp
json.Unmarshal(body, &resp)
fmt.Printf("AuthCode: %s\n", resp.AuthModel.AuthCode)
```

### 错误处理示例

```go
body, err := client.doRPC(ctx, "SomeAction", "2021-02-18", params)
if err != nil {
    // err 可能是:
    //   - *model.APIError: API 返回的错误（包含 Code, Message, RequestID）
    //   - *model.SDKError: SDK 内部错误（网络错误等）
    //   - 标准 error: 请求构建/执行失败

    var apiErr *model.APIError
    if errors.As(err, &apiErr) {
        fmt.Printf("API Error: %s - %s (RequestID: %s)\n",
            apiErr.Code, apiErr.Message, apiErr.RequestID)
    }
}
```

---

## 签名算法流程

`doRPC` 方法内部使用阿里云 POP V1 签名协议，完整流程如下：

```
输入: HTTP Method, 请求参数 map, AccessKeySecret

1. 收集所有参数 (公共参数 + 业务参数)
2. 按字母顺序排序参数 key
3. 构建规范化查询字符串:
   canonicalQS = percentEncode(key1) + "=" + percentEncode(value1) + "&" + ...
4. 构造待签名字符串:
   stringToSign = "POST" + "&" + percentEncode("/") + "&" + percentEncode(canonicalQS)
5. 计算 HMAC-SHA1 签名:
   signingKey = AccessKeySecret + "&"
   signature = Base64(HMAC-SHA1(signingKey, stringToSign))
6. 将 Signature 添加到参数中
7. 构建 form-encoded 请求体
```

---

## 错误处理机制

### 错误类型层次

```
error
 ├── *model.APIError (API 返回的错误, HTTP 状态码非 2xx)
 │    ├── StatusCode: HTTP 状态码
 │    ├── Code:       错误代码 (如 "InvalidParameter")
 │    ├── Message:    错误描述
 │    ├── RequestID:  请求 ID
 │    ├── Action:     API 操作名
 │    ├── Version:    API 版本
 │    ├── Endpoint:   端点 URL
 │    └── RawBody:    原始响应体
 │
 ├── *model.SDKError (SDK 内部错误)
 │    ├── Code:      数字错误码 (如 3000 = 网络错误)
 │    ├── CodeStr:   字符串错误码
 │    └── Message:   错误描述
 │
 └── 标准 error (请求构建/执行失败)
      ├── "cloudapi: build request: ..."
      └── "cloudapi: execute request: ..."
```

### 错误日志策略

| HTTP 状态码范围 | 日志级别 | 日志内容 |
|----------------|----------|----------|
| 500-599 | `Error` | action, status, code, message, request_id |
| 400-499 | `Warn` | action, status, code, message, request_id |
| 200-299 | `Info` | action, status, size, request_id |

---

## 注意事项

1. **线程安全**: `Client` 结构体本身是无状态的（除了 logger），`httpClient` 是线程安全的，因此单个 `Client` 实例可以在多个 goroutine 中并发使用。
2. **签名安全性**: `AccessKeySecret` 仅用于计算签名，不会被发送到服务端。传输到服务端的是 `AccessKeyId` 和 `Signature`。
3. **上下文传播**: `ctx` 中如果包含 trace ID（通过 `trace.FromContext` 获取），会自动添加到 `X-Trace-Id` 请求头中，便于分布式追踪。
4. **请求体格式**: 使用 `application/x-www-form-urlencoded` 格式，而非 JSON。这是阿里云 POP RPC 协议的标准要求。
5. **响应解析**: `doRPC` 方法返回原始 JSON 字节，由上层 API 方法负责 JSON 反序列化。
6. **错误包装**: `doRPC` 返回的 `*model.APIError` 不会被 `%w` 进一步包装，以保持完整的错误上下文信息。
