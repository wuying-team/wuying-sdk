# model/skill.go - Skill 数据模型

## 文件概述

**文件路径**: `wuying-sdk-go/model/skill.go`

本文件定义了无影 SDK 中技能（Skill）相关的数据模型，包括技能详情、技能列表项、已安装技能、技能分类、异步操作任务、Agent 授权技能和企业级技能操作等结构体。

**核心职责**:
- 定义技能的详细信息结构（SkillInfo），用于获取单个技能的完整信息
- 定义技能列表项结构（SkillItem），用于技能列表查询
- 定义已安装技能结构（InstalledSkill），用于查询已安装的技能实例
- 定义技能分类结构（SkillCategory），用于分类列表
- 定义异步操作任务结构（OperationTask），用于追踪技能启用/禁用等异步操作的状态
- 定义技能标签结构（SkillTag），作为标签和支持的操作系统列表的通用数据结构
- 定义 Agent 授权技能结构（AgentAuthedSkill），用于查询 Agent 已授权的技能及安装状态
- 定义 Agent 授权技能查询结果（ListAgentAuthedSkillsResult），用于承载分页查询结果
- 定义企业级操作任务结构（EntOperationTask），用于企业级安装/卸载的异步任务标识
- 定义卸载技能信息结构（UninstallSkillInfo），作为企业级卸载请求的子结构
- 定义企业安装/卸载技能结果（EntInstallSkillsResult、EntUninstallSkillsResult），承载批量操作的返回结果

---

## 类型定义

### SkillInfo（技能详情结构体）

```go
type SkillInfo struct {
    SkillId        string     `json:"skill_id"`
    DefaultVersion string     `json:"default_version"`
    Slug           string     `json:"slug"`
    Description    string     `json:"description"`
    SkillName      string     `json:"skill_name"`
    DisplayName    string     `json:"display_name"`
    SkillIconUrl   string     `json:"skill_icon_url"`
    CategoryName   string     `json:"category_name"`
    Tags           []SkillTag `json:"tags"`
    SupportOSList  []SkillTag `json:"support_os_list"`
    SupplierType   string     `json:"supplier_type"`
    SourceMarket   string     `json:"source_market"`
}
```

表示技能的详细信息，由 `GetSkill` API 返回。

### SkillTag（技能标签结构体）

```go
type SkillTag struct {
    TagId    string `json:"tag_id"`
    TagValue string `json:"tag_value"`
    TagType  string `json:"tag_type,omitempty"`
}
```

表示技能标签或支持的操作系统项。`TagType` 为可选字段，`omitempty` 表示空值时不序列化。

### SkillItem（技能列表项结构体）

```go
type SkillItem struct {
    SkillId        string     `json:"skill_id"`
    SkillName      string     `json:"skill_name"`
    Slug           string     `json:"slug"`
    SkillIconUrl   string     `json:"skill_icon_url"`
    DisplayName    string     `json:"display_name"`
    CategoryName   string     `json:"category_name"`
    Tags           []SkillTag `json:"tags"`
    SupportOSList  []SkillTag `json:"support_os_list"`
    DefaultVersion string     `json:"default_version"`
    Description    string     `json:"description"`
    SupplierType   string     `json:"supplier_type"`
    SourceMarket   string     `json:"source_market"`
    Enable         string     `json:"enable"`
}
```

表示技能列表中的一个技能项，由 `ListSkills` API 返回。与 `SkillInfo` 相比，额外包含 `Enable` 字段表示技能的启用状态。

### InstalledSkill（已安装技能结构体）

```go
type InstalledSkill struct {
    SkillId         string     `json:"skill_id"`
    SkillName       string     `json:"skill_name"`
    Slug            string     `json:"slug"`
    Version         string     `json:"version"`
    DisplayName     string     `json:"display_name"`
    Description     string     `json:"description"`
    SkillSummary    string     `json:"skill_summary"`
    SkillIcon       string     `json:"skill_icon"`
    SkillIconUrl    string     `json:"skill_icon_url"`
    CategoryId      string     `json:"category_id"`
    CategoryName    string     `json:"category_name"`
    UserEnabled     bool       `json:"user_enabled"`
    AdminEnabled    bool       `json:"admin_enabled"`
    GmtInstalled    string     `json:"gmt_installed"`
    OperationStatus string     `json:"operation_status"`
    OperationType   string     `json:"operation_type"`
    SupplierType    string     `json:"supplier_type"`
    Author          string     `json:"author"`
    SourceMarket    string     `json:"source_market"`
    SourceLink      string     `json:"source_link"`
    GmtCreated      string     `json:"gmt_created"`
    Tags            []SkillTag `json:"tags"`
    SupportOSList   []SkillTag `json:"support_os_list"`
    TaskId          string     `json:"task_id"`
    AutoInstall     bool       `json:"auto_install"`
}
```

表示一个已安装的技能实例，由 `ListInstalledSkills` API 返回。包含完整的安装信息、权限状态和操作状态。

### SkillCategory（技能分类结构体）

```go
type SkillCategory struct {
    CategoryId   string `json:"category_id"`
    CategoryName string `json:"category_name"`
}
```

表示一个技能分类，由 `ListCategories` API 返回。

### OperationTask（异步操作任务结构体）

```go
type OperationTask struct {
    TaskId          string `json:"task_id"`
    SkillId         string `json:"skill_id"`
    OperationType   string `json:"operation_type"`
    OperationStatus string `json:"operation_status"`
    ErrorMsg        string `json:"error_msg"`
    GmtComplete     string `json:"gmt_complete"`
    SkillName       string `json:"skill_name"`
}
```

表示一个异步技能操作任务（如启用/禁用技能），由 `GetOperationTask` 或 `BatchGetOperationTask` API 返回。

### AgentAuthedSkill（Agent 已授权技能结构体）

```go
type AgentAuthedSkill struct {
    SkillId            string     `json:"skill_id"`
    AutoInstall        bool       `json:"auto_install"`
    Channel            string     `json:"channel"`
    SkillName          string     `json:"skill_name"`
    Slug               string     `json:"slug"`
    DisplayName        string     `json:"display_name"`
    Description        string     `json:"description"`
    SkillIcon          string     `json:"skill_icon"`
    SkillIconUrl       string     `json:"skill_icon_url"`
    SkillSummary       string     `json:"skill_summary"`
    CategoryId         string     `json:"category_id"`
    CategoryName       string     `json:"category_name"`
    CategoryIcon       string     `json:"category_icon"`
    SupplierType       string     `json:"supplier_type"`
    Author             string     `json:"author"`
    SourceMarket       string     `json:"source_market"`
    SourceLink         string     `json:"source_link"`
    GmtCreated         string     `json:"gmt_created"`
    Version            string     `json:"version"`
    AdminEnabled       bool       `json:"admin_enabled"`
    SupportOSList      []string   `json:"support_os_list"`
    IdentityResourceId string     `json:"identity_resource_id"`
    Installed          bool       `json:"installed"`
    UserEnabled        bool       `json:"user_enabled"`
    GmtInstalled       string     `json:"gmt_installed"`
    TaskId             string     `json:"task_id"`
    OperationStatus    string     `json:"operation_status"`
    OperationType      string     `json:"operation_type"`
    TriggerWords       []string   `json:"trigger_words"`
    Tags               []SkillTag `json:"tags"`
}
```

表示 Agent 已授权的技能信息，由 `ListAgentAuthedSkills` API 返回。包含技能的完整信息、安装状态、权限状态和操作状态。

### ListAgentAuthedSkillsResult（Agent 授权技能查询结果）

```go
type ListAgentAuthedSkillsResult struct {
    Skills     []*AgentAuthedSkill `json:"skills"`
    TotalCount int32               `json:"total_count"`
}
```

表示 `ListAgentAuthedSkills` 的查询结果，包含授权技能列表和总数。

### EntOperationTask（企业操作任务结构体）

```go
type EntOperationTask struct {
    SkillId string `json:"skill_id"`
    TaskId  string `json:"task_id"`
}
```

表示企业安装/卸载操作中的单个任务项，包含技能 ID 和任务 ID。

### EntInstallSkillsResult（企业安装技能结果）

```go
type EntInstallSkillsResult struct {
    OperationTasks  []EntOperationTask `json:"operation_tasks"`
    SkippedSkillIds []string           `json:"skipped_skill_ids"`
}
```

表示 `EntInstallSkills` 的返回结果，包含操作任务列表和被跳过的技能 ID（已安装的技能会被跳过）。

### EntUninstallSkillsResult（企业卸载技能结果）

```go
type EntUninstallSkillsResult struct {
    OperationTasks  []EntOperationTask `json:"operation_tasks"`
    SkippedSkillIds []string           `json:"skipped_skill_ids"`
}
```

表示 `EntUninstallSkills` 的返回结果，包含操作任务列表和被跳过的技能 ID（未安装的技能会被跳过）。

### UninstallSkillInfo（卸载技能信息结构体）

```go
type UninstallSkillInfo struct {
    SkillID   string `json:"skill_id"`
    SkillName string `json:"skill_name"`
}
```

表示卸载操作中的技能标识信息，作为 `EntUninstallSkills` 请求的子结构。

---

## 字段说明

### SkillInfo 字段详情

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `SkillId` | `string` | `skill_id` | 是 | 技能唯一标识 |
| `DefaultVersion` | `string` | `default_version` | 是 | 默认版本号 |
| `Slug` | `string` | `slug` | 是 | 技能唯一标识符（短名称） |
| `Description` | `string` | `description` | 否 | 技能描述信息 |
| `SkillName` | `string` | `skill_name` | 是 | 技能名称 |
| `DisplayName` | `string` | `display_name` | 是 | 技能显示名称 |
| `SkillIconUrl` | `string` | `skill_icon_url` | 否 | 技能图标 URL |
| `CategoryName` | `string` | `category_name` | 否 | 所属分类名称 |
| `Tags` | `[]SkillTag` | `tags` | 否 | 技能标签列表 |
| `SupportOSList` | `[]SkillTag` | `support_os_list` | 否 | 支持的操作系统列表 |
| `SupplierType` | `string` | `supplier_type` | 否 | 供应商类型 |
| `SourceMarket` | `string` | `source_market` | 否 | 来源市场 |

### SkillTag 字段详情

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `TagId` | `string` | `tag_id` | 是 | 标签唯一标识 |
| `TagValue` | `string` | `tag_value` | 是 | 标签值 |
| `TagType` | `string` | `tag_type,omitempty` | 否 | 标签类型，空值不序列化 |

### SkillItem 字段详情

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `SkillId` | `string` | `skill_id` | 是 | 技能唯一标识 |
| `SkillName` | `string` | `skill_name` | 是 | 技能名称 |
| `Slug` | `string` | `slug` | 是 | 技能唯一标识符（短名称） |
| `SkillIconUrl` | `string` | `skill_icon_url` | 否 | 技能图标 URL |
| `DisplayName` | `string` | `display_name` | 是 | 技能显示名称 |
| `CategoryName` | `string` | `category_name` | 否 | 所属分类名称 |
| `Tags` | `[]SkillTag` | `tags` | 否 | 技能标签列表 |
| `SupportOSList` | `[]SkillTag` | `support_os_list` | 否 | 支持的操作系统列表 |
| `DefaultVersion` | `string` | `default_version` | 是 | 默认版本号 |
| `Description` | `string` | `description` | 否 | 技能描述信息 |
| `SupplierType` | `string` | `supplier_type` | 否 | 供应商类型 |
| `SourceMarket` | `string` | `source_market` | 否 | 来源市场 |
| `Enable` | `string` | `enable` | 否 | 技能启用状态 |

### InstalledSkill 字段详情

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `SkillId` | `string` | `skill_id` | 是 | 技能唯一标识 |
| `SkillName` | `string` | `skill_name` | 是 | 技能名称 |
| `Slug` | `string` | `slug` | 是 | 技能唯一标识符（短名称） |
| `Version` | `string` | `version` | 是 | 已安装的版本号 |
| `DisplayName` | `string` | `display_name` | 是 | 技能显示名称 |
| `Description` | `string` | `description` | 否 | 技能描述信息 |
| `SkillSummary` | `string` | `skill_summary` | 否 | 技能摘要 |
| `SkillIcon` | `string` | `skill_icon` | 否 | 技能图标（如 Base64 编码） |
| `SkillIconUrl` | `string` | `skill_icon_url` | 否 | 技能图标 URL |
| `CategoryId` | `string` | `category_id` | 否 | 所属分类 ID |
| `CategoryName` | `string` | `category_name` | 否 | 所属分类名称 |
| `UserEnabled` | `bool` | `user_enabled` | 是 | 用户是否启用该技能 |
| `AdminEnabled` | `bool` | `admin_enabled` | 是 | 管理员是否启用该技能 |
| `GmtInstalled` | `string` | `gmt_installed` | 否 | 安装时间 |
| `OperationStatus` | `string` | `operation_status` | 否 | 当前操作状态 |
| `OperationType` | `string` | `operation_type` | 否 | 当前操作类型 |
| `SupplierType` | `string` | `supplier_type` | 否 | 供应商类型 |
| `Author` | `string` | `author` | 否 | 技能作者 |
| `SourceMarket` | `string` | `source_market` | 否 | 来源市场 |
| `SourceLink` | `string` | `source_link` | 否 | 来源链接 |
| `GmtCreated` | `string` | `gmt_created` | 否 | 创建时间 |
| `Tags` | `[]SkillTag` | `tags` | 否 | 技能标签列表 |
| `SupportOSList` | `[]SkillTag` | `support_os_list` | 否 | 支持的操作系统列表 |
| `TaskId` | `string` | `task_id` | 否 | 关联的操作任务 ID |
| `AutoInstall` | `bool` | `auto_install` | 否 | 是否自动安装 |

### SkillCategory 字段详情

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `CategoryId` | `string` | `category_id` | 是 | 分类唯一标识 |
| `CategoryName` | `string` | `category_name` | 是 | 分类名称 |

### OperationTask 字段详情

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `TaskId` | `string` | `task_id` | 是 | 任务唯一标识 |
| `SkillId` | `string` | `skill_id` | 是 | 关联的技能 ID |
| `OperationType` | `string` | `operation_type` | 是 | 操作类型（如启用、禁用） |
| `OperationStatus` | `string` | `operation_status` | 是 | 操作状态 |
| `ErrorMsg` | `string` | `error_msg` | 否 | 错误信息（失败时填充） |
| `GmtComplete` | `string` | `gmt_complete` | 否 | 操作完成时间 |
| `SkillName` | `string` | `skill_name` | 是 | 技能名称 |

### AgentAuthedSkill 字段详情

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `SkillId` | `string` | `skill_id` | 是 | 技能唯一标识 |
| `AutoInstall` | `bool` | `auto_install` | 否 | 是否自动安装 |
| `Channel` | `string` | `channel` | 否 | 技能渠道 |
| `SkillName` | `string` | `skill_name` | 是 | 技能名称 |
| `Slug` | `string` | `slug` | 是 | 技能唯一标识符（短名称） |
| `DisplayName` | `string` | `display_name` | 是 | 技能显示名称 |
| `Description` | `string` | `description` | 否 | 技能描述信息 |
| `SkillIcon` | `string` | `skill_icon` | 否 | 技能图标 |
| `SkillIconUrl` | `string` | `skill_icon_url` | 否 | 技能图标 URL |
| `SkillSummary` | `string` | `skill_summary` | 否 | 技能摘要 |
| `CategoryId` | `string` | `category_id` | 否 | 所属分类 ID |
| `CategoryName` | `string` | `category_name` | 否 | 所属分类名称 |
| `CategoryIcon` | `string` | `category_icon` | 否 | 分类图标 |
| `SupplierType` | `string` | `supplier_type` | 否 | 供应商类型 |
| `Author` | `string` | `author` | 否 | 技能作者 |
| `SourceMarket` | `string` | `source_market` | 否 | 来源市场 |
| `SourceLink` | `string` | `source_link` | 否 | 来源链接 |
| `GmtCreated` | `string` | `gmt_created` | 否 | 创建时间 |
| `Version` | `string` | `version` | 否 | 版本号 |
| `AdminEnabled` | `bool` | `admin_enabled` | 是 | 管理员是否启用 |
| `SupportOSList` | `[]string` | `support_os_list` | 否 | 支持的操作系统列表 |
| `IdentityResourceId` | `string` | `identity_resource_id` | 否 | 身份资源 ID |
| `Installed` | `bool` | `installed` | 是 | 是否已安装 |
| `UserEnabled` | `bool` | `user_enabled` | 是 | 用户是否启用 |
| `GmtInstalled` | `string` | `gmt_installed` | 否 | 安装时间 |
| `TaskId` | `string` | `task_id` | 否 | 关联的操作任务 ID |
| `OperationStatus` | `string` | `operation_status` | 否 | 当前操作状态 |
| `OperationType` | `string` | `operation_type` | 否 | 当前操作类型 |
| `TriggerWords` | `[]string` | `trigger_words` | 否 | 触发词列表 |
| `Tags` | `[]SkillTag` | `tags` | 否 | 技能标签列表 |

### ListAgentAuthedSkillsResult 字段详情

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `Skills` | `[]*AgentAuthedSkill` | `skills` | 是 | 授权技能列表 |
| `TotalCount` | `int32` | `total_count` | 是 | 技能总数 |

### EntOperationTask 字段详情

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `SkillId` | `string` | `skill_id` | 是 | 技能 ID |
| `TaskId` | `string` | `task_id` | 是 | 任务 ID |

### EntInstallSkillsResult / EntUninstallSkillsResult 字段详情

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `OperationTasks` | `[]EntOperationTask` | `operation_tasks` | 是 | 操作任务列表 |
| `SkippedSkillIds` | `[]string` | `skipped_skill_ids` | 否 | 被跳过的技能 ID 列表 |

### UninstallSkillInfo 字段详情

| 字段名 | 类型 | JSON 标签 | 必填 | 说明 |
|--------|------|-----------|------|------|
| `SkillID` | `string` | `skill_id` | 是 | 技能 ID |
| `SkillName` | `string` | `skill_name` | 是 | 技能名称 |

---

## 使用场景

1. **技能详情查询**：通过 `GetSkill` API 返回 `SkillInfo`，获取单个技能的完整详情
2. **技能列表查询**：通过 `ListSkills` API 返回 `SkillItem` 列表，支持分页和过滤
3. **已安装技能查询**：通过 `ListInstalledSkills` API 返回 `InstalledSkill` 列表，查看当前已安装的技能及其状态
4. **分类列表查询**：通过 `ListCategories` API 返回 `SkillCategory` 列表，用于分类筛选
5. **技能启用/禁用**：通过 `SetSkillEnabled` API 触发异步操作，返回 `TaskId`，随后通过 `GetOperationTask` 查询 `OperationTask` 追踪操作进度
6. **Agent 授权技能查询**：通过 `ListAgentAuthedSkills` API 返回 `ListAgentAuthedSkillsResult`，查看 Agent 已授权的技能列表及安装状态，支持分页
7. **企业级技能安装**：通过 `EntInstallSkills` API 批量安装技能，返回 `EntInstallSkillsResult`，包含操作任务列表（`EntOperationTask`）和被跳过的技能 ID（已安装的技能自动跳过）
8. **企业级技能卸载**：通过 `EntUninstallSkills` API 批量卸载技能，传入 `UninstallSkillInfo` 列表指定卸载目标，返回 `EntUninstallSkillsResult`，包含操作任务列表和被跳过的技能 ID（未安装的技能自动跳过）

## 数据流转

```
ListCategories API 响应
  ↓ 转换为
SkillCategory 结构体数组
  ↓ 用于
技能分类筛选

ListSkills API 响应
  ↓ 转换为
SkillItem 结构体数组
  ↓ 用于
技能列表展示

SetSkillEnabled API 响应
  ↓ 返回
TaskId 列表
  ↓ 用于
GetOperationTask / BatchGetOperationTask 查询
  ↓ 转换为
OperationTask 结构体
  ↓ 用于
追踪操作状态

ListAgentAuthedSkills API 响应
  ↓ 转换为
ListAgentAuthedSkillsResult 结构体
  ↓ 包含
AgentAuthedSkill 指针数组 + TotalCount
  ↓ 用于
Agent 授权技能展示与分页

EntInstallSkills API 响应
  ↓ 转换为
EntInstallSkillsResult 结构体
  ↓ 包含
EntOperationTask 列表（异步任务标识）+ SkippedSkillIds（已安装跳过）
  ↓ 用于
批量安装任务追踪

EntUninstallSkills API 请求/响应
  ↓ 请求传入
UninstallSkillInfo 列表（指定卸载目标）
  ↓ 转换为
EntUninstallSkillsResult 结构体
  ↓ 包含
EntOperationTask 列表（异步任务标识）+ SkippedSkillIds（未安装跳过）
  ↓ 用于
批量卸载任务追踪
```

---

## 便捷方法（通过函数注册表实现）

InstalledSkill 模型新增了便捷操作方法，无需直接调用 SkillManager，通过模型实例即可完成启用/禁用操作。这些方法底层通过函数注册表（`model/operations.go` 中的 `SkillSetEnabled` 函数变量）委托给 SkillManager，由 Client 初始化时注册具体实现。

### Go 版本

| 方法 | 签名 | 说明 |
|------|------|------|
| `Enable` | `(s *InstalledSkill) Enable(ctx context.Context, desktopID string) error` | 启用该技能。desktopID 标识目标桌面实例 |
| `Disable` | `(s *InstalledSkill) Disable(ctx context.Context, desktopID string) error` | 禁用该技能。desktopID 标识目标桌面实例 |

**使用示例**：
```go
// 启用技能
err := installedSkill.Enable(ctx, "desktop-123")

// 禁用技能
err := installedSkill.Disable(ctx, "desktop-123")
```

**注意**：
- 调用前必须先初始化 Client（即调用 `NewClient()`），否则返回 `ErrClientNotInitialized` 错误
- `desktopID` 参数为必填，标识目标桌面实例，可通过 Agent 的 `RuntimeID` 获取

### Node.js 版本

| 方法 | 签名 | 说明 |
|------|------|------|
| `skillEnable` | `(skill: InstalledSkill, ctx: ExecutionContext) => Promise<void>` | 启用该技能 |
| `skillDisable` | `(skill: InstalledSkill, ctx: ExecutionContext) => Promise<void>` | 禁用该技能 |

**使用示例**：
```typescript
import { skillEnable, skillDisable } from 'wuying-sdk';

await skillEnable(installedSkill, ctx);
await skillDisable(installedSkill, ctx);
```

**注意**：调用前必须先调用 `Client.create()`，否则抛出 `"wuying: client not initialized"` 错误。Node.js 版本无需传 desktopID，内部自动处理。

---

## 注意事项

1. **SkillInfo 与 SkillItem 的区别**：`SkillInfo` 由 `GetSkill` 返回，是单个技能的详情；`SkillItem` 由 `ListSkills` 返回，是列表项，额外包含 `Enable` 字段
2. **InstalledSkill 的权限字段**：`UserEnabled` 和 `AdminEnabled` 分别表示用户级和管理员级的启用状态，技能需要两者都为 `true` 才能真正可用
3. **SkillTag 复用**：`SkillTag` 同时用于 `Tags` 和 `SupportOSList` 字段，`TagType` 仅在部分场景下有值（`omitempty`）
4. **时间字段格式**：`GmtInstalled`、`GmtCreated`、`GmtComplete` 使用字符串类型而非 `time.Time`，具体格式由服务端决定
5. **异步操作**：`SetSkillEnabled`、`EntInstallSkills`、`EntUninstallSkills` 等操作内部自动轮询等待完成，调用方无需手动查询任务状态
6. **Enable 字段类型**：`SkillItem.Enable` 是 `string` 类型而非 `bool`，使用时需注意类型转换
7. **AgentAuthedSkill 与 InstalledSkill 的区别**：`AgentAuthedSkill` 表示 Agent 授权的技能，包含 `Installed`、`TriggerWords`、`IdentityResourceId` 等额外字段；`InstalledSkill` 表示已安装的技能实例
8. **AgentAuthedSkill.SupportOSList 类型**：与 `InstalledSkill` 的 `SupportOSList`（`[]SkillTag`）不同，`AgentAuthedSkill` 的 `SupportOSList` 类型为 `[]string`
9. **EntInstallSkillsResult / EntUninstallSkillsResult**：包含 `SkippedSkillIds`，已安装/未安装的技能会被自动跳过
10. **EntOperationTask 与 OperationTask 的区别**：`EntOperationTask` 仅包含 `SkillId` 和 `TaskId`，用于企业级安装/卸载的任务标识；`OperationTask` 包含完整的操作状态信息，用于单技能操作的状态追踪
