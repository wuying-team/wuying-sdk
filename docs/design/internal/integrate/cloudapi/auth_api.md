# auth_api.go - 认证相关 API

## 文件概述

本文件实现了与阿里云无影 AppStream Center 认证相关的四个核心 API 方法。这些方法覆盖了完整的用户认证流程：获取授权码、换取 STS 令牌、刷新登录令牌和获取 IM 令牌。

**文件路径**: `wuying-sdk-go/internal/integrate/cloudapi/auth_api.go`

**所属包**: `cloudapi`

---

## API 方法

### 1. GetAuthCode

```go
func (c *Client) GetAuthCode(ctx context.Context, req *GetAuthCodeReq) (*GetAuthCodeResp, error)
```

| 属性 | 值 |
|------|-----|
| **所属客户端** | `Client` (AK/SK 认证客户端) |
| **HTTP 方法** | `POST` |
| **API Action** | `GetAuthCode` |
| **API Version** | `2021-02-18` |
| **Content-Type** | `application/x-www-form-urlencoded` |

**输入参数** (`*GetAuthCodeReq`):

| 字段名 | 类型 | 必填 | 映射到 API 参数 | 说明 |
|--------|------|------|-----------------|------|
| `EndUserId` | `string` | 是 | `EndUserId` | 终端用户 ID |
| `ExternalUserId` | `string` | 否 | `ExternalUserId` | 外部用户标识符 |
| `Policy` | `string` | 否 | `Policy` | 授权策略 (JSON 字符串) |
| `AutoCreateUser` | `bool` | 否 | `AutoCreateUser` | 是否自动创建用户 (值为 `true` 时发送) |
| `TokenType` | `string` | 否 | `TokenType` | 令牌类型，设为 `LoginToken` 可获取登录令牌 |

**返回值**:

| 类型 | 说明 |
|------|------|
| `*GetAuthCodeResp` | 响应包含 `RequestId` 和 `AuthModel`（含 `AuthCode`、`EndUserId`、`ExpireTime`） |
| `error` | 可能返回 `*model.APIError` 或 `*model.SDKError` |

**功能描述**: 通过 AK/SK 凭证为指定终端用户生成授权码（AuthCode）。这是整个认证流程的第一步。

**前置条件**: 需要有效的阿里云 AccessKey ID 和 AccessKey Secret。

---

### 2. GetStsToken

```go
func (c *AnonymousClient) GetStsToken(ctx context.Context, req *GetStsTokenReq) (*GetStsTokenResp, error)
```

| 属性 | 值 |
|------|-----|
| **所属客户端** | `AnonymousClient` (匿名客户端) |
| **HTTP 方法** | `POST` |
| **API Action** | `GetStsToken` |
| **API Version** | `2021-02-20` |
| **Content-Type** | `application/x-www-form-urlencoded` |

**输入参数** (`*GetStsTokenReq`):

| 字段名 | 类型 | 必填 | 映射到 API 参数 | 说明 |
|--------|------|------|-----------------|------|
| `AuthCode` | `string` | 是 | `AuthCode` | 授权码（从 GetAuthCode 获取） |
| `ClientId` | `string` | 否 | `ClientId` | 客户端标识符 |
| `ClientOS` | `string` | 否 | `ClientOS` | 客户端操作系统 |
| `ClientVersion` | `string` | 否 | `ClientVersion` | 客户端版本 |
| `ClientIp` | `string` | 否 | `ClientIp` | 客户端 IP |
| `Uuid` | `string` | 否 | `Uuid` | 设备 UUID |

**返回值**:

| 类型 | 说明 |
|------|------|
| `*GetStsTokenResp` | 响应包含 `RequestId` 和 `StsTokenModel`（含 `SessionId`、`StsToken`、`TenantId`、`LoginToken`、`EndUserId`、`ProfileRegion`） |
| `error` | `AuthCode` 为空时返回参数校验错误；其他情况返回 `*model.APIError` 或 `*model.SDKError` |

**功能描述**: 使用授权码换取 STS 安全令牌和登录令牌。该 API 为匿名调用，不需要 AK/SK。

**前置条件**: 有效的 `AuthCode`（由 `GetAuthCode` 返回）。

---

### 3. RefreshLoginToken

```go
func (c *AnonymousClient) RefreshLoginToken(ctx context.Context, req *RefreshLoginTokenReq) (*RefreshLoginTokenResp, error)
```

| 属性 | 值 |
|------|-----|
| **所属客户端** | `AnonymousClient` (匿名客户端) |
| **HTTP 方法** | `POST` |
| **API Action** | `RefreshLoginToken` |
| **API Version** | `2021-02-20` |
| **Content-Type** | `application/x-www-form-urlencoded` |

**输入参数** (`*RefreshLoginTokenReq`):

| 字段名 | 类型 | 必填 | 映射到 API 参数 | 说明 |
|--------|------|------|-----------------|------|
| `ClientId` | `string` | 是 | `ClientId` | 客户端标识符 |
| `SessionId` | `string` | 是 | `SessionId` | 会话 ID |
| `EndUserId` | `string` | 是 | `EndUserId` | 终端用户 ID |
| `LoginToken` | `string` | 是 | `LoginToken` | 当前登录令牌 |
| `OfficeSiteId` | `string` | 否 | `OfficeSiteId` | 办公站点 ID |
| `LoginIdentifier` | `string` | 否 | `LoginIdentifier` | 登录标识符 |
| `ClientType` | `string` | 否 | `ClientType` | 客户端类型 |
| `Uuid` | `string` | 否 | `Uuid` | 设备 UUID |
| `ProfileRegion` | `string` | 否 | `ProfileRegion` | 用户档案区域 |

**返回值**:

| 类型 | 说明 |
|------|------|
| `*RefreshLoginTokenResp` | 响应包含 `RequestId` 和刷新后的 `LoginToken` |
| `error` | 四个必填字段任一为空时返回参数校验错误；其他情况返回 `*model.APIError` 或 `*model.SDKError` |

**功能描述**: 刷新即将过期的登录令牌。使用当前的 SessionId、EndUserId 和 LoginToken 获取新的 LoginToken。

**前置条件**: 已通过 `GetStsToken` 获取有效的 `SessionId`、`EndUserId` 和 `LoginToken`。

---

### 4. ConsumerUserGetExtToken

```go
func (c *AnonymousClient) ConsumerUserGetExtToken(ctx context.Context, req *ConsumerUserGetExtTokenReq) (*ConsumerUserGetExtTokenResp, error)
```

| 属性 | 值 |
|------|-----|
| **所属客户端** | `AnonymousClient` (匿名客户端) |
| **HTTP 方法** | `POST` |
| **API Action** | `ConsumerUserGetExtToken` |
| **API Version** | `2021-02-20` |
| **Content-Type** | `application/x-www-form-urlencoded` |

**输入参数** (`*ConsumerUserGetExtTokenReq`):

| 字段名 | 类型 | 必填 | 映射到 API 参数 | 说明 |
|--------|------|------|-----------------|------|
| `SessionId` | `string` | 是 | `SessionId` | 会话 ID |
| `LoginToken` | `string` | 是 | `LoginToken` | 登录令牌 |
| `Uuid` | `string` | 否 | `Uuid` | 设备 UUID |
| `ClientId` | `string` | 否 | `ClientId` | 客户端标识符 |
| `ClientType` | `string` | 否 | `ClientType` | 客户端类型 |
| `PlatformId` | `int32` | 否 | `PlatformId` | 平台 ID (非零时发送) |

**返回值**:

| 类型 | 说明 |
|------|------|
| `*ConsumerUserGetExtTokenResp` | 响应包含 `RequestId` 和 `TokenInfo`（含 `Token`、`ExpireSeconds`、`ImApiEndpoint`、`ImWssEndpoint`、`ImUserId`） |
| `error` | `SessionId` 或 `LoginToken` 为空时返回参数校验错误；其他情况返回 `*model.APIError` 或 `*model.SDKError` |

**功能描述**: 获取 IM（即时通讯）扩展令牌和端点信息。该令牌用于连接无影的 IM 服务。

**前置条件**: 已通过 `GetStsToken` 获取有效的 `SessionId` 和 `LoginToken`。

---

## 完整认证流程图

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                          无影 SDK 完整认证流程                                 │
│                                                                              │
│  ┌──────────────┐     ┌──────────────┐     ┌──────────────────┐             │
│  │  步骤 1       │     │  步骤 2       │     │  步骤 3           │             │
│  │  GetAuthCode │────▶│  GetStsToken │────▶│  ConsumerUser    │             │
│  │              │     │              │     │  GetExtToken     │             │
│  │ 输入:         │     │ 输入:         │     │                  │             │
│  │  EndUserId   │     │  AuthCode    │     │ 输入:             │             │
│  │  (AK/SK 认证) │     │              │     │  SessionId       │             │
│  │              │     │ 输出:         │     │  LoginToken      │             │
│  │ 输出:         │     │  SessionId   │     │                  │             │
│  │  AuthCode    │     │  StsToken    │     │ 输出:             │             │
│  │  EndUserId   │     │  TenantId    │     │  IM Token        │             │
│  │  ExpireTime  │     │  LoginToken  │     │  IM Endpoints    │             │
│  │              │     │  EndUserId   │     │  IM UserId       │             │
│  │ 客户端:      │     │  ProfileRegion│    │                  │             │
│  │  Client     │     │              │     │ 客户端:           │             │
│  │  (AK/SK)    │     │ 客户端:       │     │  AnonymousClient │             │
│  │              │     │  Anonymous   │     │                  │             │
│  │ API Version: │     │ API Version: │     │ API Version:     │             │
│  │  2021-02-18  │     │  2021-02-20  │     │  2021-02-20      │             │
│  └──────────────┘     └──────────────┘     └──────────────────┘             │
│         │                   │                                                 │
│         │            ┌──────▼──────┐                                          │
│         │            │  步骤 4 (可选) │                                          │
│         │            │RefreshLoginToken│                                      │
│         │            │              │                                          │
│         │            │ 输入:         │                                          │
│         │            │  ClientId    │                                          │
│         │            │  SessionId   │                                          │
│         │            │  EndUserId   │                                          │
│         │            │  LoginToken  │                                          │
│         │            │              │                                          │
│         │            │ 输出:         │                                          │
│         │            │  LoginToken  │                                          │
│         │            │  (新的)      │                                          │
│         │            │              │                                          │
│         │            │ 客户端:       │                                          │
│         │            │  Anonymous   │                                          │
│         │            │ API Version: │                                          │
│         │            │  2021-02-20  │                                          │
│         │            └──────────────┘                                          │
│         │                                                                      │
│         └────────── 当 LoginToken 即将过期时调用步骤 4 ──────────────────────┘
│                                                                              │
└──────────────────────────────────────────────────────────────────────────────┘
```

---

## 伪代码示例

### 完整认证流程

```go
// ===== 初始化 =====
endpoint := "https://appstream-center.aliyuncs.com"

// 创建 AK/SK 客户端（仅用于 GetAuthCode）
client := cloudapi.NewClient(endpoint, ak, sk, 30*time.Second)

// 创建匿名客户端（用于后续所有操作）
anonClient := cloudapi.NewAnonymousClient(endpoint, 30*time.Second)

ctx := context.Background()

// ===== 步骤 1: 获取 AuthCode =====
authResp, err := client.GetAuthCode(ctx, &cloudapi.GetAuthCodeReq{
    EndUserId:      "user_12345",
    AutoCreateUser: true,            // 用户不存在时自动创建
    TokenType:      "LoginToken",    // 需要获取 LoginToken
})
if err != nil {
    log.Fatalf("GetAuthCode failed: %v", err)
}
authCode := authResp.AuthModel.AuthCode
fmt.Printf("AuthCode: %s, 过期时间: %s\n", authCode, authResp.AuthModel.ExpireTime)

// ===== 步骤 2: 获取 STS Token =====
stsResp, err := anonClient.GetStsToken(ctx, &cloudapi.GetStsTokenReq{
    AuthCode:      authCode,
    ClientId:      "my_wuying_app",
    ClientOS:      "macOS",
    ClientVersion: "1.0.0",
})
if err != nil {
    log.Fatalf("GetStsToken failed: %v", err)
}

sessionID := stsResp.StsTokenModel.SessionId
loginToken := stsResp.StsTokenModel.LoginToken
endUserID := stsResp.StsTokenModel.EndUserId
tenantID := stsResp.StsTokenModel.TenantId

fmt.Printf("SessionId: %s\n", sessionID)
fmt.Printf("TenantId: %d\n", tenantID)
fmt.Printf("ProfileRegion: %s\n", stsResp.StsTokenModel.ProfileRegion)

// ===== 步骤 3: 获取 IM Token =====
imResp, err := anonClient.ConsumerUserGetExtToken(ctx, &cloudapi.ConsumerUserGetExtTokenReq{
    SessionId:  sessionID,
    LoginToken: loginToken,
    ClientId:   "my_wuying_app",
})
if err != nil {
    log.Fatalf("ConsumerUserGetExtToken failed: %v", err)
}

fmt.Printf("IM Token: %s\n", imResp.TokenInfo.Token)
fmt.Printf("IM Token 有效期: %d 秒\n", imResp.TokenInfo.ExpireSeconds)
fmt.Printf("IM API 端点: %s\n", imResp.TokenInfo.ImApiEndpoint)
fmt.Printf("IM WebSocket 端点: %s\n", imResp.TokenInfo.ImWssEndpoint)
fmt.Printf("IM UserId: %s\n", imResp.TokenInfo.ImUserId)

// ===== 步骤 4 (可选): 刷新 LoginToken =====
// 当 LoginToken 即将过期时调用
refreshResp, err := anonClient.RefreshLoginToken(ctx, &cloudapi.RefreshLoginTokenReq{
    ClientId:    "my_wuying_app",
    SessionId:   sessionID,
    EndUserId:   endUserID,
    LoginToken:  loginToken,
    ClientType:  "desktop",
})
if err != nil {
    log.Fatalf("RefreshLoginToken failed: %v", err)
}

newLoginToken := refreshResp.LoginToken
fmt.Printf("新的 LoginToken: %s\n", newLoginToken)
```

### 错误处理

```go
// GetAuthCode 的错误处理
authResp, err := client.GetAuthCode(ctx, &cloudapi.GetAuthCodeReq{
    EndUserId: "user_123",
})
if err != nil {
    var apiErr *model.APIError
    if errors.As(err, &apiErr) {
        // API 业务错误
        switch apiErr.Code {
        case "UserAlreadyExists":
            // 用户已存在且 AutoCreateUser 为 false
        case "InvalidParameter":
            // 参数错误
        case "InternalError":
            // 服务端内部错误
        default:
            log.Printf("未知 API 错误: %s - %s", apiErr.Code, apiErr.Message)
        }
    } else {
        // 网络错误或其他 SDK 错误
        log.Printf("网络错误: %v", err)
    }
    return err
}

// GetStsToken 的参数校验错误
_, err = anonClient.GetStsToken(ctx, &cloudapi.GetStsTokenReq{
    AuthCode: "", // 空的 AuthCode 会直接报错
})
// 错误信息: "appstream: GetStsToken: AuthCode is required"
```

---

## 参数校验规则

| API 方法 | 必填字段 | 校验逻辑 |
|----------|----------|----------|
| `GetAuthCode` | 无强制校验 | 所有字段均为可选，空值不发送到服务端 |
| `GetStsToken` | `AuthCode` | 若为空，返回 `fmt.Errorf("appstream: GetStsToken: AuthCode is required")` |
| `RefreshLoginToken` | `ClientId`, `SessionId`, `EndUserId`, `LoginToken` | 任一为空，返回对应的参数校验错误 |
| `ConsumerUserGetExtToken` | `SessionId`, `LoginToken` | 任一为空，返回对应的参数校验错误 |

---

## 注意事项

1. **客户端选择**: 只有 `GetAuthCode` 使用 AK/SK 认证的 `Client`，其余所有 API 都使用匿名 `AnonymousClient`。

2. **API 版本差异**: `GetAuthCode` 使用 `2021-02-18` 版本，其余认证 API 使用 `2021-02-20` 版本。这反映了阿里云 API 的版本演进。

3. **认证码有效期**: `AuthCode` 有较短的有效期（由 `ExpireTime` 指定），获取后应尽快使用。

4. **Token 刷新策略**: `LoginToken` 有过期时间，建议在过期前主动调用 `RefreshLoginToken` 刷新。

5. **IM Token 独立性**: `ConsumerUserGetExtToken` 返回的 IM Token 是独立于 `LoginToken` 的，专门用于连接 IM 服务。

6. **PlatformId 编码**: `ConsumerUserGetExtTokenReq` 的 `PlatformId` 字段在值为 0 时不发送到服务端，非零时使用 `fmt.Sprintf("%d", ...)` 转换。

7. **布尔值编码**: `GetAuthCodeReq` 的 `AutoCreateUser` 仅在值为 `true` 时发送 `"true"` 字符串到服务端，`false` 时不发送。

8. **错误包装**: 所有 API 方法使用 `wrapAPIError` 和 `wrapDecodeError` 统一处理错误，确保错误信息包含完整的 API 上下文。
