# 01_auth_chain - 底层认证 API 演练

## 文件概述

**对应源码**: `wuying-sdk-go/examples/01_auth_chain/main.go`

本示例演示了无影 SDK 的完整认证链，从 AK/SK 签名请求到最终获取 IM Token 的全过程。不使用 SDK 高层封装，直接调用底层 CloudAPI。

**测试的 API**:
- GetAuthCode（AK/SK 签名）
- GetStsToken（匿名）
- RefreshLoginToken（匿名）
- ConsumerUserGetExtToken（匿名）
- DescribeWuyingSdkConfig（可选，匿名）

**适用场景**:
- 理解认证流程的每个步骤
- 调试认证相关问题
- 在不使用 SDK 客户端的情况下获取 Token

## 依赖说明

### 环境变量
```bash
ALIBABA_CLOUD_ACCESS_KEY_ID="your-access-key-id"
ALIBABA_CLOUD_ACCESS_KEY_SECRET="your-access-key-secret"
```

### 前置条件
- 有效的阿里云 AK/SK
- 网络可达 appstream-center.cn-hangzhou.aliyuncs.com

## 执行流程

```
开始
  ↓
[步骤 1] 创建 AK/SK 签名客户端
  ↓
[步骤 2] 调用 GetAuthCode
  ├─ 输入: EndUserId, TokenType="LoginToken", AutoCreateUser=true
  └─ 输出: AuthCode
  ↓
[步骤 3] 创建匿名客户端
  ↓
[步骤 4] 调用 GetStsToken
  ├─ 输入: AuthCode
  └─ 输出: SessionId, EndUserId, LoginToken
  ↓
[步骤 5] 调用 RefreshLoginToken
  ├─ 输入: ClientId, SessionId, EndUserId, LoginToken
  └─ 输出: 新的 LoginToken
  ↓
[步骤 6] 调用 ConsumerUserGetExtToken
  ├─ 输入: SessionId, LoginToken, ClientId
  └─ 输出: ImUserId, Token, ImApiEndpoint, ImWssEndpoint
  ↓
[步骤 7] (可选) 调用 DescribeWuyingSdkConfig
  └─ 说明: IM 端点已从步骤 6 获取，此 API 不再必需
  ↓
结束
```

## API 调用序列

| 步骤 | API | 客户端类型 | 签名方式 | 版本 |
|------|-----|-----------|---------|------|
| 1 | GetAuthCode | Client | AK/SK HMAC-SHA1 | 2021-02-18 |
| 2 | GetStsToken | AnonymousClient | 无签名 | 2021-02-20 |
| 3 | RefreshLoginToken | AnonymousClient | 无签名 | 2021-02-20 |
| 4 | ConsumerUserGetExtToken | AnonymousClient | 无签名 | 2021-02-20 |
| 5 | DescribeWuyingSdkConfig | AnonymousClient | 无签名 | 2020-10-02 |

## 关键代码段说明

### GetAuthCode 调用
```go
client := cloudapi.NewClient(endpoint, accessKeyID, accessKeySecret, 30*time.Second)
resp, err := client.GetAuthCode(ctx, &cloudapi.GetAuthCodeReq{
    EndUserId:      "fengyu",        // 终端用户 ID
    TokenType:      "LoginToken",    // 请求 LoginToken 类型
    AutoCreateUser: true,            // 用户不存在时自动创建
})
```
**说明**: 这是唯一需要 AK/SK 签名的 API，返回的 AuthCode 用于后续匿名 API 调用。

### GetStsToken 调用
```go
anonClient := cloudapi.NewAnonymousClient(endpoint, 30*time.Second)
stsResp, err := anonClient.GetStsToken(ctx, &cloudapi.GetStsTokenReq{
    AuthCode: resp.AuthModel.AuthCode,  // 使用上一步获取的 AuthCode
})
```
**说明**: 交换 AuthCode 获取 STS Token 和 LoginToken。

### ConsumerUserGetExtToken 调用
```go
extResp, err := anonClient.ConsumerUserGetExtToken(ctx, &cloudapi.ConsumerUserGetExtTokenReq{
    SessionId:  stsResp.StsTokenModel.SessionId,   // 从 GetStsToken 获取
    LoginToken: refreshResp.LoginToken,            // 从 RefreshLoginToken 获取
    ClientId:   "test-client",
})
```
**说明**: 获取 IM 系统的 Token 和端点信息，用于后续 IM SDK 初始化。

## 数据流

```
AuthCode (GetAuthCode)
  ↓
SessionId + LoginToken (GetStsToken)
  ↓
刷新后的 LoginToken (RefreshLoginToken)
  ↓
IM Token + IM 端点 (ConsumerUserGetExtToken)
```

## 伪代码

```
函数 main():
  // 1. 读取 AK/SK
  accessKeyID = 环境变量["ALIBABA_CLOUD_ACCESS_KEY_ID"]
  accessKeySecret = 环境变量["ALIBABA_CLOUD_ACCESS_KEY_SECRET"]
  
  // 2. 获取 AuthCode
  签名客户端 = 创建签名客户端(端点, accessKeyID, accessKeySecret)
  AuthCode响应 = 签名客户端.GetAuthCode(EndUserId="fengyu", TokenType="LoginToken", AutoCreateUser=true)
  AuthCode = AuthCode响应.AuthModel.AuthCode
  
  // 3. 获取 STS Token
  匿名客户端 = 创建匿名客户端(端点)
  STS响应 = 匿名客户端.GetStsToken(AuthCode=AuthCode)
  SessionId = STS响应.StsTokenModel.SessionId
  LoginToken = STS响应.StsTokenModel.LoginToken
  
  // 4. 刷新 LoginToken
  刷新响应 = 匿名客户端.RefreshLoginToken(
    ClientId="test-client",
    SessionId=SessionId,
    EndUserId=STS响应.StsTokenModel.EndUserId,
    LoginToken=LoginToken
  )
  
  // 5. 获取 IM Token
  IM响应 = 匿名客户端.ConsumerUserGetExtToken(
    SessionId=SessionId,
    LoginToken=刷新响应.LoginToken,
    ClientId="test-client"
  )
  
  打印("IM User ID: " + IM响应.TokenInfo.ImUserId)
  打印("IM Token: " + IM响应.TokenInfo.Token)
  打印("IM API 端点: " + IM响应.TokenInfo.ImApiEndpoint)
  打印("IM WS 端点: " + IM响应.TokenInfo.ImWssEndpoint)
```

## 输出示例

```
=== Step 1: GetAuthCode ===
RequestId: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
AuthCode:  abc123...
EndUserId: fengyu

=== Step 2: GetStsToken ===
SessionId:     xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
EndUserId:     fengyu
LoginToken:    eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...
ProfileRegion: cn-hangzhou

=== Step 3: RefreshLoginToken ===
LoginToken (refreshed): eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...

=== Step 4: ConsumerUserGetExtToken ===
ImUserId:      im_xxxxx
Token:         eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...
ExpireSeconds: 7200
ImApiEndpoint: xxxxxxx.im.aliyuncs.com
ImWssEndpoint: wss://xxxxxxx.im.aliyuncs.com/ws

=== Test Completed ===
```

## 注意事项

1. **AuthCode 一次性**: AuthCode 只能使用一次，使用后即失效
2. **Token 有效期**: LoginToken 默认有效期 2 小时，需要定期刷新
3. **IM 端点**: ConsumerUserGetExtToken 已返回 IM 端点，DescribeWuyingSdkConfig 不再是必需的
4. **错误处理**: 生产环境应该对每个 API 调用进行完整的错误处理
5. **安全**: AK/SK 不应硬编码在代码中，应使用环境变量或密钥管理服务

## 变体用法

### 只获取 AuthCode
```go
// 仅调用 GetAuthCode，获取 AuthCode 后停止
resp, _ := client.GetAuthCode(ctx, &cloudapi.GetAuthCodeReq{
    EndUserId:      "user123",
    TokenType:      "LoginToken",
    AutoCreateUser: true,
})
return resp.AuthModel.AuthCode
```

### 跳过 RefreshLoginToken
```go
// GetStsToken 后直接使用 LoginToken，不调用 RefreshLoginToken
// 注意: 这可能影响 Token 的有效期
stsResp, _ := anonClient.GetStsToken(ctx, &cloudapi.GetStsTokenReq{
    AuthCode: authCode,
})
// 直接使用 stsResp.StsTokenModel.LoginToken
```
