# types.go - 请求/响应类型定义

## 文件概述

本文件定义了 `cloudapi` 包中所有 API 的请求和响应结构体类型。这些类型用于与阿里云无影（Wuying）AppStream Center 的 CloudAPI 进行交互，涵盖认证、配置查询和 Agent 管理三大类 API 的数据模型。

**文件路径**: `wuying-sdk-go/internal/integrate/cloudapi/types.go`

**所属包**: `cloudapi`

---

## 类型定义

### 1. 认证相关类型

#### 1.1 GetAuthCodeReq

获取授权码（AuthCode）的请求参数。用于通过 AK/SK 凭证为指定终端用户生成授权码。

| 字段名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| `EndUserId` | `string` | 是 | 终端用户 ID，用于生成授权码 |
| `ExternalUserId` | `string` | 否 | 外部用户标识符（可选） |
| `Policy` | `string` | 否 | 授权策略（JSON 字符串格式，可选） |
| `AutoCreateUser` | `bool` | 否 | 是否自动创建不存在的用户 |
| `TokenType` | `string` | 否 | 返回的令牌类型，设置为 `"LoginToken"` 可在 GetStsToken 中获取 LoginToken |

#### 1.2 GetAuthCodeResp

获取授权码 API 的响应。

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `RequestId` | `string` | 请求唯一标识 |
| `AuthModel` | `*AuthModel` | 授权码信息模型 |

#### 1.3 AuthModel

授权码信息模型，包含生成的授权码详情。

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `AuthCode` | `string` | 授权码字符串 |
| `EndUserId` | `string` | 终端用户 ID |
| `ExpireTime` | `string` | 授权码过期时间 |

#### 1.4 GetStsTokenReq

获取 STS 令牌（StsToken）的请求参数。用于通过 AuthCode 换取临时安全令牌和登录令牌。

| 字段名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| `AuthCode` | `string` | 是 | 从 GetAuthCode 获取的授权码 |
| `ClientId` | `string` | 否 | 客户端标识符 |
| `ClientOS` | `string` | 否 | 客户端操作系统标识 |
| `ClientVersion` | `string` | 否 | 客户端版本号 |
| `ClientIp` | `string` | 否 | 客户端 IP 地址 |
| `Uuid` | `string` | 否 | 设备 UUID |

#### 1.5 GetStsTokenResp

获取 STS 令牌 API 的响应。

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `RequestId` | `string` | 请求唯一标识 |
| `StsTokenModel` | `*StsTokenModel` | STS 令牌和登录信息模型 |

#### 1.6 StsTokenModel

STS 令牌和登录信息模型。

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `SessionId` | `string` | 会话 ID |
| `StsToken` | `string` | STS 安全令牌 |
| `TenantId` | `int64` | 租户 ID |
| `LoginToken` | `string` | 登录令牌 |
| `EndUserId` | `string` | 终端用户 ID |
| `ProfileRegion` | `string` | 用户档案区域 |

#### 1.7 RefreshLoginTokenReq

刷新登录令牌的请求参数。

| 字段名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| `ClientId` | `string` | 是 | 客户端标识符 |
| `SessionId` | `string` | 是 | 从 GetStsToken 获取的会话 ID |
| `EndUserId` | `string` | 是 | 从 GetStsToken 获取的终端用户 ID |
| `LoginToken` | `string` | 是 | 从 GetStsToken 获取的登录令牌 |
| `OfficeSiteId` | `string` | 否 | 办公站点 ID |
| `LoginIdentifier` | `string` | 否 | 登录标识符 |
| `ClientType` | `string` | 否 | 客户端类型 |
| `Uuid` | `string` | 否 | 设备 UUID |
| `ProfileRegion` | `string` | 否 | 用户档案区域 |

#### 1.8 RefreshLoginTokenResp

刷新登录令牌 API 的响应。

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `RequestId` | `string` | 请求唯一标识 |
| `LoginToken` | `string` | 刷新后的登录令牌 |

#### 1.9 ConsumerUserGetExtTokenReq

获取 IM 扩展令牌的请求参数。

| 字段名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| `SessionId` | `string` | 是 | 从 GetStsToken 获取的会话 ID |
| `LoginToken` | `string` | 是 | 从 GetStsToken 或 RefreshLoginToken 获取的登录令牌 |
| `Uuid` | `string` | 否 | 设备 UUID |
| `ClientId` | `string` | 否 | 客户端标识符 |
| `ClientType` | `string` | 否 | 客户端类型 |
| `PlatformId` | `int32` | 否 | 平台 ID |

#### 1.10 TokenInfo

IM 令牌和端点信息。

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `Token` | `string` | IM 访问令牌 |
| `ExpireSeconds` | `int64` | 令牌有效期（秒） |
| `ImApiEndpoint` | `string` | IM API 端点地址 |
| `ImWssEndpoint` | `string` | IM WebSocket 端点地址 |
| `ImUserId` | `string` | IM 用户 ID |

#### 1.11 ConsumerUserGetExtTokenResp

获取 IM 扩展令牌 API 的响应。

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `RequestId` | `string` | 请求唯一标识 |
| `TokenInfo` | `*TokenInfo` | IM 令牌和端点信息 |

---

### 2. 配置相关类型

#### 2.1 DescribeWuyingSdkConfigReq

查询无影 SDK 配置的请求参数。用于动态获取 IM 服务器的 HTTP 和 WebSocket 地址。

| 字段名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| `ClientId` | `string` | 是 | 客户端标识符 |
| `SessionId` | `string` | 否 | 从 GetStsToken 获取的会话 ID |
| `LoginToken` | `string` | 是 | 从 GetStsToken 或 RefreshLoginToken 获取的登录令牌 |
| `ClientType` | `string` | 否 | 客户端类型 |
| `ClientVersion` | `string` | 否 | 客户端版本号 |
| `Uuid` | `string` | 否 | 设备 UUID |
| `AppStreamType` | `string` | 否 | 应用流类型 |

#### 2.2 DescribeWuyingSdkConfigResp

查询无影 SDK 配置 API 的响应。

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `RequestId` | `string` | 请求唯一标识 |
| `Data` | `*WuyingSdkConfigData` | SDK 配置数据 |

#### 2.3 WuyingSdkConfigData

无影 SDK 配置数据，包含 IM 服务器端点配置。

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `ImServerHttpPoint` | `string` | IM 服务器 HTTP API 端点 |
| `ImServerWssPoint` | `string` | IM 服务器 WebSocket 端点 |

---

### 3. Agent 相关类型

#### 3.1 ListAgentInstancesReq

查询 Agent 实例列表的请求参数。调用 appstream-center 服务的 `2021-09-03` 版本 API。

| 字段名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| `LoginToken` | `string` | 是 | 登录令牌 |
| `SessionId` | `string` | 是 | 会话 ID |
| `LoginRegionId` | `string` | 否 | 登录区域 ID |
| `ClientId` | `string` | 否 | 客户端标识符 |
| `ClientOS` | `string` | 否 | 客户端操作系统 |
| `ClientVersion` | `string` | 否 | 客户端版本 |
| `ClientChannel` | `string` | 否 | 客户端渠道 |
| `Uuid` | `string` | 否 | 设备 UUID |
| `AgentInstanceIdList` | `[]string` | 否 | Agent 实例 ID 列表（过滤条件） |
| `AgentInstanceName` | `string` | 否 | Agent 实例名称（模糊匹配） |
| `AgentProviderList` | `[]string` | 否 | Agent 提供商列表 |
| `OsTypeList` | `[]string` | 否 | 操作系统类型列表 |
| `RuntimeTypeList` | `[]string` | 否 | 运行时类型列表 |

#### 3.2 ListAgentInstancesResp

查询 Agent 实例列表 API 的响应。

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `RequestId` | `string` | 请求唯一标识 |
| `TotalCount` | `int` | 总记录数 |
| `Data` | `[]AgentInstanceItem` | Agent 实例列表 |

#### 3.3 AgentInstanceItem

单个 Agent 实例的信息。

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `AliUid` | `int64` | 阿里云用户 ID |
| `AgentInstanceId` | `string` | Agent 实例 ID |
| `AgentProvider` | `string` | Agent 提供商 |
| `AgentInstanceName` | `string` | Agent 实例名称 |
| `AgentInstanceStatus` | `string` | Agent 实例状态 |
| `AvatarUrl` | `string` | 头像 URL |
| `Description` | `string` | 描述信息 |
| `RuntimeId` | `string` | 运行时 ID |
| `RuntimeType` | `string` | 运行时类型 |
| `RegionId` | `string` | 区域 ID |
| `OsType` | `string` | 操作系统类型 |
| `AgentImId` | `string` | Agent IM ID |
| `SimplePersonaType` | `string` | 简单角色类型 |
| `SimpleModelType` | `string` | 简单模型类型 |

#### 3.4 CreateAgentIMGroupReq

创建 Agent IM 群组的请求参数。调用 appstream-center 服务的 `2021-09-03` 版本 API（匿名调用）。

| 字段名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| `MemberUserIDs` | `[]string` | 否 | 群成员用户 ID 列表 |
| `AdminUserIDs` | `[]string` | 否 | 群管理员用户 ID 列表 |
| `OwnerUserID` | `string` | 否 | 群主用户 ID |
| `GroupInfo` | `string` | 否 | 群组信息（JSON 字符串） |
| `RegionId` | `string` | 否 | 区域 ID，默认 `cn-hangzhou` |
| `SessionToken` | `string` | 否 | 会话令牌 |
| `SessionId` | `string` | 是 | 会话 ID |
| `LoginToken` | `string` | 是 | 登录令牌 |
| `SendWelcomeMessage` | `bool` | 否 | 创建后是否发送欢迎消息 |

#### 3.5 CreateAgentIMGroupResp

创建 Agent IM 群组 API 的响应。

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `RequestId` | `string` | 请求唯一标识 |
| `Data` | `*AgentIMGroupData` | 创建的 IM 群组信息 |

#### 3.6 AgentIMGroupData

IM 群组信息。

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `GroupID` | `string` | 群组 ID |
| `GroupName` | `string` | 群组名称 |
| `CreateTime` | `string` | 创建时间 |

---

## 伪代码示例

### 使用认证类型发起完整认证流程

```go
// 步骤 1: 构建获取 AuthCode 的请求
authCodeReq := &cloudapi.GetAuthCodeReq{
    EndUserId:      "user_12345",
    AutoCreateUser: true,
    TokenType:      "LoginToken",
}

// 步骤 2: 调用 GetAuthCode 获取 AuthCode
authCodeResp, err := client.GetAuthCode(ctx, authCodeReq)
authCode := authCodeResp.AuthModel.AuthCode

// 步骤 3: 使用 AuthCode 换取 STS Token
stsTokenReq := &cloudapi.GetStsTokenReq{
    AuthCode:      authCode,
    ClientId:      "my_client",
    ClientOS:      "macOS",
    ClientVersion: "1.0.0",
}
stsTokenResp, err := anonClient.GetStsToken(ctx, stsTokenReq)

// 步骤 4: 获取 IM Token
imTokenReq := &cloudapi.ConsumerUserGetExtTokenReq{
    SessionId:  stsTokenResp.StsTokenModel.SessionId,
    LoginToken: stsTokenResp.StsTokenModel.LoginToken,
}
imTokenResp, err := anonClient.ConsumerUserGetExtToken(ctx, imTokenReq)
```

### 使用 Agent 类型查询实例列表

```go
listReq := &cloudapi.ListAgentInstancesReq{
    LoginToken:        loginToken,
    SessionId:         sessionId,
    AgentInstanceName: "my-agent",
    RuntimeTypeList:   []string{"ecs", "ecd"},
}

resp, err := anonClient.ListAgentInstances(ctx, listReq)
for _, item := range resp.Data {
    fmt.Printf("Agent: %s, Status: %s\n", item.AgentInstanceName, item.AgentInstanceStatus)
}
```

---

## 注意事项

1. **API 版本差异**: 认证类 API 使用 `2021-02-18`（GetAuthCode）和 `2021-02-20`（GetStsToken 等）版本；Agent 类 API 使用 `2021-09-03` 版本；配置类 API 使用 `2020-10-02` 版本。
2. **指针类型字段**: 响应体中的嵌套模型（如 `AuthModel`、`StsTokenModel`、`TokenInfo` 等）均为指针类型，使用时需先判空。
3. **JSON 标签**: 所有响应类型都带有 `json` 标签，与阿里云 API 返回的 JSON 字段名一致。
4. **数组参数序列化**: 对于 `[]string` 类型的请求字段（如 `AgentInstanceIdList`），在 API 调用时会序列化为 `FieldName.1`、`FieldName.2` 的格式。
5. **RegionId 默认值**: `CreateAgentIMGroupReq` 的 `RegionId` 若为空，默认使用 `cn-hangzhou`。
