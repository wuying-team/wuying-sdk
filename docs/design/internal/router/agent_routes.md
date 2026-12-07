# AgentRoutes 逻辑文档

## 文件概述

`agent_routes.go` 实现了与 Agent（智能体）相关的路由方法，包括获取 Agent 列表和查询 Agent 状态。这些方法通过 `CapabilityRouter` 的方法集提供，根据认证类型将请求分发到对应的后端 API（如阿里云 CloudAPI）。当前仅支持 `AuthTypeAuthCode` 认证类型。

**文件路径**: `internal/router/agent_routes.go`

## 依赖导入

```go
import (
    "context"
    "fmt"

    internalauth "github.com/aliyun/wuying-sdk-go/internal/auth"
    "github.com/aliyun/wuying-sdk-go/internal/integrate/cloudapi"
    "github.com/aliyun/wuying-sdk-go/model"
)
```

## 方法签名和说明

### GetAgentList

```go
func (r *CapabilityRouter) GetAgentList(ctx context.Context, pageNum, pageSize int) ([]*model.Agent, int, error)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `ctx context.Context` — 请求上下文<br>`pageNum int` — 页码（当前未使用，API 默认获取全部）<br>`pageSize int` — 每页大小（当前未使用，API 默认获取全部） |
| **返回值** | `[]*model.Agent` — Agent 列表<br>`int` — Agent 总数<br>`error` — 错误信息 |
| **功能描述** | 获取可用 Agent 实例列表。通过 AuthCode 凭证调用 `ListAgentInstances` API，将响应数据转换为 SDK 的 `model.Agent` 结构 |

#### 处理流程

1. 从容器获取凭证并确定认证类型
2. 通过 `AuthChecker` 检查 `CapGetAgentList` 权限
3. 如果是 `AuthTypeAuthCode`：
   - 类型断言获取 `AuthCodeCredential`
   - 调用 `AppstreamClient().ListAgentInstances()`
   - 将 API 响应字段映射到 `model.Agent` 结构
4. 其他认证类型返回 `errNotImplemented`

#### Agent 状态映射（mapAgentStatus）

将 API 返回的 `agentInstanceStatus` 字符串映射为 `AgentStatus` 枚举值：

| API agentInstanceStatus | AgentStatus 枚举 | 说明 |
|------------------------|-----------------|------|
| `Running` | `Ready` | Agent 已就绪 |
| `Building` / `Creating` / `Starting` | `Building` | Agent 构建/启动中 |
| `Error` / `Failed` | `Error` | Agent 错误或失败 |
| 其他 | `Unknown` | 未知状态 |

#### onlineStatus 初始化

GetAgentList 返回的每个 Agent 会基于 `agentInstanceStatus` 初始化 `onlineStatus` 字段：

- `agentInstanceStatus === "Running"` → `OnlineStatus = Online`
- 其他 → `OnlineStatus = Offline`
- 此值作为 OpenIM 实时在线状态的**兜底默认值**，后续可被 OpenIM 的 `SubscribeUsersStatus` 更新覆盖

#### 字段映射

| API 响应字段 | model.Agent 字段 | 说明 |
|--------------|------------------|------|
| `AgentInstanceId` | `ID` | Agent 实例唯一标识 |

---

### EnrichAgentStatus ⭐ 新增（2026-04-18）

```go
func (r *AgentRoutes) EnrichAgentStatus(ctx context.Context, agents []*model.Agent) []*model.Agent
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `ctx context.Context` — 请求上下文<br>`agents []*model.Agent` — 需要 enrich 状态的 Agent 列表 |
| **返回值** | `[]*model.Agent` — 带有状态信息的 Agent 列表（如果 OpenIM 不可用，返回原始列表） |
| **功能描述** | 通过 OpenIM 订阅并获取 Agent 的在线状态，更新每个 Agent 的 `Status` 字段 |

#### 处理流程

1. 检查 Agent 列表是否为空
2. 通过 `OpenIMRoutes.InitOpenIMClient()` 初始化 OpenIM 客户端（包含权限检查）
3. 提取所有 Agent 的 `IMID`
4. 调用 `imClient.SubscribeUsersStatus(ctx, imIDs)` 订阅状态
5. 解析返回的状态列表 JSON
6. 构建 `imID → AgentStatus` 映射
7. 更新每个 Agent 的 `Status` 字段

#### 架构设计

**调用链路**:
```
AgentRoutes.EnrichAgentStatus()
  → OpenIMRoutes.EnrichAgentStatus()
    → OpenIMRoutes.InitOpenIMClient()  // 权限检查 CapSendMessage
      → imClient.SubscribeUsersStatus()
```

**优雅降级**:
- 如果 OpenIM 客户端不可用，返回原始 agents
- 如果 `SubscribeUsersStatus` API 返回错误（如 404），返回原始 agents
- 状态解析失败时，返回原始 agents
- 所有降级情况都记录 debug/info 日志

#### 状态值映射

| OpenIM 返回值 | AgentStatus 常量 | 说明 |
|---------------|------------------|------|
| `status: 0` | `AgentStatusOffline` | 离线 |
| `status: 1` | `AgentStatusOnline` | 在线 |

#### 参考实现

- 参考 eds-jvs-fe 项目中的 `subscribeUsersStatus` 实现
- 一次调用完成订阅和状态获取，无需额外调用 `GetSubscribeUsersStatus`
| `AgentInstanceName` | `Name` | Agent 名称 |
| `AgentProvider` | `Type` | Agent 提供方 |
| `AgentPlatform` | `AgentPlatform` | Agent 运行平台类型（ENTERPRISE / JVS / ENTERPRISE_JVS） |
| `AvatarUrl` | `AvatarUrl` | 头像 URL |
| `Description` | `Description` | Agent 描述 |
| `RuntimeId` | `RuntimeID` | 运行时 ID |
| `RuntimeType` | `RuntimeType` | 运行时类型 |
| `RegionId` | `RegionID` | 区域 ID |
| `OsType` | `OsType` | 操作系统类型 |
| `AgentImId` | `IMID` | IM 标识（用于会话创建） |
| `SimplePersonaType` | `SimplePersonaType` | 简单人格类型 |
| `SimpleModelType` | `SimpleModelType` | 简单模型类型 |
| `agentInstanceStatus` | `Status`（经 mapAgentStatus 映射） | Agent 状态枚举 |
| `agentInstanceStatus` | `OnlineStatus`（经条件判断） | 在线状态兜底值 |

### GetAgentStatus

```go
func (r *CapabilityRouter) GetAgentStatus(ctx context.Context, agentID string) (*model.Agent, error)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `ctx context.Context` — 请求上下文<br>`agentID string` — Agent 唯一标识 |
| **返回值** | `*model.Agent` — Agent 信息（当前为 nil）<br>`error` — 错误信息 |
| **功能描述** | 查询指定 Agent 的状态。**当前版本未实现**，仅进行权限检查后返回 `errNotImplemented` |

## 权限检查流程

```
GetAgentList 请求
    -> credential = r.container.Credential()
    -> authType = credential.Type()
    -> r.authChecker.Check(CapGetAgentList, authType)
        -> 检查 permissionMatrix["GetAgentList"]
        -> 允许: [AuthTypeAuthCode]
            -> authType == AuthTypeAuthCode -> 通过
            -> authType != AuthTypeAuthCode -> 拒绝
    -> 通过后执行 AuthCode 特定逻辑
```

```
GetAgentStatus 请求
    -> authType = r.container.Credential().Type()
    -> r.authChecker.Check(CapGetAgentStatus, authType)
        -> 检查 permissionMatrix["GetAgentStatus"]
        -> 允许: [AuthTypeAuthCode]
    -> 通过后返回 errNotImplemented（未实现）
```

## 伪代码

```
METHOD GetAgentList(ctx, pageNum, pageSize) -> (agents, totalCount, error):
    // 1. 获取认证信息
    credential = container.Credential()
    authType = credential.Type()

    // 2. 权限检查
    err = authChecker.Check(CapGetAgentList, authType)
    IF err != nil:
        RETURN nil, 0, err

    // 3. 根据认证类型分发
    IF authType == AuthTypeAuthCode:
        // 3.1 类型断言
        authCodeCred = credential AS AuthCodeCredential
        IF authCodeCred == nil:
            RETURN nil, 0, "credential type mismatch"

        // 3.2 构建 API 请求
        req = NEW ListAgentInstancesReq{
            LoginToken:      authCodeCred.LoginToken(),
            SessionId:       authCodeCred.SessionID(),
            LoginRegionId:   "",           // 默认 cn-hangzhou
            ClientId:        container.Config().ClientID(),
            RuntimeTypeList: ["CloudDesktop"],  // 硬编码，只查询 CloudDesktop 类型
        }

        // 3.3 调用 CloudAPI
        resp, err = container.AppstreamClient().ListAgentInstances(ctx, req)
        IF err != nil:
            RETURN nil, 0, err

        // 3.4 转换响应数据
        agents = MAKE([]*Agent, len(resp.Data))
        FOR i, a IN resp.Data:
            agents[i] = NEW Agent{
                ID:                a.AgentInstanceId,
                Name:              a.AgentInstanceName,
                Type:              a.AgentProvider,
                AvatarUrl:         a.AvatarUrl,
                Description:       a.Description,
                RuntimeID:         a.RuntimeId,
                RuntimeType:       a.RuntimeType,
                RegionID:          a.RegionId,
                OsType:            a.OsType,
                IMID:              a.AgentImId,
                SimplePersonaType: a.SimplePersonaType,
                SimpleModelType:   a.SimpleModelType,
                Status:            mapAgentStatus(a.AgentInstanceStatus),
                OnlineStatus:      IF a.AgentInstanceStatus == "Running" THEN Online ELSE Offline,
            }

        RETURN agents, resp.TotalCount, nil

    // 4. 不支持的认证类型
    RETURN nil, 0, errNotImplemented


METHOD GetAgentStatus(ctx, agentID) -> (agent, error):
    // 1. 权限检查
    authType = container.Credential().Type()
    err = authChecker.Check(CapGetAgentStatus, authType)
    IF err != nil:
        RETURN nil, err

    // 2. 当前未实现
    RETURN nil, errNotImplemented
```

## 注意事项

1. **分页参数**: `pageNum` 和 `pageSize` 参数在当前实现中未传递给底层 API，API 默认返回全部数据。后续版本可能需要支持分页
2. **类型安全**: AuthCodeCredential 使用类型断言进行安全检查，不匹配时返回明确的错误信息
3. **区域默认值**: `LoginRegionId` 传空字符串时，API 默认使用 `cn-hangzhou`
4. **IMID 重要性**: `Agent.IMID` 字段在后续创建会话时必需，如果为空会导致 `CreateSession` 失败
5. **扩展性**: `GetAgentStatus` 方法预留了接口但尚未实现，后续可添加 Agent 状态查询逻辑
6. **RuntimeTypeList 硬编码**: Router 层固定传入 `RuntimeTypeList: ["CloudDesktop"]`，仅查询 CloudDesktop 类型的 Agent 实例，该参数不暴露给 Manager/用户层

---
