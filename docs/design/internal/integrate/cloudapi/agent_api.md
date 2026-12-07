# agent_api.go - Agent 相关 API

## 文件概述

本文件实现了与阿里云无影 AppStream Center Agent（智能体）管理相关的两个 API 方法：创建 Agent IM 群组和查询 Agent 实例列表。这两个 API 均通过匿名客户端调用 appstream-center 服务的 `2021-09-03` 版本。

**文件路径**: `wuying-sdk-go/internal/integrate/cloudapi/agent_api.go`

**所属包**: `cloudapi`

---

## API 方法

### 1. CreateAgentIMGroup

```go
func (c *AnonymousClient) CreateAgentIMGroup(ctx context.Context, req *CreateAgentIMGroupReq) (*CreateAgentIMGroupResp, error)
```

| 属性 | 值 |
|------|-----|
| **所属客户端** | `AnonymousClient` (匿名客户端) |
| **HTTP 方法** | `POST` |
| **API Action** | `CreateAgentIMGroup` |
| **API Version** | `2021-09-03` |
| **Content-Type** | `application/x-www-form-urlencoded` |

**输入参数** (`*CreateAgentIMGroupReq`):

| 字段名 | 类型 | 必填 | 映射到 API 参数 | 说明 |
|--------|------|------|-----------------|------|
| `LoginToken` | `string` | 是 | `LoginToken` | 登录令牌 |
| `SessionId` | `string` | 是 | `SessionId` | 会话 ID |
| `SessionToken` | `string` | 否 | `SessionToken` | 会话令牌 |
| `OwnerUserID` | `string` | 否 | `OwnerUserID` | 群主用户 ID |
| `RegionId` | `string` | 否 | `RegionId` | 区域 ID，默认 `cn-hangzhou` |
| `GroupInfo` | `string` | 否 | `GroupInfo` | 群组信息（JSON 字符串） |
| `MemberUserIDs` | `[]string` | 否 | `MemberUserIDs.1`, `MemberUserIDs.2`, ... | 群成员用户 ID 列表 |
| `AdminUserIDs` | `[]string` | 否 | `AdminUserIDs.1`, `AdminUserIDs.2`, ... | 群管理员用户 ID 列表 |
| `SendWelcomeMessage` | `bool` | 否 | `SendWelcomeMessage` | 是否发送欢迎消息（值为 `true` 时发送） |

**返回值**:

| 类型 | 说明 |
|------|------|
| `*CreateAgentIMGroupResp` | 响应包含 `RequestId` 和 `Data`（含 `GroupID`、`GroupName`、`CreateTime`） |
| `error` | `LoginToken` 或 `SessionId` 为空时返回参数校验错误；其他情况返回 `*model.APIError` 或 `*model.SDKError` |

**功能描述**: 创建一个用于 Agent 会话通信的 IM 群组。创建后可以添加成员和管理员，支持发送欢迎消息。

**前置条件**: 已通过认证流程获取有效的 `LoginToken` 和 `SessionId`。

**数组参数序列化规则**:
- `MemberUserIDs` 数组会被序列化为 `MemberUserIDs.1=user1&MemberUserIDs.2=user2&...`
- `AdminUserIDs` 数组会被序列化为 `AdminUserIDs.1=admin1&AdminUserIDs.2=admin2&...`
- 索引从 1 开始（非 0）

---

### 2. ListAgentInstances

```go
func (c *AnonymousClient) ListAgentInstances(ctx context.Context, req *ListAgentInstancesReq) (*ListAgentInstancesResp, error)
```

| 属性 | 值 |
|------|-----|
| **所属客户端** | `AnonymousClient` (匿名客户端) |
| **HTTP 方法** | `POST` |
| **API Action** | `ListAgentInstances` |
| **API Version** | `2021-09-03` |
| **Content-Type** | `application/x-www-form-urlencoded` |

**输入参数** (`*ListAgentInstancesReq`):

| 字段名 | 类型 | 必填 | 映射到 API 参数 | 说明 |
|--------|------|------|-----------------|------|
| `LoginToken` | `string` | 是 | `LoginToken` | 登录令牌 |
| `SessionId` | `string` | 是 | `SessionId` | 会话 ID |
| `LoginRegionId` | `string` | 否 | `LoginRegionId` | 登录区域 ID |
| `ClientId` | `string` | 否 | `ClientId` | 客户端标识符 |
| `ClientOS` | `string` | 否 | `ClientOS` | 客户端操作系统 |
| `ClientVersion` | `string` | 否 | `ClientVersion` | 客户端版本 |
| `ClientChannel` | `string` | 否 | `ClientChannel` | 客户端渠道 |
| `Uuid` | `string` | 否 | `Uuid` | 设备 UUID |
| `AgentInstanceName` | `string` | 否 | `AgentInstanceName` | Agent 实例名称（模糊匹配） |
| `AgentInstanceIdList` | `[]string` | 否 | `AgentInstanceIdList.1`, `AgentInstanceIdList.2`, ... | Agent 实例 ID 列表 |
| `AgentProviderList` | `[]string` | 否 | `AgentProviderList.1`, `AgentProviderList.2`, ... | Agent 提供商列表 |
| `OsTypeList` | `[]string` | 否 | `OsTypeList.1`, `OsTypeList.2`, ... | 操作系统类型列表 |
| `RuntimeTypeList` | `[]string` | 否 | `RuntimeTypeList.1`, `RuntimeTypeList.2`, ... | 运行时类型列表 |

**返回值**:

| 类型 | 说明 |
|------|------|
| `*ListAgentInstancesResp` | 响应包含 `RequestId`、`TotalCount` 和 `Data`（`AgentInstanceItem` 数组） |
| `error` | `LoginToken` 或 `SessionId` 为空时返回参数校验错误；其他情况返回 `*model.APIError` 或 `*model.SDKError` |

**功能描述**: 查询当前用户可用的 Agent 实例列表。支持按实例 ID、名称、提供商、操作系统类型和运行时类型进行过滤。

**前置条件**: 已通过认证流程获取有效的 `LoginToken` 和 `SessionId`。

**AgentInstanceItem 响应字段**:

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

---

## 数组参数序列化

两个 API 都使用了阿里云 POP API 标准的数组参数序列化方式：

```go
// 数组: []string{"user1", "user2", "user3"}
// 序列化为:
//   MemberUserIDs.1=user1
//   MemberUserIDs.2=user2
//   MemberUserIDs.3=user3
```

**实现伪代码**:

```go
// 序列化 MemberUserIDs
for i, id := range req.MemberUserIDs {
    params[fmt.Sprintf("MemberUserIDs.%d", i+1)] = id
}

// 序列化 AdminUserIDs
for i, id := range req.AdminUserIDs {
    params[fmt.Sprintf("AdminUserIDs.%d", i+1)] = id
}

// 序列化 AgentInstanceIdList
for i, id := range req.AgentInstanceIdList {
    params[fmt.Sprintf("AgentInstanceIdList.%d", i+1)] = id
}

// 序列化 AgentProviderList
for i, p := range req.AgentProviderList {
    params[fmt.Sprintf("AgentProviderList.%d", i+1)] = p
}

// 序列化 OsTypeList
for i, o := range req.OsTypeList {
    params[fmt.Sprintf("OsTypeList.%d", i+1)] = o
}

// 序列化 RuntimeTypeList
for i, r := range req.RuntimeTypeList {
    params[fmt.Sprintf("RuntimeTypeList.%d", i+1)] = r
}
```

---

## 伪代码示例

### 创建 Agent IM 群组

```go
// 前提: 已通过认证获取 LoginToken 和 SessionId
anonClient := cloudapi.NewAnonymousClient(endpoint, 30*time.Second)

ctx := context.Background()

// 创建群组请求
createGroupReq := &cloudapi.CreateAgentIMGroupReq{
    LoginToken:         loginToken,
    SessionId:          sessionID,
    OwnerUserID:        "user_12345",
    RegionId:           "cn-hangzhou",     // 可选，默认为 cn-hangzhou
    MemberUserIDs:      []string{"agent_001", "agent_002"},
    AdminUserIDs:       []string{"admin_001"},
    SendWelcomeMessage: true,
    GroupInfo:          `{"name":"Agent Group","description":"Auto created"}`,
}

// 调用 API
groupResp, err := anonClient.CreateAgentIMGroup(ctx, createGroupReq)
if err != nil {
    log.Fatalf("CreateAgentIMGroup failed: %v", err)
}

fmt.Printf("GroupID: %s\n", groupResp.Data.GroupID)
fmt.Printf("GroupName: %s\n", groupResp.Data.GroupName)
fmt.Printf("CreateTime: %s\n", groupResp.Data.CreateTime)
```

### 查询 Agent 实例列表

```go
// 前提: 已通过认证获取 LoginToken 和 SessionId
anonClient := cloudapi.NewAnonymousClient(endpoint, 30*time.Second)

ctx := context.Background()

// 查询所有 Agent 实例
listReq := &cloudapi.ListAgentInstancesReq{
    LoginToken: loginToken,
    SessionId:  sessionID,
}

listResp, err := anonClient.ListAgentInstances(ctx, listReq)
if err != nil {
    log.Fatalf("ListAgentInstances failed: %v", err)
}

fmt.Printf("Total Agent Instances: %d\n", listResp.TotalCount)
for _, item := range listResp.Data {
    fmt.Printf("  - Name: %s, ID: %s, Status: %s\n",
        item.AgentInstanceName,
        item.AgentInstanceId,
        item.AgentInstanceStatus,
    )
    fmt.Printf("    Provider: %s, RuntimeType: %s, OsType: %s\n",
        item.AgentProvider,
        item.RuntimeType,
        item.OsType,
    )
    fmt.Printf("    RegionId: %s, AgentImId: %s\n",
        item.RegionId,
        item.AgentImId,
    )
}
```

### 带过滤条件查询 Agent 实例

```go
// 按多个条件过滤
listReq := &cloudapi.ListAgentInstancesReq{
    LoginToken:          loginToken,
    SessionId:           sessionID,
    AgentInstanceName:   "my-agent",       // 模糊匹配名称
    AgentInstanceIdList: []string{"agent-001", "agent-002"},  // 指定实例 ID
    AgentProviderList:   []string{"provider-a", "provider-b"}, // 指定提供商
    OsTypeList:          []string{"linux", "windows"},         // 操作系统类型
    RuntimeTypeList:     []string{"ecs"},                      // 运行时类型
    ClientId:            "my_wuying_app",
    ClientOS:            "macOS",
    ClientVersion:       "1.0.0",
}

listResp, err := anonClient.ListAgentInstances(ctx, listReq)
// 返回同时满足所有过滤条件的 Agent 实例
```

---

## 错误处理

### 参数校验

```go
// CreateAgentIMGroup 参数校验
_, err := anonClient.CreateAgentIMGroup(ctx, &cloudapi.CreateAgentIMGroupReq{
    LoginToken: "",  // 空的 LoginToken
    SessionId:  sessionID,
})
// 错误: "appstream: CreateAgentIMGroup: LoginToken is required"

_, err = anonClient.CreateAgentIMGroup(ctx, &cloudapi.CreateAgentIMGroupReq{
    LoginToken: loginToken,
    SessionId:  "",    // 空的 SessionId
})
// 错误: "appstream: CreateAgentIMGroup: SessionId is required"

// ListAgentInstances 参数校验
_, err := anonClient.ListAgentInstances(ctx, &cloudapi.ListAgentInstancesReq{
    LoginToken: "",
    SessionId:  sessionID,
})
// 错误: "appstream: ListAgentInstances: LoginToken is required"
```

### API 错误处理

```go
groupResp, err := anonClient.CreateAgentIMGroup(ctx, req)
if err != nil {
    var apiErr *model.APIError
    if errors.As(err, &apiErr) {
        // API 业务错误处理
        log.Printf("API Error: %s - %s (RequestId: %s)",
            apiErr.Code, apiErr.Message, apiErr.RequestID)
    } else {
        // 网络错误或 SDK 内部错误
        log.Printf("Request Error: %v", err)
    }
}
```

---

## 注意事项

1. **API 版本**: 两个 Agent API 都使用 `2021-09-03` 版本，与认证 API 的 `2021-02-18` 和 `2021-02-20` 版本不同。

2. **RegionId 默认值**: `CreateAgentIMGroup` 中，如果 `RegionId` 为空，自动使用 `cn-hangzhou` 作为默认值。

3. **数组索引从 1 开始**: 阿里云 POP API 的数组参数索引从 1 开始（非 0），如 `MemberUserIDs.1` 而非 `MemberUserIDs.0`。

4. **GroupInfo JSON 格式**: `GroupInfo` 字段是 JSON 字符串，需要在调用前手动序列化为 JSON 格式。

5. **欢迎消息**: `SendWelcomeMessage` 设为 `true` 时，服务端会在群组创建后自动发送一条欢迎消息。

6. **空数组处理**: 如果 `MemberUserIDs` 或 `AdminUserIDs` 为 nil 或空数组，不会在请求参数中添加对应的字段。

7. **多条件过滤**: `ListAgentInstances` 的多个列表过滤条件（`AgentInstanceIdList`、`AgentProviderList`、`OsTypeList`、`RuntimeTypeList`）是 AND 关系，即必须同时满足所有条件。

8. **认证依赖**: Agent API 依赖认证流程获取的 `LoginToken` 和 `SessionId`，必须先完成认证流程才能调用。

9. **RuntimeTypeList 硬编码**: SDK Router 层调用 `ListAgentInstances` 时固定传入 `RuntimeTypeList: ["CloudDesktop"]`，仅查询 CloudDesktop 类型的 Agent 实例。该参数由 Router 层硬编码，不暴露给 Manager/用户层。
