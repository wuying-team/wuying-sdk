# skill_api.go - Skill 相关 API

## 文件概述

本文件实现了与阿里云无影 Skill（技能）管理相关的八个 API 方法，包括技能列表查询、技能详情获取、技能分类查询、已安装技能列表、已授权技能列表、技能启用/禁用设置以及操作任务状态查询。这些 API 均通过匿名客户端调用 ecd 服务的 `2025-07-30` 版本。

**文件路径**: `wuying-sdk-go/internal/integrate/cloudapi/skill_api.go`

**所属包**: `cloudapi`

---

## API 方法

### 1. ListSkills

```go
func (c *AnonymousClient) ListSkills(ctx context.Context, req *ListSkillsReq) (*ListSkillsResp, error)
```

| 属性 | 值 |
|------|-----|
| **所属客户端** | `AnonymousClient` (匿名客户端) |
| **HTTP 方法** | `POST` |
| **API Action** | `ListSkills` |
| **API Version** | `2025-07-30` |
| **Content-Type** | `application/x-www-form-urlencoded` |

**输入参数** (`*ListSkillsReq`):

| 字段名 | 类型 | 必填 | 映射到 API 参数 | 说明 |
|--------|------|------|-----------------|------|
| `LoginToken` | `string` | 是 | `LoginToken` | 登录令牌 |
| `SessionId` | `string` | 是 | `SessionId` | 会话 ID |
| `LoginRegionId` | `string` | 否 | `LoginRegionId` | 登录区域 ID |
| `SkillIds` | `[]string` | 否 | `SkillIds.1`, `SkillIds.2`, ... | 技能 ID 列表 |
| `PageSize` | `int32` | 否 | `PageSize` | 每页大小 |
| `PageNumber` | `int32` | 否 | `PageNumber` | 页码 |

**返回值**:

| 类型 | 说明 |
|------|------|
| `*ListSkillsResp` | 响应包含 `RequestId` 和 `Skills`（`SkillItem` 数组） |
| `error` | `LoginToken` 或 `SessionId` 为空时返回参数校验错误；其他情况返回 `*model.APIError` 或 `*model.SDKError` |

**功能描述**: 查询可用的技能列表。支持按技能 ID 过滤和分页查询。

**前置条件**: 已通过认证流程获取有效的 `LoginToken` 和 `SessionId`。

**SkillItem 响应字段**:

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `SkillId` | `string` | 技能 ID |
| `SkillName` | `string` | 技能名称 |
| `Slug` | `string` | 技能标识符 |
| `SkillIconUrl` | `string` | 技能图标 URL |
| `DisplayName` | `string` | 显示名称 |
| `CategoryName` | `string` | 分类名称 |
| `Tags` | `[]SkillTag` | 标签列表 |
| `SupportOSList` | `[]SkillTag` | 支持的操作系统列表 |
| `DefaultVersion` | `string` | 默认版本 |
| `Description` | `string` | 描述信息 |
| `SupplierType` | `string` | 提供商类型 |
| `SourceMarket` | `string` | 来源市场 |
| `Enable` | `string` | 是否启用 |

---

### 2. GetSkill

```go
func (c *AnonymousClient) GetSkill(ctx context.Context, req *GetSkillReq) (*GetSkillResp, error)
```

| 属性 | 值 |
|------|-----|
| **所属客户端** | `AnonymousClient` (匿名客户端) |
| **HTTP 方法** | `POST` |
| **API Action** | `GetSkill` |
| **API Version** | `2025-07-30` |
| **Content-Type** | `application/x-www-form-urlencoded` |

**输入参数** (`*GetSkillReq`):

| 字段名 | 类型 | 必填 | 映射到 API 参数 | 说明 |
|--------|------|------|-----------------|------|
| `LoginToken` | `string` | 是 | `LoginToken` | 登录令牌 |
| `SessionId` | `string` | 是 | `SessionId` | 会话 ID |
| `LoginRegionId` | `string` | 否 | `LoginRegionId` | 登录区域 ID |
| `SkillId` | `string` | 是 | `SkillId` | 技能 ID |
| `SkillChannel` | `string` | 否 | `SkillChannel` | 技能渠道 |

**返回值**:

| 类型 | 说明 |
|------|------|
| `*GetSkillResp` | 响应包含 `RequestId` 和 `Skill`（`SkillInfo` 指针） |
| `error` | `LoginToken`、`SessionId` 或 `SkillId` 为空时返回参数校验错误；其他情况返回 `*model.APIError` 或 `*model.SDKError` |

**功能描述**: 查询单个技能的详细信息。

**前置条件**: 已通过认证流程获取有效的 `LoginToken` 和 `SessionId`。

**SkillInfo 响应字段**:

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `SkillId` | `string` | 技能 ID |
| `DefaultVersion` | `string` | 默认版本 |
| `Slug` | `string` | 技能标识符 |
| `Description` | `string` | 描述信息 |
| `SkillName` | `string` | 技能名称 |
| `DisplayName` | `string` | 显示名称 |
| `SkillIconUrl` | `string` | 技能图标 URL |
| `CategoryName` | `string` | 分类名称 |
| `Tags` | `[]SkillTag` | 标签列表 |
| `SupportOSList` | `[]SkillTag` | 支持的操作系统列表 |
| `SupplierType` | `string` | 提供商类型 |
| `SourceMarket` | `string` | 来源市场 |

---

### 3. ListCategories

```go
func (c *AnonymousClient) ListCategories(ctx context.Context, req *ListCategoriesReq) (*ListCategoriesResp, error)
```

| 属性 | 值 |
|------|-----|
| **所属客户端** | `AnonymousClient` (匿名客户端) |
| **HTTP 方法** | `POST` |
| **API Action** | `ListCategories` |
| **API Version** | `2025-07-30` |
| **Content-Type** | `application/x-www-form-urlencoded` |

**输入参数** (`*ListCategoriesReq`):

| 字段名 | 类型 | 必填 | 映射到 API 参数 | 说明 |
|--------|------|------|-----------------|------|
| `LoginToken` | `string` | 是 | `LoginToken` | 登录令牌 |
| `SessionId` | `string` | 是 | `SessionId` | 会话 ID |
| `LoginRegionId` | `string` | 否 | `LoginRegionId` | 登录区域 ID |

**返回值**:

| 类型 | 说明 |
|------|------|
| `*ListCategoriesResp` | 响应包含 `RequestId` 和 `Categories`（`CategoryItem` 数组） |
| `error` | `LoginToken` 或 `SessionId` 为空时返回参数校验错误；其他情况返回 `*model.APIError` 或 `*model.SDKError` |

**功能描述**: 查询技能分类列表。

**前置条件**: 已通过认证流程获取有效的 `LoginToken` 和 `SessionId`。

**CategoryItem 响应字段**:

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `CategoryId` | `string` | 分类 ID |
| `CategoryName` | `string` | 分类名称 |

---

### 4. ListInstalledSkills

```go
func (c *AnonymousClient) ListInstalledSkills(ctx context.Context, req *ListInstalledSkillsReq) (*ListInstalledSkillsResp, error)
```

| 属性 | 值 |
|------|-----|
| **所属客户端** | `AnonymousClient` (匿名客户端) |
| **HTTP 方法** | `POST` |
| **API Action** | `ListInstalledSkills` |
| **API Version** | `2025-07-30` |
| **Content-Type** | `application/x-www-form-urlencoded` |

**输入参数** (`*ListInstalledSkillsReq`):

| 字段名 | 类型 | 必填 | 映射到 API 参数 | 说明 |
|--------|------|------|-----------------|------|
| `LoginToken` | `string` | 是 | `LoginToken` | 登录令牌 |
| `SessionId` | `string` | 是 | `SessionId` | 会话 ID |
| `LoginRegionId` | `string` | 否 | `LoginRegionId` | 登录区域 ID |
| `DesktopId` | `string` | 否 | `DesktopId` | 桌面 ID |
| `CategoryId` | `string` | 否 | `CategoryId` | 分类 ID |
| `SkillName` | `string` | 否 | `SkillName` | 技能名称（模糊匹配） |

**返回值**:

| 类型 | 说明 |
|------|------|
| `*ListInstalledSkillsResp` | 响应包含 `RequestId` 和 `InstalledSkills`（`InstalledSkillItem` 数组） |
| `error` | `LoginToken` 或 `SessionId` 为空时返回参数校验错误；其他情况返回 `*model.APIError` 或 `*model.SDKError` |

**功能描述**: 查询已安装的技能列表。支持按桌面 ID、分类 ID 和技能名称过滤。

**前置条件**: 已通过认证流程获取有效的 `LoginToken` 和 `SessionId`。

**InstalledSkillItem 响应字段**:

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `SkillId` | `string` | 技能 ID |
| `SkillName` | `string` | 技能名称 |
| `Slug` | `string` | 技能标识符 |
| `Version` | `string` | 版本 |
| `DisplayName` | `string` | 显示名称 |
| `Description` | `string` | 描述信息 |
| `SkillSummary` | `string` | 技能摘要 |
| `SkillIcon` | `string` | 技能图标 |
| `SkillIconUrl` | `string` | 技能图标 URL |
| `CategoryId` | `string` | 分类 ID |
| `CategoryName` | `string` | 分类名称 |
| `UserEnabled` | `bool` | 用户是否启用 |
| `AdminEnabled` | `bool` | 管理员是否启用 |
| `GmtInstalled` | `string` | 安装时间 |
| `OperationStatus` | `string` | 操作状态 |
| `OperationType` | `string` | 操作类型 |
| `SupplierType` | `string` | 提供商类型 |
| `Author` | `string` | 作者 |
| `SourceMarket` | `string` | 来源市场 |
| `SourceLink` | `string` | 来源链接 |
| `GmtCreated` | `string` | 创建时间 |
| `Tags` | `[]InstalledSkillTag` | 标签列表 |
| `SupportOSList` | `[]InstalledSkillTag` | 支持的操作系统列表 |
| `TaskId` | `string` | 任务 ID |
| `AutoInstall` | `bool` | 是否自动安装 |

---

### 5. ListIdentityAuthedSkills

```go
func (c *AnonymousClient) ListIdentityAuthedSkills(ctx context.Context, req *ListIdentityAuthedSkillsReq) (*ListIdentityAuthedSkillsResp, error)
```

| 属性 | 值 |
|------|-----|
| **所属客户端** | `AnonymousClient` (匿名客户端 / SkillMgmtClient) |
| **HTTP 方法** | `POST` |
| **API Action** | `ListIdentityAuthedSkills` |
| **API Version** | `2025-07-30` |
| **Content-Type** | `application/x-www-form-urlencoded` |

**输入参数** (`*ListIdentityAuthedSkillsReq`):

| 字段名 | 类型 | 必填 | 映射到 API 参数 | 说明 |
|--------|------|------|-----------------|------|
| `LoginToken` | `string` | 是 | `LoginToken` | 登录令牌 |
| `SessionId` | `string` | 是 | `SessionId` | 会话 ID |
| `LoginRegionId` | `string` | 否 | `LoginRegionId` | 登录区域 ID |
| `IdentityId` | `string` | 是 | `IdentityId` | 身份 ID（桌面 ID） |
| `SkillChannel` | `string` | 否 | `SkillChannel` | 技能渠道过滤 |
| `AgentPlatform` | `string` | 否 | `AgentPlatform` | Agent 平台，如 "ENTERPRISE", "ENTERPRISE_JVS" |
| `AgentProvider` | `string` | 否 | `AgentProvider` | Agent 提供商，如 "OpenClaw", "JVSClaw" |
| `ClientId` | `string` | 否 | `ClientId` | 客户端 ID |
| `ClientOS` | `string` | 否 | `ClientOS` | 客户端操作系统 |
| `ClientVersion` | `string` | 否 | `ClientVersion` | 客户端版本 |

**返回值**:

| 类型 | 说明 |
|------|------|
| `*ListIdentityAuthedSkillsResp` | 响应包含 `RequestId`、`Skills`（`AuthedSkillItem` 数组）和 `TotalCount` |
| `error` | `LoginToken`、`SessionId` 或 `IdentityId` 为空时返回参数校验错误；其他情况返回 `*model.APIError` 或 `*model.SDKError` |

**功能描述**: 查询指定身份（桌面）已授权的技能列表。支持按 AgentPlatform、AgentProvider、SkillChannel 过滤。底层支持分页（由 Manager 层传入 PageSize/PageNumber）。

**前置条件**: 已通过认证流程获取有效的 `LoginToken` 和 `SessionId`。

**AuthedSkillItem 响应字段**:

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `SkillId` | `string` | 技能 ID |
| `AutoInstall` | `bool` | 是否自动安装 |
| `Channel` | `string` | 技能渠道 |
| `SkillName` | `string` | 技能名称 |
| `Slug` | `string` | 技能标识符 |
| `DisplayName` | `string` | 显示名称 |
| `Description` | `string` | 描述信息 |
| `SkillIcon` | `string` | 技能图标 |
| `SkillIconUrl` | `string` | 技能图标 URL |
| `SkillSummary` | `string` | 技能摘要 |
| `CategoryId` | `string` | 分类 ID |
| `CategoryName` | `string` | 分类名称 |
| `CategoryIcon` | `string` | 分类图标 |
| `SupplierType` | `string` | 提供商类型 |
| `Author` | `string` | 作者 |
| `SourceMarket` | `string` | 来源市场 |
| `SourceLink` | `string` | 来源链接 |
| `GmtCreated` | `string` | 创建时间 |
| `Version` | `string` | 版本 |
| `AdminEnabled` | `bool` | 管理员是否启用 |
| `SupportOSList` | `[]string` | 支持的操作系统列表 |
| `IdentityResourceId` | `string` | 身份资源 ID |
| `Installed` | `bool` | 是否已安装 |
| `UserEnabled` | `bool` | 用户是否启用 |
| `GmtInstalled` | `string` | 安装时间 |
| `TaskId` | `string` | 任务 ID |
| `OperationStatus` | `string` | 操作状态 |
| `OperationType` | `string` | 操作类型 |
| `TriggerWords` | `[]string` | 触发词列表 |
| `Tags` | `[]SkillTag` | 标签列表 |

**注意事项**:
- `AgentPlatform` 和 `AgentProvider` 为新增过滤参数，用于区分不同平台和提供商的技能授权
- `SupportOSList` 字段类型为 `[]string`（与 ListInstalledSkills 中的 `[]InstalledSkillTag` 不同）
- 响应中包含 `TotalCount` 用于分页计算

---

### 6. SetSkillEnabled

```go
func (c *AnonymousClient) SetSkillEnabled(ctx context.Context, req *SetSkillEnabledReq) (*SetSkillEnabledResp, error)
```

| 属性 | 值 |
|------|-----|
| **所属客户端** | `AnonymousClient` (匿名客户端) |
| **HTTP 方法** | `POST` |
| **API Action** | `SetSkillEnabled` |
| **API Version** | `2025-07-30` |
| **Content-Type** | `application/x-www-form-urlencoded` |

**输入参数** (`*SetSkillEnabledReq`):

| 字段名 | 类型 | 必填 | 映射到 API 参数 | 说明 |
|--------|------|------|-----------------|------|
| `LoginToken` | `string` | 是 | `LoginToken` | 登录令牌 |
| `SessionId` | `string` | 是 | `SessionId` | 会话 ID |
| `LoginRegionId` | `string` | 否 | `LoginRegionId` | 登录区域 ID |
| `DesktopId` | `string` | 否 | `DesktopId` | 桌面 ID |
| `SkillNames` | `[]string` | 否 | `SkillNames.1`, `SkillNames.2`, ... | 技能名称列表 |
| `Enabled` | `bool` | 是 | `Enabled` | 是否启用（`true` 或 `false`） |

**返回值**:

| 类型 | 说明 |
|------|------|
| `*SetSkillEnabledResp` | 响应包含 `RequestId` 和 `Data`（含 `TaskIds` 数组） |
| `error` | `LoginToken` 或 `SessionId` 为空时返回参数校验错误；其他情况返回 `*model.APIError` 或 `*model.SDKError` |

**功能描述**: 启用或禁用指定的技能。这是一个异步操作，返回任务 ID 列表用于后续状态查询。

**前置条件**: 已通过认证流程获取有效的 `LoginToken` 和 `SessionId`。

**SetSkillEnabledData 响应字段**:

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `TaskIds` | `[]string` | 任务 ID 列表 |

---

### 7. GetOperationTask

```go
func (c *AnonymousClient) GetOperationTask(ctx context.Context, req *GetOperationTaskReq) (*GetOperationTaskResp, error)
```

| 属性 | 值 |
|------|-----|
| **所属客户端** | `AnonymousClient` (匿名客户端) |
| **HTTP 方法** | `POST` |
| **API Action** | `GetOperationTask` |
| **API Version** | `2025-07-30` |
| **Content-Type** | `application/x-www-form-urlencoded` |

**输入参数** (`*GetOperationTaskReq`):

| 字段名 | 类型 | 必填 | 映射到 API 参数 | 说明 |
|--------|------|------|-----------------|------|
| `LoginToken` | `string` | 是 | `LoginToken` | 登录令牌 |
| `SessionId` | `string` | 是 | `SessionId` | 会话 ID |
| `LoginRegionId` | `string` | 否 | `LoginRegionId` | 登录区域 ID |
| `TaskId` | `string` | 是 | `TaskId` | 任务 ID |

**返回值**:

| 类型 | 说明 |
|------|------|
| `*GetOperationTaskResp` | 响应包含 `RequestId` 和 `OperationTask`（`OperationTask` 指针） |
| `error` | `LoginToken`、`SessionId` 或 `TaskId` 为空时返回参数校验错误；其他情况返回 `*model.APIError` 或 `*model.SDKError` |

**功能描述**: 查询单个技能操作任务的状态。

**前置条件**: 已通过认证流程获取有效的 `LoginToken` 和 `SessionId`。

**OperationTask 响应字段**:

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `TaskId` | `string` | 任务 ID |
| `SkillId` | `string` | 技能 ID |
| `OperationType` | `string` | 操作类型 |
| `OperationStatus` | `string` | 操作状态 |
| `ErrorMsg` | `string` | 错误信息 |
| `GmtComplete` | `string` | 完成时间 |
| `SkillName` | `string` | 技能名称 |

---

### 8. BatchGetOperationTask

```go
func (c *AnonymousClient) BatchGetOperationTask(ctx context.Context, req *BatchGetOperationTaskReq) (*BatchGetOperationTaskResp, error)
```

| 属性 | 值 |
|------|-----|
| **所属客户端** | `AnonymousClient` (匿名客户端) |
| **HTTP 方法** | `POST` |
| **API Action** | `BatchGetOperationTask` |
| **API Version** | `2025-07-30` |
| **Content-Type** | `application/x-www-form-urlencoded` |

**输入参数** (`*BatchGetOperationTaskReq`):

| 字段名 | 类型 | 必填 | 映射到 API 参数 | 说明 |
|--------|------|------|-----------------|------|
| `LoginToken` | `string` | 是 | `LoginToken` | 登录令牌 |
| `SessionId` | `string` | 是 | `SessionId` | 会话 ID |
| `LoginRegionId` | `string` | 否 | `LoginRegionId` | 登录区域 ID |
| `TaskIds` | `[]string` | 否 | `TaskIds.1`, `TaskIds.2`, ... | 任务 ID 列表 |

**返回值**:

| 类型 | 说明 |
|------|------|
| `*BatchGetOperationTaskResp` | 响应包含 `RequestId` 和 `OperationTasks`（`OperationTask` 数组） |
| `error` | `LoginToken` 或 `SessionId` 为空时返回参数校验错误；其他情况返回 `*model.APIError` 或 `*model.SDKError` |

**功能描述**: 批量查询多个技能操作任务的状态。

**前置条件**: 已通过认证流程获取有效的 `LoginToken` 和 `SessionId`。

---

## 数组参数序列化

Skill API 中使用了阿里云 POP API 标准的数组参数序列化方式：

```go
// 数组: []string{"skill-001", "skill-002", "skill-003"}
// 序列化为:
//   SkillIds.1=skill-001
//   SkillIds.2=skill-002
//   SkillIds.3=skill-003
```

**实现伪代码**:

```go
// 序列化 SkillIds
for i, id := range req.SkillIds {
    params[fmt.Sprintf("SkillIds.%d", i+1)] = id
}

// 序列化 SkillNames
for i, name := range req.SkillNames {
    params[fmt.Sprintf("SkillNames.%d", i+1)] = name
}

// 序列化 TaskIds
for i, taskId := range req.TaskIds {
    params[fmt.Sprintf("TaskIds.%d", i+1)] = taskId
}
```

---

## 伪代码示例

### 查询技能列表

```go
// 前提: 已通过认证获取 LoginToken 和 SessionId
anonClient := cloudapi.NewAnonymousClient(endpoint, 30*time.Second)

ctx := context.Background()

// 查询所有技能（分页）
listReq := &cloudapi.ListSkillsReq{
    LoginToken: loginToken,
    SessionId:  sessionID,
    PageNumber: 1,
    PageSize:   20,
}

listResp, err := anonClient.ListSkills(ctx, listReq)
if err != nil {
    log.Fatalf("ListSkills failed: %v", err)
}

fmt.Printf("Total Skills: %d\n", len(listResp.Skills))
for _, skill := range listResp.Skills {
    fmt.Printf("  - Name: %s, ID: %s, Category: %s\n",
        skill.SkillName,
        skill.SkillId,
        skill.CategoryName,
    )
}
```

### 查询单个技能详情

```go
// 查询指定技能的详细信息
getReq := &cloudapi.GetSkillReq{
    LoginToken: loginToken,
    SessionId:  sessionID,
    SkillId:    "skill-12345",
}

skillResp, err := anonClient.GetSkill(ctx, getReq)
if err != nil {
    log.Fatalf("GetSkill failed: %v", err)
}

skill := skillResp.Skill
fmt.Printf("Skill: %s\n", skill.DisplayName)
fmt.Printf("  Description: %s\n", skill.Description)
fmt.Printf("  Version: %s\n", skill.DefaultVersion)
fmt.Printf("  Category: %s\n", skill.CategoryName)
fmt.Printf("  Supplier: %s\n", skill.SupplierType)
```

### 查询技能分类列表

```go
// 查询所有技能分类
catReq := &cloudapi.ListCategoriesReq{
    LoginToken: loginToken,
    SessionId:  sessionID,
}

catResp, err := anonClient.ListCategories(ctx, catReq)
if err != nil {
    log.Fatalf("ListCategories failed: %v", err)
}

fmt.Printf("Categories:\n")
for _, cat := range catResp.Categories {
    fmt.Printf("  - %s (ID: %s)\n", cat.CategoryName, cat.CategoryId)
}
```

### 查询已安装技能列表

```go
// 查询当前用户已安装的技能
installedReq := &cloudapi.ListInstalledSkillsReq{
    LoginToken: loginToken,
    SessionId:  sessionID,
    DesktopId:  "desktop-12345",  // 可选，按桌面过滤
}

installedResp, err := anonClient.ListInstalledSkills(ctx, installedReq)
if err != nil {
    log.Fatalf("ListInstalledSkills failed: %v", err)
}

fmt.Printf("Installed Skills: %d\n", len(installedResp.InstalledSkills))
for _, skill := range installedResp.InstalledSkills {
    fmt.Printf("  - %s (v%s), Enabled: %v\n",
        skill.SkillName,
        skill.Version,
        skill.UserEnabled,
    )
    fmt.Printf("    Installed: %s, Status: %s\n",
        skill.GmtInstalled,
        skill.OperationStatus,
    )
}
```

### 启用/禁用技能

```go
// 启用多个技能
enableReq := &cloudapi.SetSkillEnabledReq{
    LoginToken:   loginToken,
    SessionId:    sessionID,
    SkillNames:   []string{"skill-001", "skill-002"},
    Enabled:      true,
}

enableResp, err := anonClient.SetSkillEnabled(ctx, enableReq)
if err != nil {
    log.Fatalf("SetSkillEnabled failed: %v", err)
}

fmt.Printf("Task IDs: %v\n", enableResp.Data.TaskIds)

// 后续可以通过 GetOperationTask 或 BatchGetOperationTask 查询任务状态
```

### 查询操作任务状态

```go
// 查询单个任务状态
taskReq := &cloudapi.GetOperationTaskReq{
    LoginToken: loginToken,
    SessionId:  sessionID,
    TaskId:     "task-12345",
}

taskResp, err := anonClient.GetOperationTask(ctx, taskReq)
if err != nil {
    log.Fatalf("GetOperationTask failed: %v", err)
}

task := taskResp.OperationTask
fmt.Printf("Task: %s\n", task.TaskId)
fmt.Printf("  Skill: %s (%s)\n", task.SkillName, task.SkillId)
fmt.Printf("  Type: %s, Status: %s\n", task.OperationType, task.OperationStatus)
if task.ErrorMsg != "" {
    fmt.Printf("  Error: %s\n", task.ErrorMsg)
}
if task.GmtComplete != "" {
    fmt.Printf("  Completed: %s\n", task.GmtComplete)
}
```

### 批量查询任务状态

```go
// 批量查询多个任务的状态
batchReq := &cloudapi.BatchGetOperationTaskReq{
    LoginToken: loginToken,
    SessionId:  sessionID,
    TaskIds:    []string{"task-001", "task-002", "task-003"},
}

batchResp, err := anonClient.BatchGetOperationTask(ctx, batchReq)
if err != nil {
    log.Fatalf("BatchGetOperationTask failed: %v", err)
}

fmt.Printf("Tasks:\n")
for _, task := range batchResp.OperationTasks {
    fmt.Printf("  - %s: %s (%s)\n",
        task.TaskId,
        task.OperationStatus,
        task.SkillName,
    )
}
```

---

## 错误处理

### 参数校验

```go
// ListSkills 参数校验
_, err := anonClient.ListSkills(ctx, &cloudapi.ListSkillsReq{
    LoginToken: "",  // 空的 LoginToken
    SessionId:  sessionID,
})
// 错误: "appstream: ListSkills: LoginToken is required"

_, err = anonClient.ListSkills(ctx, &cloudapi.ListSkillsReq{
    LoginToken: loginToken,
    SessionId:  "",    // 空的 SessionId
})
// 错误: "appstream: ListSkills: SessionId is required"

// GetSkill 参数校验
_, err := anonClient.GetSkill(ctx, &cloudapi.GetSkillReq{
    LoginToken: loginToken,
    SessionId:  sessionID,
    SkillId:    "",    // 空的 SkillId
})
// 错误: "appstream: GetSkill: SkillId is required"

// GetOperationTask 参数校验
_, err := anonClient.GetOperationTask(ctx, &cloudapi.GetOperationTaskReq{
    LoginToken: loginToken,
    SessionId:  sessionID,
    TaskId:     "",    // 空的 TaskId
})
// 错误: "appstream: GetOperationTask: TaskId is required"
```

### API 错误处理

```go
skillResp, err := anonClient.ListSkills(ctx, req)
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

1. **API 版本**: 所有 Skill API 都使用 `2025-07-30` 版本，这是 ecd 服务的最新版本。

2. **数组索引从 1 开始**: 阿里云 POP API 的数组参数索引从 1 开始（非 0），如 `SkillIds.1` 而非 `SkillIds.0`。

3. **异步操作**: `SetSkillEnabled` 是异步操作，返回任务 ID 列表。需要通过 `GetOperationTask` 或 `BatchGetOperationTask` 查询任务执行状态。

4. **布尔值序列化**: `SetSkillEnabled` 中的 `Enabled` 字段会被序列化为字符串 `"true"` 或 `"false"`。

5. **分页参数**: `ListSkills` 支持分页，`PageSize` 和 `PageNumber` 都大于 0 时才会添加到请求参数中。

6. **标签类型差异**: 
   - `SkillTag`（用于 ListSkills 和 GetSkill）包含 `TagId`、`TagValue`、`TagType` 三个字段
   - `InstalledSkillTag`（用于 ListInstalledSkills）只包含 `TagId`、`TagValue` 两个字段，没有 `TagType`

7. **认证依赖**: 所有 Skill API 都依赖认证流程获取的 `LoginToken` 和 `SessionId`，必须先完成认证流程才能调用。

8. **文件分离**: Skill 相关的 API 方法都定义在独立的 `skill_api.go` 文件中，与 Agent 相关的 API（`agent_api.go`）分离。

9. **类型定义**: 所有 Skill 相关的类型定义都在 `types.go` 文件中，包含请求结构体、响应结构体和数据类型。
