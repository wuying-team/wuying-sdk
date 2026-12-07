# model/agent.go - Agent 数据模型

## 文件概述
定义无影 Agent 实例的数据模型，包含 Agent 的基本信息和运行时元数据。

## 类型定义

### AgentPlatform 枚举

表示 Agent 运行平台类型。来源于 `ListAgentInstances` POP API 返回的 `AgentPlatform` 字段。

```
枚举 AgentPlatform {
  ENTERPRISE     = "ENTERPRISE"      // 企业版
  ENTERPRISE_JVS = "ENTERPRISE_JVS"  // 企业 JVS（云桌面）版
}
```

| 枚举值 | 字符串值 | 说明 |
|--------|----------|------|
| ENTERPRISE | `"ENTERPRISE"` | 企业版 Agent，运行在企业租户的标准平台 |
| ENTERPRISE_JVS | `"ENTERPRISE_JVS"` | 企业 JVS 版 Agent，运行在 JVS（云桌面）平台 |

**对应源码**：
- Go：`model.AgentPlatform`（常量 `AgentPlatformEnterprise` / `AgentPlatformEnterpriseJVS`）
- Node.js：`enum AgentPlatform { ENTERPRISE, ENTERPRISE_JVS }`

**典型场景**：用作 `GetAgentListRequest.AgentPlatform`、`ListAgentAuthedSkillsRequest.AgentPlatform`、`GetModelConfigRequest.AgentPlatform` 等请求参数过滤条件，或读取 `Agent.AgentPlatform` 字段判断 Agent 平台来源。

---

### RuntimeResourceInfo 结构体

Agent 关联的运行时资源（桌面/云资源）信息。仅在通过 `ListAgentInstances` POP API 返回 Agent 实例时填充。

```
数据结构 RuntimeResourceInfo {
  ResourceId      : string  // 运行资源 ID（桌面 ID）
  ResourceStatus  : string  // 资源状态
  ResourceName    : string  // 资源名称
  LocalDeviceName : string  // 本地设备名
}
```

| 字段名 | 类型 | JSON 标签 | 说明 |
|--------|------|----------|------|
| ResourceId | string | resource_id | 运行资源 ID，通常是桌面 ID（如 `ecd-xxxxxxxx`） |
| ResourceStatus | string | resource_status | 资源状态（如 `Running`、`Stopped` 等，由后端定义） |
| ResourceName | string | resource_name | 资源名称（用户可见的桌面/资源名称） |
| LocalDeviceName | string | local_device_name | 本地设备名 |

**对应源码**：
- Go：`model.RuntimeResourceInfo`
- Node.js：`interface RuntimeResourceInfo`

**使用场景**：在拿到 Agent 后，可通过 `agent.RuntimeResourceInfo.ResourceId` 传入 `ApproveFotaUpdate` 等接口，无需额外查询桌面 ID。

---

### AgentFotaUpdate 结构体

Agent 可用的 FOTA 升级信息，仅在 `GetAgentListRequest.QueryFotaUpdate=true`（Go）/ `listAgents({ queryFotaUpdate: true })`（Node.js）时填充。

```
数据结构 AgentFotaUpdate {
  NewFotaVersion     : string  // 可升级的目标 FOTA 版本
  CurrentFotaVersion : string  // 当前 FOTA 版本
}
```

| 字段名 | 类型 | JSON 标签 | 说明 |
|--------|------|----------|------|
| NewFotaVersion / newFotaVersion | string | new_fota_version | 可升级的目标 FOTA 版本（来自 POP DescribeDesktops 的 NewDcdVersion） |
| CurrentFotaVersion / currentFotaVersion | string | current_fota_version | 当前 FOTA 版本（来自 POP DescribeDesktops 的 CurrentAppVersion） |

**对应源码**：
- Go：`model.AgentFotaUpdate`
- Node.js：`interface AgentFotaUpdate`

**核心判断逻辑**：当 `NewFotaVersion` 不为空时，表示该 Agent 存在可用的 FOTA 升级。可配合 `agent.RuntimeResourceInfo.ResourceId` 调用 `ApproveFotaUpdate` 执行升级。

---

### Agent 结构体
```
数据结构 Agent {
  // 基础字段
  ID: string           // Agent 唯一标识符
  Name: string         // Agent 名称
  Type: string         // Agent 类型
  SessionID: string    // 关联的会话 ID（可选）
  Metadata: map[string]string  // 扩展元数据（可选）
  CreatedAt: time.Time // 创建时间

  // 从 ListAgentInstances POP API 填充的字段
  AvatarUrl: string         // 头像 URL
  Description: string       // 描述信息
  RuntimeID: string         // 运行时 ID
  RuntimeType: string       // 运行时类型
  RegionID: string          // 区域 ID
  OsType: string           // 操作系统类型
  IMID: string             // 即时通讯 ID
  SimplePersonaType: string // 简单人格类型
  SimpleModelType: string   // 简单模型类型
  AgentPlatform: string     // Agent 运行平台类型（ENTERPRISE / ENTERPRISE_JVS）
  RuntimeResourceInfo: *RuntimeResourceInfo  // 运行时资源信息（桌面/资源）

  // FOTA 升级信息（仅在 QueryFotaUpdate=true 时填充）
  FotaUpdate: *AgentFotaUpdate  // FOTA 升级信息

  // OpenIM 在线状态字段（2026-04-18 新增）
  Status: AgentStatus      // 在线状态（online/offline）
  OnlineStatus: AgentOnlineStatus  // Node.js 版本使用，语义化在线状态
}
```

## 字段说明

| 字段名 | 类型 | JSON标签 | 必填 | 说明 |
|--------|------|----------|------|------|
| ID | string | id | 是 | Agent 唯一标识 |
| Name | string | name | 是 | Agent 显示名称 |
| Type | string | type | 是 | Agent 类型标识 |
| SessionID | string | session_id | 否 | 关联会话 ID |
| Metadata | map[string]string | metadata | 否 | 扩展元数据键值对 |
| CreatedAt | time.Time | created_at | 是 | 创建时间戳 |
| AvatarUrl | string | avatar_url | 否 | 头像图片 URL |
| Description | string | description | 否 | Agent 功能描述 |
| RuntimeID | string | runtime_id | 否 | 运行时实例 ID |
| RuntimeType | string | runtime_type | 否 | 运行时类型（如 ecs, container） |
| RegionID | string | region_id | 否 | 部署区域 |
| OsType | string | os_type | 否 | 操作系统类型 |
| IMID | string | im_id | 否 | 即时通讯系统中的用户 ID |
| SimplePersonaType | string | simple_persona_type | 否 | 人格化类型 |
| SimpleModelType | string | simple_model_type | 否 | 模型类型 |
| AgentPlatform | string | agent_platform | 否 | Agent 运行平台类型，取值见 [AgentPlatform 枚举](#agentplatform-枚举)：`ENTERPRISE`（企业版）、`ENTERPRISE_JVS`（企业 JVS 版） |
| RuntimeResourceInfo | *RuntimeResourceInfo | runtime_resource_info,omitempty | 否 | Agent 关联的运行时资源（桌面/云资源）信息。**仅 ListAgentInstances POP API 接口返回时填充**，详见 [RuntimeResourceInfo 结构体](#runtimeresourceinfo-结构体) |
| FotaUpdate | *AgentFotaUpdate | fota_update,omitempty | 否 | FOTA 升级信息。**仅在 `GetAgentListRequest.QueryFotaUpdate=true` 时填充**，详见 [AgentFotaUpdate 结构体](#agentfotaupdate-结构体) |
| Status | AgentStatus | status,omitempty | 否 | **Go 版本**：在线状态（"online"=在线, "offline"=离线）|
| OnlineStatus | AgentOnlineStatus | onlineStatus | 否 | **Node.js 版本**：在线状态（AgentOnlineStatus.Online/Offline）|

## 使用场景

1. **Agent 列表查询**：从 `ListAgentInstances` API 返回的 Agent 实例列表
2. **会话创建**：创建新会话时指定目标 Agent
3. **消息发送**：确定消息的目标 Agent
4. **状态查询**：查询特定 Agent 的运行状态

## 数据流转

```
ListAgentInstances API 响应
  ↓ 转换为
Agent 结构体数组
  ↓ 传递给
SingleAgentManager / AgentService
  ↓ 用于
创建会话、发送消息等操作
```

## 转换关系

### 从 API 响应转换
```伪代码
函数 convertAgentInstance(apiItem AgentInstanceItem) -> Agent {
  返回 Agent {
    ID: apiItem.AgentInstanceId
    Name: apiItem.AgentInstanceName
    Type: apiItem.AgentProvider
    AvatarUrl: apiItem.AvatarUrl
    Description: apiItem.Description
    RuntimeID: apiItem.RuntimeId
    RuntimeType: apiItem.RuntimeType
    RegionID: apiItem.RegionId
    OsType: apiItem.OsType
    IMID: apiItem.AgentImId
    SimplePersonaType: apiItem.SimplePersonaType
    SimpleModelType: apiItem.SimpleModelType
    AgentPlatform: apiItem.AgentPlatform
    RuntimeResourceInfo: 若 apiItem.RuntimeResourceInfo 非空 then
      &RuntimeResourceInfo{
        ResourceId:      apiItem.RuntimeResourceInfo.ResourceId
        ResourceStatus:  apiItem.RuntimeResourceInfo.ResourceStatus
        ResourceName:    apiItem.RuntimeResourceInfo.ResourceName
        LocalDeviceName: apiItem.RuntimeResourceInfo.LocalDeviceName
      }
    else nil
  }
}
```

**注意**：`AgentPlatform` 与 `RuntimeResourceInfo` 字段均来源于 `ListAgentInstances` POP API（`ecd::2020-10-02`）的响应；通过 `GetAgentList` 方法获取的 Agent 列表中，这两个字段会自动填充，无需额外查询。

## 便捷方法（通过函数注册表实现）

Agent 模型新增了便捷操作方法，无需直接调用 Manager，通过模型实例即可完成常用操作。这些方法底层通过函数注册表（`model/operations.go` 中的 `AgentListSessions` 等函数变量）委托给 AgentManager，由 Client 初始化时注册具体实现。

### Go 版本

| 方法 | 签名 | 说明 |
|------|------|------|
| `ListSessions` | `(a *Agent) ListSessions(ctx context.Context) (*SessionList, error)` | 获取该 Agent 的所有会话列表 |
| `CreateSession` | `(a *Agent) CreateSession(ctx context.Context) (*Session, error)` | 为该 Agent 创建新会话 |
| `ListInstalledSkills` | `(a *Agent) ListInstalledSkills(ctx context.Context) ([]*InstalledSkill, error)` | 获取该 Agent 已安装的技能列表 |

**使用示例**：
```go
// 获取 Agent 的会话列表
sessions, err := agent.ListSessions(ctx)

// 为 Agent 创建新会话
session, err := agent.CreateSession(ctx)

// 获取 Agent 已安装的技能
skills, err := agent.ListInstalledSkills(ctx)
```

**注意**：调用前必须先初始化 Client（即调用 `NewClient()`），否则返回 `ErrClientNotInitialized` 错误。`ListInstalledSkills` 在 Go 版本中需要 RuntimeId（或废弃的 DesktopID），建议直接使用 `client.BuildSkillManager()` 代替。

### Node.js 版本

| 方法 | 签名 | 说明 |
|------|------|------|
| `agentListSessions` | `(agent: Agent, ctx: ExecutionContext) => Promise<SessionList \| null>` | 获取该 Agent 的所有会话列表 |
| `agentCreateSession` | `(agent: Agent, ctx: ExecutionContext) => Promise<Session \| null>` | 为该 Agent 创建新会话 |
| `agentListInstalledSkills` | `(agent: Agent, ctx: ExecutionContext) => Promise<InstalledSkill[]>` | 获取该 Agent 已安装的技能列表 |

**使用示例**：
```typescript
import { agentListSessions, agentCreateSession } from 'wuying-sdk';

const sessions = await agentListSessions(agent, ctx);
const session = await agentCreateSession(agent, ctx);
const skills = await agentListInstalledSkills(agent, ctx);
```

**注意**：调用前必须先调用 `Client.create()`，否则抛出 `"wuying: client not initialized"` 错误。

## 注意事项

- `IMID` 字段用于与 OpenIM 系统集成，是 Agent 在即时通讯系统中的唯一标识
- `SessionID` 字段仅在 Agent 已关联会话时填充
- `Metadata` 字段用于存储自定义扩展信息，使用字符串键值对
- **便捷方法依赖 Client 初始化**：Agent 的便捷方法通过函数注册表实现，必须在 Client 初始化后才可调用
- **AgentPlatform 与 RuntimeResourceInfo**：均来源于 `ListAgentInstances` POP API 的返回，仅在通过 `AgentManager.ListAgents` 等列表查询接口获取 Agent 时才会填充；直接构造的 Agent 对象（如手动 new）这些字段为零值
- **RuntimeResourceInfo 可空**：Go 版本 `RuntimeResourceInfo` 为指针类型（`*RuntimeResourceInfo`），Node.js 为可选属性（`runtimeResourceInfo?`），使用前应先做空判断
- **FOTA 用途**：当需要触发桌面 FOTA 升级时，通过 `listAgents(QueryFotaUpdate=true)` 查询 FOTA 信息，判断 `agent.FotaUpdate.NewFotaVersion` 是否非空，再调用 `ApproveFotaUpdate` 进行升级
- **在线状态字段**（2026-04-18 新增）：
  - **Go 版本**：使用 `Status` 字段，类型为 `AgentStatus`（"online" 或 "offline"）
  - **Node.js 版本**：使用 `OnlineStatus` 字段，类型为 `AgentOnlineStatus` 枚举
  - 状态通过 `getAgentList` 时自动调用 OpenIM 的 `SubscribeUsersStatus` API 获取
  - `SubscribeUsersStatus` 返回值已包含状态列表，无需额外调用 `GetSubscribeUsersStatus`
  - 状态值：`0` = 离线，`1` = 在线
  - 如果 OpenIM API 不可用（404 错误），状态字段为空，不影响主流程（优雅降级）
  - 实时状态变更通过 `OnUserStatusChanged` 事件推送监听
