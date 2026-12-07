# Manager Types 模块文档

## 文件概述

**对应源文件**: `/Users/zhaowenqiang/AI/wuying-sdk/wuying-sdk-go/manager/types.go`

`types.go` 定义了 Agent Manager 层、Skill Manager 层、Credit Manager 层和 Model Manager 层的所有请求和响应类型。这些类型是 SDK 对外暴露的核心数据结构，用于：

- 构造 Agent 管理相关的 API 请求
- 解析 Agent 管理相关的 API 响应
- 构造 Skill 管理相关的 API 请求
- 构造 Credit（积分）管理相关的 API 请求
- 构造 Model（模型配置）管理相关的 API 请求
- 提供分页、消息发送、事件订阅等功能的数据封装

所有类型都使用 JSON tag 标记，支持序列化和反序列化。

---

## 类型定义

### 请求类型

#### GetAgentListRequest

```go
type GetAgentListRequest struct {
    PageNum         int    `json:"page_num,omitempty"`
    PageSize        int    `json:"page_size,omitempty"`
    Keyword         string `json:"keyword,omitempty"`
    AgentPlatform   string `json:"agent_platform,omitempty"`
    QueryFotaUpdate bool   `json:"query_fota_update,omitempty"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 默认值 | 说明 |
|------|------|----------|------|--------|------|
| PageNum | int | page_num | 否 | 1 | 页码（从 1 开始） |
| PageSize | int | page_size | 否 | 20 | 每页数量 |
| Keyword | string | keyword | 否 | - | 搜索关键词，匹配 Agent 名称 |
| AgentPlatform | string | agent_platform | 否 | - | Agent 平台过滤，如 `"ENTERPRISE"`、`"ENTERPRISE_JVS"`，详见 [model/agent.md#agentplatform-枚举](../model/agent.md#agentplatform-枚举) |
| QueryFotaUpdate | bool | query_fota_update | 否 | false | 是否查询 FOTA 升级信息。为 true 时，SDK 内部自动为关联了云桌面的 Agent 查询 FOTA 状态，结果填充到 `Agent.FotaUpdate` 字段 |

**说明**: 获取 Agent 列表的请求参数。用于分页查询可用的 AI Agent 列表，支持关键词搜索。

---

#### GetAgentStatusRequest

```go
type GetAgentStatusRequest struct {
    AgentID string `json:"agent_id"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 默认值 | 说明 |
|------|------|----------|------|--------|------|
| AgentID | string | agent_id | 是 | - | Agent 的唯一标识 |

**说明**: 获取指定 Agent 状态的请求参数。

---

#### CreateSessionRequest

```go
type CreateSessionRequest struct {
    AgentID string `json:"agent_id"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 默认值 | 说明 |
|------|------|----------|------|--------|------|
| AgentID | string | agent_id | 是 | - | 要创建会话的 Agent ID |

**说明**: 创建新会话的请求参数。每个会话对应与一个 Agent 的一次独立对话。

---

#### DismissSessionRequest

```go
type DismissSessionRequest struct {
    SessionID string `json:"session_id"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 默认值 | 说明 |
|------|------|----------|------|--------|------|
| SessionID | string | session_id | 是 | - | 要解散的会话 ID（POP API GroupId，**纯数字、不带 `sg_` 前缀**） |

**说明**: 解散会话（`AgentManager.DismissSession`）的请求参数，调用后会底层调用 POP API `DismissAgentImGroup` 解散群组。注意 `SessionID` 必须是纯数字 GroupId（可直接使用 `Session.GroupID`），若从 OpenIM 的 `conversationId` 获取需手动去掉 `sg_` 前缀。

---

#### GetSessionListRequest

```go
type GetSessionListRequest struct {
    AgentID  string `json:"agent_id,omitempty"`
    Offset   int    `json:"offset,omitempty"`
    Count    int    `json:"count,omitempty"`
    Keyword  string `json:"keyword,omitempty"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 默认值 | 说明 |
|------|------|----------|------|--------|------|
| AgentID | string | agent_id | 否 | - | 指定 Agent ID 过滤（留空获取全部） |
| Offset | int | offset | 否 | 0 | 偏移量 |
| Count | int | count | 否 | 20 | 每页数量 |
| Keyword | string | keyword | 否 | - | 搜索关键词，匹配群组名称 |

**说明**: 获取会话列表的请求参数。支持按 Agent 过滤、分页和按群组名称关键词搜索。

---

#### SendTextMessageRequest

```go
type SendTextMessageRequest struct {
    SessionID string `json:"session_id"`
    Content   string `json:"content"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 默认值 | 说明 |
|------|------|----------|------|--------|------|
| SessionID | string | session_id | 是 | - | 目标会话 ID |
| Content | string | content | 是 | - | 消息文本内容 |

**说明**: 发送文本消息的请求参数。

---

#### GetSessionHistoryRequest

```go
type GetSessionHistoryRequest struct {
    PageSize      int    `json:"page_size,omitempty"`
    LastMessageID string `json:"last_message_id,omitempty"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 默认值 | 说明 |
|------|------|----------|------|--------|------|
| PageSize | int | page_size | 否 | - | 每页消息数量 |
| LastMessageID | string | last_message_id | 否 | - | 上一页最后一条消息的 ID，用于游标分页 |

**说明**: 获取会话历史消息的请求参数。使用游标分页机制，通过 `LastMessageID` 指定起始位置。

---

#### SubscribeEventRequest

```go
type SubscribeEventRequest struct {
    EventTypes []model.EventType `json:"event_types,omitempty"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 默认值 | 说明 |
|------|------|----------|------|--------|------|
| EventTypes | []model.EventType | event_types | 否 | - | 要订阅的事件类型列表 |

**说明**: 订阅事件的请求参数。可选的事件类型包括：
- `EventTypeMessage`: 最终消息（非流式或流式完成后的一条完整消息）
- `EventTypeStreamMessage`: 流式消息增量块（实时推送，最后一块 `IsFinal=true`）

---

### 响应类型

#### AgentList

```go
type AgentList struct {
    Agents []*model.Agent `json:"agents"`
    Total  int            `json:"total"`
}
```

| 字段 | 类型 | JSON Tag | 说明 |
|------|------|----------|------|
| Agents | []*model.Agent | agents | Agent 列表 |
| Total | int | total | 符合条件的 Agent 总数 |

**说明**: Agent 列表的响应结构。`Total` 表示符合条件的总数，`Agents` 是当前页的数据。

---

#### SessionList

```go
type SessionList struct {
    Sessions []*model.Session `json:"sessions"`
    Total    int              `json:"total"`
}
```

| 字段 | 类型 | JSON Tag | 说明 |
|------|------|----------|------|
| Sessions | []*model.Session | sessions | 会话列表 |
| Total | int | total | 符合条件的会话总数 |

**说明**: 会话列表的响应结构。

---

#### MessageList

```go
type MessageList struct {
    Messages      []*model.Message `json:"messages"`
    Total         int              `json:"total"`
    PageSize      int              `json:"page_size"`
    LastMessageID string           `json:"last_message_id"`
    HasMore       bool             `json:"has_more"`
}
```

| 字段 | 类型 | JSON Tag | 说明 |
|------|------|----------|------|
| Messages | []*model.Message | messages | 消息列表 |
| Total | int | total | 总消息数（仅第一页返回时准确） |
| PageSize | int | page_size | 每页大小 |
| LastMessageID | string | last_message_id | 最后一条消息的 ID，用于获取下一页 |
| HasMore | bool | has_more | 是否还有更多消息 |

**说明**: 消息列表的响应结构。使用游标分页，通过 `LastMessageID` 和 `HasMore` 判断是否需要继续翻页。

---

### Skill 请求类型

#### ListCategoriesRequest

```go
type ListCategoriesRequest struct {
    // No parameters needed
}
```

**说明**: 获取 Skill 分类列表的请求参数。当前无需任何参数。

---

#### ListSkillsRequest — 内部使用 (temporarily unexported at Manager layer)

> **注意**: `ListSkills` 在 Manager 层已改为 `listSkills`（小写未导出），因此此请求类型暂时仅供内部使用。内部 Service/Router/CloudAPI 层仍使用此类型的字段，后续 Manager 层可能恢复导出。

```go
type ListSkillsRequest struct {
    SkillIDs     []string `json:"skill_ids,omitempty"`
    SupplierType string   `json:"supplier_type,omitempty"`
    SkillChannel string   `json:"skill_channel,omitempty"`
    CategoryId   string   `json:"category_id,omitempty"`
    Filter       string   `json:"filter,omitempty"`
    PageSize     int32    `json:"page_size,omitempty"`
    PageNumber   int32    `json:"page_number,omitempty"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 默认值 | 说明 |
|------|------|----------|------|--------|------|
| SkillIDs | []string | skill_ids | 否 | - | 按技能 ID 列表过滤 |
| SupplierType | string | supplier_type | 否 | - | 供应商类型过滤，如 "WUYING"、"TENANT" |
| SkillChannel | string | skill_channel | 否 | - | 技能渠道过滤，如 "ENTERPRISE" |
| CategoryId | string | category_id | 否 | - | 分类 ID 过滤 |
| Filter | string | filter | 否 | - | 模糊搜索关键词 |
| PageSize | int32 | page_size | 否 | - | 每页数量 |
| PageNumber | int32 | page_number | 否 | - | 页码 |

**说明**: 获取技能列表的请求参数（Manager 层暂时未导出，仅供内部使用）。支持按技能 ID、供应商类型、技能渠道、分类 ID 过滤，以及模糊搜索和分页查询。注意分页参数使用 `int32` 类型，与 Agent 请求的 `int` 类型不同。

---

#### ListInstalledSkillsRequest

```go
type ListInstalledSkillsRequest struct {
    RuntimeId  string `json:"runtime_id,omitempty"`  // Agent 的 RuntimeId（优先使用）
    DesktopID  string `json:"desktop_id,omitempty"`  // Deprecated: 请使用 RuntimeId
    CategoryID string `json:"category_id,omitempty"`
    SkillName  string `json:"skill_name,omitempty"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 默认值 | 说明 |
|------|------|----------|------|--------|------|
| RuntimeId | string | runtime_id | 否 | - | Agent 的运行时 ID（优先使用，用于统一封装底层 IdentityId/DesktopId） |
| DesktopID | string | desktop_id | 否 | - | **Deprecated**: 请使用 RuntimeId。目标桌面 ID |
| CategoryID | string | category_id | 否 | - | 按分类 ID 过滤 |
| SkillName | string | skill_name | 否 | - | 按技能名称过滤 |

**说明**: 查询已安装技能的请求参数。优先使用 `RuntimeId`，若未设置则 fallback 到 `DesktopID`。

---

#### SetSkillEnabledRequest

```go
type SetSkillEnabledRequest struct {
    RuntimeId  string   `json:"runtime_id,omitempty"`  // Agent 的 RuntimeId（优先使用）
    DesktopID  string   `json:"desktop_id,omitempty"`  // Deprecated: 请使用 RuntimeId
    SkillNames []string `json:"skill_names"`
    Enabled    bool     `json:"enabled"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 默认值 | 说明 |
|------|------|----------|------|--------|------|
| RuntimeId | string | runtime_id | 否 | - | Agent 的运行时 ID（优先使用，用于统一封装底层 IdentityId/DesktopId） |
| DesktopID | string | desktop_id | 否 | - | **Deprecated**: 请使用 RuntimeId。目标桌面 ID |
| SkillNames | []string | skill_names | 是 | - | 要启用/禁用的技能名称列表 |
| Enabled | bool | enabled | 是 | - | true 启用，false 禁用 |

**说明**: 启用或禁用技能的请求参数。`SkillNames` 为必填项，方法内会校验其不为空。优先使用 `RuntimeId`，若未设置则 fallback 到 `DesktopID`。

---

#### ListAgentAuthedSkillsRequest

```go
type ListAgentAuthedSkillsRequest struct {
    RuntimeId     string `json:"runtime_id"`               // Required: Agent 的 RuntimeId
    AgentPlatform string `json:"agent_platform,omitempty"`
    AgentProvider string `json:"agent_provider,omitempty"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 默认值 | 说明 |
|------|------|----------|------|--------|------|
| RuntimeId | string | runtime_id | 是 | - | Agent 的运行时 ID（用于统一封装底层 IdentityId/DesktopId） |
| AgentPlatform | string | agent_platform | 否 | - | Agent 平台，如 "ENTERPRISE", "ENTERPRISE_JVS" |
| AgentProvider | string | agent_provider | 否 | - | Agent 提供商，如 "OpenClaw", "JVSClaw" |

**说明**: 获取 Agent 已授权技能列表的请求参数。分页参数由底层 CloudAPI 支持，Manager 层不直接暴露。

---

#### EntInstallSkillsRequest

```go
type EntInstallSkillsRequest struct {
    RuntimeId string   `json:"runtime_id"` // Required: Agent 的 RuntimeId
    SkillIDs  []string `json:"skill_ids"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 默认值 | 说明 |
|------|------|----------|------|--------|------|
| RuntimeId | string | runtime_id | 是 | - | Agent 的运行时 ID（用于统一封装底层 IdentityId/DesktopId） |
| SkillIDs | []string | skill_ids | 是 | - | 要安装的技能 ID 列表 |

**说明**: 企业安装技能的请求参数。

---

#### EntUninstallSkillsRequest

```go
type EntUninstallSkillsRequest struct {
    RuntimeId  string                     `json:"runtime_id"`  // Required: Agent 的 RuntimeId
    SkillInfos []model.UninstallSkillInfo `json:"skill_infos"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 默认值 | 说明 |
|------|------|----------|------|--------|------|
| RuntimeId | string | runtime_id | 是 | - | Agent 的运行时 ID（用于统一封装底层 IdentityId/DesktopId） |
| SkillInfos | []model.UninstallSkillInfo | skill_infos | 是 | - | 要卸载的技能信息列表 |

**说明**: 企业卸载技能的请求参数。

---

### Credit 请求类型

#### DescribeCreditPackageAgentsRequest

```go
type DescribeCreditPackageAgentsRequest struct {
    AgentType string   `json:"agent_type,omitempty"`
    AgentIds  []string `json:"agent_ids,omitempty"`
    FillAgent bool     `json:"fill_agent,omitempty"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 默认值 | 说明 |
|------|------|----------|------|--------|------|
| AgentType | string | agent_type | 否 | - | Agent 类型过滤 |
| AgentIds | []string | agent_ids | 否 | - | 指定 Agent ID 列表 |
| FillAgent | bool | fill_agent | 否 | false | 是否填充 Agent 详情 |

**说明**: 查询积分包绑定 Agent 列表的请求参数。

---

#### DescribeCreditUsageInfoRequest

```go
type DescribeCreditUsageInfoRequest struct {
    UsageType string   `json:"usage_type,omitempty"`
    AgentIds  []string `json:"agent_ids,omitempty"`
    FillAgent bool     `json:"fill_agent,omitempty"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 默认值 | 说明 |
|------|------|----------|------|--------|------|
| UsageType | string | usage_type | 否 | - | 使用类型过滤 |
| AgentIds | []string | agent_ids | 否 | - | Agent 的 ID 列表，SDK 内部映射为 POP API 的 InstanceIds |
| FillAgent | bool | fill_agent | 否 | false | 是否填充 Agent 详情，SDK 内部映射为 POP API 的 FillInstance |

**说明**: 查询积分使用信息的请求参数。Manager 层已移除 `InstanceIds` 和 `AgentType` 参数，用户只需使用 `AgentIds` 和 `FillAgent`，SDK 内部会自动完成到 POP API 参数的映射。

---

### Desktop / FOTA 请求类型

#### ApproveFotaUpdateRequest

```go
type ApproveFotaUpdateRequest struct {
    ResourceId   string `json:"resource_id"`
    AppVersion   string `json:"app_version"`
    Uuid         string `json:"uuid,omitempty"`
    TargetStatus string `json:"target_status,omitempty"`
    RegionId     string `json:"region_id,omitempty"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 默认值 | 说明 |
|------|------|----------|------|--------|------|
| ResourceId | string | resource_id | 是 | - | 目标资源 ID（来自 `agent.RuntimeResourceInfo.ResourceId`） |
| AppVersion | string | app_version | 是 | - | 目标升级版本（来自 `Agent.FotaUpdate.NewFotaVersion`） |
| Uuid | string | uuid | 否 | - | 客户端 UUID |
| TargetStatus | string | target_status | 否 | - | 目标状态 |
| RegionId | string | region_id | 否 | `cn-shanghai` | 地域 ID，同时决定 SalesClient 端点动态 endpoint，**需与目标 Agent 底层桌面所在地域一致** |

**说明**: 提交 FOTA 升级（`AgentManager.ApproveFotaUpdate`）的请求参数。`ResourceId` 来自 Agent 的 `RuntimeResourceInfo.ResourceId`，详细使用说明参见 [agent_manager.md#approvefotaupdate](./agent_manager.md#approvefotaupdate)。

---

## 伪代码示例

### 分页查询 Agent 列表

```
req = &GetAgentListRequest{
    PageNum:  1,
    PageSize: 20,
}

result = agent_service.GetAgentList(ctx, req)

print("共", result.Total, "个 Agent")
for agent in result.Agents {
    print("Agent:", agent.Name, "ID:", agent.ID)
}
```

### 创建会话

```
req = &CreateSessionRequest{
    AgentID: "agent_12345",
}

session = agent_service.CreateSession(ctx, req)

print("会话已创建")
print("会话ID:", session.ID)
print("群组ID:", session.GroupID)
print("会话ID(OpenIM):", session.ConversationID)
```

### 游标分页获取历史消息

```
// 获取第一页
req = &GetSessionHistoryRequest{
    PageSize:      20,
    LastMessageID: "",  // 空表示从最新开始
}

result = manager.GetSessionHistoryMessageList(ctx, req)

print("共", result.Total, "条消息")
print("当前页", len(result.Messages), "条")
print("还有更多:", result.HasMore)

// 获取下一页
if result.HasMore {
    req2 = &GetSessionHistoryRequest{
        PageSize:      20,
        LastMessageID: result.LastMessageID,  // 使用上一页的最后一条消息 ID
    }
    result2 = manager.GetSessionHistoryMessageList(ctx, req2)
}
```

### 发送文本消息

```
req = &SendTextMessageRequest{
    Content: "你好，请帮我总结一下今天的日程",
}

msg, err = manager.SendTextMessage(ctx, req)

if err != nil {
    print("发送失败:", err)
} else {
    print("消息已发送，ID:", msg.ID)
}
```

### 订阅事件

```
// 订阅最终消息
req = &SubscribeEventRequest{
    EventTypes: []model.EventType{model.EventTypeMessage},
}

handle = manager.SubscribeEvent(ctx, req, func(event *model.Event) {
    if event.Type == model.EventTypeMessage {
        msg = event.Message
        print("[", msg.Role, "]", msg.Sender, ":", msg.Content)
    }
})

// 订阅流式消息
req2 = &SubscribeEventRequest{
    EventTypes: []model.EventType{model.EventTypeStreamMessage},
}

handle2 = manager.SubscribeEvent(ctx, req2, func(event *model.Event) {
    if event.Type == model.EventTypeStreamMessage {
        msg = event.Message
        if msg.IsFinal {
            print("\n[流式完成]")
        } else {
            print(msg.Content)  // 增量输出
        }
    }
})

// 取消订阅
handle.Unsubscribe()
handle2.Unsubscribe()
```

---

## 注意事项

1. **omitempty 标签**: 大多数可选字段使用了 `omitempty` JSON tag，序列化时零值会被省略
2. **游标分页**: 消息历史使用游标分页（基于 `LastMessageID`），而非传统的 offset/limit。这是为了支持实时数据场景下分页的稳定性
3. **Total 字段准确性**: `MessageList.Total` 仅在请求第一页时是准确的总数，后续翻页可能不准确
4. **事件类型**: `EventType` 是 `model` 包中定义的类型，取值包括 `EventTypeMessage` 和 `EventTypeStreamMessage`
5. **指针类型**: 响应中的列表字段使用指针切片（如 `[]*model.Agent`），方便区分空列表和 nil
6. **JSON 序列化**: 所有类型都有 JSON tag，可以直接用于 HTTP API 的请求/响应体
7. **必填校验**: 必填字段没有 `omitempty`，如 `AgentID`、`Content`，调用方需要确保这些字段有值
