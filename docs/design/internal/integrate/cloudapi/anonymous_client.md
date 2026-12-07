# anonymous_client.go - 匿名客户端

## 文件概述

本文件实现了无需 AK/SK 签名的匿名 RPC 客户端 `AnonymousClient`。该客户端用于调用不需要阿里云 AccessKey 身份验证的 API（如 `GetStsToken`、`RefreshLoginToken` 等），这些 API 通常通过 AuthCode、SessionId 或 LoginToken 进行身份验证。

**文件路径**: `wuying-sdk-go/internal/integrate/cloudapi/anonymous_client.go`

**所属包**: `cloudapi`

**依赖包**:
- `github.com/aliyun/wuying-sdk-go/internal/trace` — 请求链路追踪

---

## 类型定义

### AnonymousClient 结构体

封装了匿名调用阿里云 CloudAPI 所需的所有状态和配置。

| 字段名 | 类型 | 可见性 | 说明 |
|--------|------|--------|------|
| `endpoint` | `string` | 私有 | API 端点 URL |
| `httpClient` | `*http.Client` | 私有 | HTTP 客户端，包含超时配置 |
| `logger` | `*slog.Logger` | 私有 | 结构化日志记录器 |

> **与 `Client` 的区别**: `AnonymousClient` 不包含 `accessKeyID` 和 `accessKeySecret` 字段，因为匿名 API 不需要 AK/SK 签名。

---

## 函数/方法签名

### NewAnonymousClient

```go
func NewAnonymousClient(endpoint string, timeout time.Duration) *AnonymousClient
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `endpoint` | `string` | API 端点 URL |
| `timeout` | `time.Duration` | HTTP 请求超时时间 |

**返回值**: `*AnonymousClient` — 新创建的匿名客户端实例

---

### SetLogger

```go
func (c *AnonymousClient) SetLogger(l *slog.Logger)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `l` | `*slog.Logger` | 结构化日志记录器 |

**功能**: 为客户端设置日志记录器。

---

### doAnonymousRPC

```go
func (c *AnonymousClient) doAnonymousRPC(ctx context.Context, action, version string, params map[string]string) ([]byte, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文，用于取消请求和传递追踪 ID |
| `action` | `string` | API 操作名称 |
| `version` | `string` | API 版本号 |
| `params` | `map[string]string` | API 特定的请求参数 |

**返回值**:
- `[]byte` — 响应体（原始 JSON 字节）
- `error` — 错误信息

**HTTP 方法**: `POST`

**Content-Type**: `application/x-www-form-urlencoded`

**功能**: 执行无需 AK/SK 签名的 POP RPC API 调用。

---

## 核心流程

### doAnonymousRPC 方法执行流程

```
1. 构建基础参数 (不含 AK/SK)
   └── allParams = {
       "Action":           action,
       "Version":          version,
       "Format":           "JSON",
       "SignatureMethod":  "HMAC-SHA1",
       "SignatureVersion": "1.0",
       "SignatureNonce":   UUIDv4(),
       "Timestamp":        CurrentTimestamp(),
   }
   注意: 不包含 AccessKeyId, 不计算 Signature

2. 合并业务参数
   └── allParams += params (业务参数)

3. 构建 HTTP 请求 (与 Client.doRPC 相同)
   ├── Method: POST
   ├── URL: endpoint
   ├── Body: form-encoded
   ├── Content-Type: application/x-www-form-urlencoded
   ├── Accept: application/json
   ├── User-Agent: wuying-sdk-go/0.1.0
   └── X-Trace-Id: (如果 ctx 中存在)

4. 发送请求 & 处理响应 (与 Client.doRPC 相同)
   ├── 状态码 2xx: 返回响应体
   └── 状态码非 2xx: 解析错误并返回 APIError
```

---

## 伪代码示例

### 创建匿名客户端并调用 GetStsToken

```go
// 1. 创建匿名客户端
anonClient := cloudapi.NewAnonymousClient(
    "https://appstream-center.aliyuncs.com",
    30 * time.Second,
)

// 2. 设置日志（可选）
anonClient.SetLogger(slog.Default())

// 3. 构建请求
ctx := context.Background()
req := &cloudapi.GetStsTokenReq{
    AuthCode:      "ac_xxxxxxxx",
    ClientId:      "my_client",
    ClientOS:      "macOS",
    ClientVersion: "1.0.0",
}

// 4. 调用 GetStsToken
resp, err := anonClient.GetStsToken(ctx, req)
if err != nil {
    log.Fatalf("GetStsToken failed: %v", err)
}

fmt.Printf("SessionId: %s\n", resp.StsTokenModel.SessionId)
fmt.Printf("LoginToken: %s\n", resp.StsTokenModel.LoginToken)
fmt.Printf("TenantId: %d\n", resp.StsTokenModel.TenantId)
```

### 完整的匿名认证流程

```go
// 使用 AK/SK 客户端获取 AuthCode
client := cloudapi.NewClient(endpoint, ak, sk, 30*time.Second)
authResp, _ := client.GetAuthCode(ctx, &cloudapi.GetAuthCodeReq{
    EndUserId: "user_123",
})

// 使用匿名客户端换取 STS Token
anonClient := cloudapi.NewAnonymousClient(endpoint, 30*time.Second)
stsResp, _ := anonClient.GetStsToken(ctx, &cloudapi.GetStsTokenReq{
    AuthCode: authResp.AuthModel.AuthCode,
})

// 使用匿名客户端获取 IM Token
imResp, _ := anonClient.ConsumerUserGetExtToken(ctx, &cloudapi.ConsumerUserGetExtTokenReq{
    SessionId:  stsResp.StsTokenModel.SessionId,
    LoginToken: stsResp.StsTokenModel.LoginToken,
})

// 使用匿名客户端获取 SDK 配置
configResp, _ := anonClient.DescribeWuyingSdkConfig(ctx, &cloudapi.DescribeWuyingSdkConfigReq{
    ClientId:   "my_client",
    LoginToken: stsResp.StsTokenModel.LoginToken,
})
```

---

## 与 Client 的对比

| 特性 | `Client` | `AnonymousClient` |
|------|----------|-------------------|
| AK/SK 签名 | 是 | 否 |
| AccessKeyId 参数 | 包含 | 不包含 |
| Signature 计算 | 需要 | 不需要 |
| 适用 API | GetAuthCode (需 AK/SK) | GetStsToken, RefreshLoginToken, ConsumerUserGetExtToken, DescribeWuyingSdkConfig, CreateAgentIMGroup, ListAgentInstances |
| 基础参数 | 包含 AccessKeyId + Signature | 仅包含 Action/Version/Format 等公共参数 |
| 请求头 | 相同 | 相同 |
| 错误处理 | 相同 | 相同 |

---

## 错误处理机制

与 `Client` 完全一致：

| HTTP 状态码范围 | 日志级别 | 行为 |
|----------------|----------|------|
| 500-599 | `Error` | 解析为 `*model.APIError` |
| 400-499 | `Warn` | 解析为 `*model.APIError` |
| 200-299 | `Info` | 返回响应体 |

错误类型：
- `*model.APIError` — API 返回的错误
- `*model.SDKError` — SDK 内部错误（由 `wrapAPIError` 包装）
- 标准 `error` — 请求构建/执行失败

---

## 注意事项

1. **安全性**: 匿名 API 虽然不需要 AK/SK 签名，但仍然需要有效的 AuthCode、SessionId 或 LoginToken 进行身份验证。这些令牌由 AK/SK 客户端通过 `GetAuthCode` 获取。
2. **基础参数**: 匿名客户端仍然包含 `SignatureMethod` 和 `SignatureVersion` 参数（值为 `HMAC-SHA1` 和 `1.0`），但不实际计算和发送 `Signature`。这是为了保持与阿里云 POP 协议的兼容性。
3. **Nonce 和 Timestamp**: 每次请求都会生成新的 `SignatureNonce` (UUID v4) 和 `Timestamp`，防止重放攻击。
4. **并发安全**: 与 `Client` 一样，`AnonymousClient` 可以在多个 goroutine 中安全并发使用。
5. **典型使用模式**: 通常先使用 `Client`（AK/SK）获取 AuthCode，然后使用 `AnonymousClient` 进行后续的所有操作。这是无影 SDK 的标准认证流程。
6. **日志一致性**: 匿名客户端的日志格式与认证客户端完全一致，便于统一日志分析。
