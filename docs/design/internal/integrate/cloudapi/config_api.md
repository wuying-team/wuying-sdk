# config_api.go - 配置相关 API

## 文件概述

本文件实现了查询无影 SDK 配置的 API 方法 `DescribeWuyingSdkConfig`。该 API 用于动态获取 IM 服务器的 HTTP 和 WebSocket 端点地址，使客户端能够根据实际情况连接到正确的 IM 服务。

**文件路径**: `wuying-sdk-go/internal/integrate/cloudapi/config_api.go`

**所属包**: `cloudapi`

---

## API 方法

### DescribeWuyingSdkConfig

```go
func (c *AnonymousClient) DescribeWuyingSdkConfig(ctx context.Context, req *DescribeWuyingSdkConfigReq) (*DescribeWuyingSdkConfigResp, error)
```

| 属性 | 值 |
|------|-----|
| **所属客户端** | `AnonymousClient` (匿名客户端) |
| **HTTP 方法** | `POST` |
| **API Action** | `DescribeWuyingSdkConfig` |
| **API Version** | `2020-10-02` |
| **Content-Type** | `application/x-www-form-urlencoded` |

**输入参数** (`*DescribeWuyingSdkConfigReq`):

| 字段名 | 类型 | 必填 | 映射到 API 参数 | 说明 |
|--------|------|------|-----------------|------|
| `ClientId` | `string` | 是 | `ClientId` | 客户端标识符 |
| `LoginToken` | `string` | 是 | `LoginToken` | 登录令牌 |
| `SessionId` | `string` | 否 | `SessionId` | 会话 ID |
| `ClientType` | `string` | 否 | `ClientType` | 客户端类型 |
| `ClientVersion` | `string` | 否 | `ClientVersion` | 客户端版本号 |
| `Uuid` | `string` | 否 | `Uuid` | 设备 UUID |
| `AppStreamType` | `string` | 否 | `AppStreamType` | 应用流类型 |

**返回值**:

| 类型 | 说明 |
|------|------|
| `*DescribeWuyingSdkConfigResp` | 响应包含 `RequestId` 和 `Data`（含 `ImServerHttpPoint` 和 `ImServerWssPoint`） |
| `error` | `ClientId` 或 `LoginToken` 为空时返回参数校验错误；其他情况返回 `*model.APIError` 或 `*model.SDKError` |

**功能描述**: 根据 `ClientId` 和 `LoginToken` 动态获取 IM 服务器的 HTTP API 端点和 WebSocket 端点地址。这使得客户端无需硬编码 IM 服务器地址，可以适应多区域部署和服务器迁移。

**前置条件**: 已通过认证流程获取有效的 `LoginToken`。`SessionId` 为可选参数。

**响应数据结构** (`WuyingSdkConfigData`):

| 字段名 | 类型 | JSON 标签 | 说明 |
|--------|------|-----------|------|
| `ImServerHttpPoint` | `string` | `ImServerHttpPoint` | IM 服务器 HTTP API 端点地址 |
| `ImServerWssPoint` | `string` | `ImServerWssPoint` | IM 服务器 WebSocket 端点地址 |

---

## 核心流程

```
DescribeWuyingSdkConfig 执行流程:

1. 参数校验
   ├── ClientId 为空 → 返回错误 "appstream: DescribeWuyingSdkConfig: ClientId is required"
   └── LoginToken 为空 → 返回错误 "appstream: DescribeWuyingSdkConfig: LoginToken is required"

2. 构建请求参数
   ├── 必填: ClientId, LoginToken
   └── 可选: SessionId, ClientType, ClientVersion, Uuid, AppStreamType

3. 调用匿名 RPC
   └── doAnonymousRPC(ctx, "DescribeWuyingSdkConfig", "2020-10-02", params)

4. 解析响应
   └── json.Unmarshal(body, &DescribeWuyingSdkConfigResp)

5. 返回结果
   └── resp.Data.ImServerHttpPoint
   └── resp.Data.ImServerWssPoint
```

---

## 伪代码示例

### 基本使用

```go
// 前提: 已通过认证获取 LoginToken
anonClient := cloudapi.NewAnonymousClient(endpoint, 30*time.Second)

ctx := context.Background()

// 构建请求
configReq := &cloudapi.DescribeWuyingSdkConfigReq{
    ClientId:   "my_wuying_app",
    LoginToken: loginToken,
}

// 调用 API
configResp, err := anonClient.DescribeWuyingSdkConfig(ctx, configReq)
if err != nil {
    log.Fatalf("DescribeWuyingSdkConfig failed: %v", err)
}

// 获取 IM 服务器端点
httpEndpoint := configResp.Data.ImServerHttpPoint
wssEndpoint := configResp.Data.ImServerWssPoint

fmt.Printf("IM HTTP Endpoint: %s\n", httpEndpoint)
fmt.Printf("IM WebSocket Endpoint: %s\n", wssEndpoint)
```

### 完整使用场景：获取配置后连接 IM

```go
// 步骤 1: 认证流程获取 LoginToken
// ... (GetAuthCode -> GetStsToken)
stsResp, _ := anonClient.GetStsToken(ctx, &cloudapi.GetStsTokenReq{
    AuthCode: authCode,
    ClientId: "my_wuying_app",
})
loginToken := stsResp.StsTokenModel.LoginToken

// 步骤 2: 获取 SDK 配置 (IM 服务器端点)
configResp, err := anonClient.DescribeWuyingSdkConfig(ctx, &cloudapi.DescribeWuyingSdkConfigReq{
    ClientId:   "my_wuying_app",
    LoginToken: loginToken,
    ClientType: "desktop",
})
if err != nil {
    log.Fatalf("获取 SDK 配置失败: %v", err)
}

// 步骤 3: 使用获取到的端点连接 IM
imHTTP := configResp.Data.ImServerHttpPoint
imWSS := configResp.Data.ImServerWssPoint

// 步骤 4: 获取 IM Token
imResp, err := anonClient.ConsumerUserGetExtToken(ctx, &cloudapi.ConsumerUserGetExtTokenReq{
    SessionId:  stsResp.StsTokenModel.SessionId,
    LoginToken: loginToken,
})

// 步骤 5: 使用 IM 端点和 Token 初始化 IM 连接
// imClient := NewIMClient(imHTTP, imWSS, imResp.TokenInfo.Token, imResp.TokenInfo.ImUserId)
// imClient.Connect()

fmt.Printf("IM 连接信息:\n")
fmt.Printf("  HTTP API: %s\n", imHTTP)
fmt.Printf("  WebSocket: %s\n", imWSS)
fmt.Printf("  Token: %s\n", imResp.TokenInfo.Token)
fmt.Printf("  UserId: %s\n", imResp.TokenInfo.ImUserId)
fmt.Printf("  Token 有效期: %d 秒\n", imResp.TokenInfo.ExpireSeconds)
```

### 带可选参数

```go
configReq := &cloudapi.DescribeWuyingSdkConfigReq{
    ClientId:      "my_wuying_app",
    LoginToken:    loginToken,
    SessionId:     sessionID,           // 可选
    ClientType:    "desktop",           // 可选
    ClientVersion: "2.0.0",            // 可选
    Uuid:          "device-uuid-12345", // 可选
    AppStreamType: "agent",             // 可选
}

configResp, err := anonClient.DescribeWuyingSdkConfig(ctx, configReq)
```

---

## 错误处理

### 参数校验

```go
// ClientId 为空
_, err := anonClient.DescribeWuyingSdkConfig(ctx, &cloudapi.DescribeWuyingSdkConfigReq{
    ClientId:   "",
    LoginToken: loginToken,
})
// 错误: "appstream: DescribeWuyingSdkConfig: ClientId is required"

// LoginToken 为空
_, err = anonClient.DescribeWuyingSdkConfig(ctx, &cloudapi.DescribeWuyingSdkConfigReq{
    ClientId:   "my_client",
    LoginToken: "",
})
// 错误: "appstream: DescribeWuyingSdkConfig: LoginToken is required"
```

### API 错误处理

```go
configResp, err := anonClient.DescribeWuyingSdkConfig(ctx, configReq)
if err != nil {
    var apiErr *model.APIError
    if errors.As(err, &apiErr) {
        log.Printf("API Error [%d]: %s - %s (RequestId: %s)",
            apiErr.StatusCode, apiErr.Code, apiErr.Message, apiErr.RequestID)

        // 根据状态码区分错误类型
        if apiErr.StatusCode >= 500 {
            // 服务端错误，可以重试
            log.Println("服务端错误，建议重试")
        } else if apiErr.StatusCode == 401 {
            // 认证失败，需要重新获取 LoginToken
            log.Println("认证失败，需要重新获取 LoginToken")
        } else if apiErr.StatusCode == 403 {
            // 权限不足
            log.Println("权限不足")
        }
    } else {
        // 网络错误或 SDK 内部错误
        log.Printf("Request Error: %v", err)
    }
}
```

---

## 与其他 API 的关系

```
认证流程与 SDK 配置获取的关系:

  GetAuthCode (AK/SK)
       │
       ▼
  GetStsToken (Anonymous) ──▶ SessionId, LoginToken
                                    │
                    ┌───────────────┼───────────────┐
                    ▼               ▼               ▼
          DescribeWuyingSdkConfig   │    ConsumerUserGetExtToken
                    │               │               │
                    ▼               │               ▼
          ImServerHttpPoint         │         IM Token
          ImServerWssPoint          │         IM Endpoints
                    │               │         (与配置端点相同)
                    │               │
                    ▼               ▼
              ┌─────────────────────────┐
              │   初始化 IM 连接          │
              │   使用获取到的端点和 Token │
              └─────────────────────────┘
```

---

## 注意事项

1. **API 版本**: `DescribeWuyingSdkConfig` 使用 `2020-10-02` 版本，是所有 API 中最早的版本。

2. **动态端点的重要性**: IM 服务器端点可能因区域、部署版本等原因发生变化。通过 API 动态获取而非硬编码，可以提高系统的灵活性和可维护性。

3. **SessionId 可选**: 与其他 API 不同，`DescribeWuyingSdkConfig` 的 `SessionId` 是可选参数。仅 `ClientId` 和 `LoginToken` 是必填的。

4. **与 ConsumerUserGetExtToken 的关系**: `ConsumerUserGetExtToken` 返回的 `ImApiEndpoint` 和 `ImWssEndpoint` 可能与 `DescribeWuyingSdkConfig` 返回的端点相同或不同。建议以 `DescribeWuyingSdkConfig` 的返回值为准，因为它更明确地用于 SDK 配置。

5. **配置缓存**: IM 服务器端点相对稳定，建议在应用启动时获取一次并缓存。如果连接失败，可以重新调用此 API 获取最新端点。

6. **端点格式**: 返回的端点通常是完整的 URL 格式，可以直接用于 HTTP 客户端或 WebSocket 连接：
   - `ImServerHttpPoint`: 如 `https://im-server.example.com/api`
   - `ImServerWssPoint`: 如 `wss://im-server.example.com/ws`

7. **多区域支持**: 不同区域可能对应不同的 IM 服务器端点。`DescribeWuyingSdkConfig` 会根据用户的 `LoginToken` 返回对应的区域端点。
