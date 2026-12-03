# SkillManager 模块文档

## 文件概述

**对应源文件**: `wuying-sdk-go/manager/skill_manager.go`

`skill_manager.go` 定义了独立的 `SkillManager` 结构体和 `BuildSkillManager` 构建函数，提供了 6 个对外高层 API 方法：分类列表查询、已安装技能查询、技能启用/禁用、Agent 授权技能列表、企业安装/卸载技能。

`SkillManager` 是独立的结构体，与 `SingleAgentManager` 完全解耦，不依赖 Agent/IM 组件。

所有方法均支持同步和异步两种调用模式，通过 `CallOption` 参数控制。

**对外暴露的 API**:
- `ListCategories` — 获取所有技能分类
- `ListInstalledSkills` — 查询已安装的技能
- `SetSkillEnabled` — 启用/禁用技能（内置自动轮询）
- `ListAgentAuthedSkills` — 获取 Agent 授权的技能列表
- `EntInstallSkills` — 企业安装技能（内置自动轮询）
- `EntUninstallSkills` — 企业卸载技能（内置自动轮询）

---

## 结构体定义

```go
type SkillManager struct{}
```

### BuildSkillManager()

```go
func BuildSkillManager(ctx context.Context, opts ...CallOption) (*SkillManager, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *SkillManager | 初始化完成的 SkillManager；异步模式下返回 nil |
| error | 错误信息；异步模式或成功时返回 nil |

**功能描述**: 创建新的 SkillManager 实例。轻量级构建，无需 Agent/IM/Session 初始化。

---

## 方法说明

### ListCategories()

```go
func (m *SkillManager) ListCategories(ctx context.Context, req *ListCategoriesRequest, opts ...CallOption) ([]*model.SkillCategory, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *ListCategoriesRequest | 请求参数（当前无字段，可传 nil） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| []*model.SkillCategory | 技能分类列表；异步模式下返回 nil |
| error | 错误信息；异步模式或成功时返回 nil |

**功能描述**: 获取所有可用的技能分类列表。

**关键流程**:

1. 解析 `CallOption`，提取异步回调（如果存在）
2. **同步模式**: 调用 `container.SkillService().ListCategories(ctx)` 并返回结果
3. **异步模式**: 在 goroutine 中执行，通过 `callback(categories, err)` 返回结果，方法立即返回 `(nil, nil)`

---

### ListInstalledSkills()

```go
func (m *SkillManager) ListInstalledSkills(ctx context.Context, req *ListInstalledSkillsRequest, opts ...CallOption) ([]*model.InstalledSkill, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *ListInstalledSkillsRequest | 请求参数（包含 RuntimeId 和可选过滤参数） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| []*model.InstalledSkill | 已安装技能列表；异步模式下返回 nil |
| error | 错误信息；异步模式或成功时返回 nil |

**功能描述**: 查询已安装的技能列表，支持按分类 ID 和技能名称过滤。参数优先使用 `RuntimeId`，若未设置则 fallback 到 `DesktopID`。

**关键流程**:

1. 校验 `req` 不为 nil，否则返回 `"wuying: ListInstalledSkills: request is nil"` 错误
2. 解析 `CallOption`，提取异步回调（如果存在）
3. **同步模式**: 优先使用 `req.RuntimeId`，若为空则 fallback 到 `req.DesktopID`，然后调用 `container.SkillService().ListInstalledSkills(ctx, identityId, req.CategoryID, req.SkillName)` 并返回结果
4. **异步模式**: 在 goroutine 中执行，通过 `callback(skills, err)` 返回结果

---

### SetSkillEnabled()

```go
func (m *SkillManager) SetSkillEnabled(ctx context.Context, req *SetSkillEnabledRequest, opts ...CallOption) ([]*model.OperationTask, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *SetSkillEnabledRequest | 请求参数（包含技能名称和启用状态） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| []*model.OperationTask | 最终操作任务结果列表（包含状态）；异步模式下返回 nil |
| error | 错误信息；异步模式或成功时返回 nil |

**功能描述**: 批量启用或禁用技能，内部自动轮询等待所有操作完成后返回最终结果。调用方无需手动查询操作任务状态。

**内部机制**: Manager 层委托给 `SkillService.SetSkillEnabledAndWait()`，该方法会：
1. 调用 API 发起启用/禁用请求，获取任务 ID
2. 自动轮询操作任务状态，直到所有任务达到终态（success/failed）
3. 返回包含最终状态的 `OperationTask` 列表

**关键流程**:

1. 校验 `req` 不为 nil，否则返回 `"wuying: SetSkillEnabled: request is nil"` 错误
2. 校验 `req.SkillNames` 不为空，否则返回 `"wuying: SetSkillEnabled: SkillNames is required"` 错误
3. 解析 `CallOption`，提取异步回调（如果存在）
4. **同步模式**: 优先使用 `req.RuntimeId`，若为空则 fallback 到 `req.DesktopID`，然后调用 `container.SkillService().SetSkillEnabledAndWait(ctx, identityId, req.SkillNames, req.Enabled)` 并返回结果
5. **异步模式**: 在 goroutine 中执行，通过 `callback(tasks, err)` 返回结果

---

### ListAgentAuthedSkills()

```go
func (m *SkillManager) ListAgentAuthedSkills(ctx context.Context, req *ListAgentAuthedSkillsRequest, opts ...CallOption) (*model.ListAgentAuthedSkillsResult, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *ListAgentAuthedSkillsRequest | 请求参数（可传 nil，内部创建空请求） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| *model.ListAgentAuthedSkillsResult | Agent 授权技能结果；异步模式下返回 nil |
| error | 错误信息；异步模式或成功时返回 nil |

**功能描述**: 获取指定 Agent 授权的技能列表。支持通过 `AgentPlatform` 和 `AgentProvider` 参数过滤不同平台和提供商的技能。

**关键流程**:

1. 如果 `req` 为 nil，创建空的 `ListAgentAuthedSkillsRequest{}`
2. 解析 `CallOption`，提取异步回调（如果存在）
3. **同步模式**: 调用 `container.SkillService().ListAgentAuthedSkills(ctx, req.RuntimeId, req.AgentPlatform, req.AgentProvider)` 并返回结果
4. **异步模式**: 在 goroutine 中执行，通过 `callback(result, err)` 返回结果

---

### EntInstallSkills()

```go
func (m *SkillManager) EntInstallSkills(ctx context.Context, req *EntInstallSkillsRequest, opts ...CallOption) ([]*model.OperationTask, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *EntInstallSkillsRequest | 请求参数（包含技能 ID 列表） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| []*model.OperationTask | 操作任务结果列表；异步模式下返回 nil |
| error | 错误信息；异步模式或成功时返回 nil |

**功能描述**: 为企业安装指定技能，内部自动轮询等待所有操作完成后返回最终结果。

**关键流程**:

1. 校验 `req` 不为 nil，否则返回错误
2. 校验 `req.SkillIDs` 不为空，否则返回错误
3. 解析 `CallOption`，提取异步回调
4. **同步模式**: 调用 `container.SkillService().EntInstallSkillsAndWait(ctx, req.RuntimeId, req.SkillIDs)` 并返回结果
5. **异步模式**: 在 goroutine 中执行，通过 `callback(tasks, err)` 返回结果

---

### EntUninstallSkills()

```go
func (m *SkillManager) EntUninstallSkills(ctx context.Context, req *EntUninstallSkillsRequest, opts ...CallOption) ([]*model.OperationTask, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| ctx | context.Context | 上下文 |
| req | *EntUninstallSkillsRequest | 请求参数（包含技能卸载信息列表） |
| opts | ...CallOption | 调用选项（支持异步模式） |

**返回值**:

| 类型 | 说明 |
|------|------|
| []*model.OperationTask | 操作任务结果列表；异步模式下返回 nil |
| error | 错误信息；异步模式或成功时返回 nil |

**功能描述**: 为企业卸载指定技能，内部自动轮询等待所有操作完成后返回最终结果。

**关键流程**:

1. 校验 `req` 不为 nil，否则返回错误
2. 校验 `req.SkillInfos` 不为空，否则返回错误
3. 解析 `CallOption`，提取异步回调
4. **同步模式**: 调用 `container.SkillService().EntUninstallSkillsAndWait(ctx, req.RuntimeId, req.SkillInfos)` 并返回结果
5. **异步模式**: 在 goroutine 中执行，通过 `callback(tasks, err)` 返回结果

---

## Request 类型定义

以下请求类型定义于 `manager/types.go` 文件中：

### ListCategoriesRequest

```go
type ListCategoriesRequest struct {
    // No parameters needed
}
```

**说明**: 获取分类列表的请求参数。当前无需任何参数。

---

### ListInstalledSkillsRequest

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

### SetSkillEnabledRequest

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

**说明**: 启用或禁用技能的请求参数。`SkillNames` 为必填项。优先使用 `RuntimeId`，若未设置则 fallback 到 `DesktopID`。

---

### ListAgentAuthedSkillsRequest

```go
type ListAgentAuthedSkillsRequest struct {
    RuntimeId     string `json:"runtime_id"`               // Required: Agent 的 RuntimeId
    AgentPlatform string `json:"agent_platform,omitempty"`
    AgentProvider string `json:"agent_provider,omitempty"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 说明 |
|------|------|----------|------|------|
| RuntimeId | string | runtime_id | 是 | Agent 的运行时 ID（用于统一封装底层 IdentityId/DesktopId） |
| AgentPlatform | string | agent_platform | 否 | Agent 平台，如 "ENTERPRISE", "ENTERPRISE_JVS" |
| AgentProvider | string | agent_provider | 否 | Agent 提供商，如 "OpenClaw", "JVSClaw" |

---

### EntInstallSkillsRequest

```go
type EntInstallSkillsRequest struct {
    RuntimeId string   `json:"runtime_id"` // Required: Agent 的 RuntimeId
    SkillIDs  []string `json:"skill_ids"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 说明 |
|------|------|----------|------|------|
| RuntimeId | string | runtime_id | 是 | Agent 的运行时 ID（用于统一封装底层 IdentityId/DesktopId） |
| SkillIDs | []string | skill_ids | 是 | 要安装的技能 ID 列表 |

---

### EntUninstallSkillsRequest

```go
type EntUninstallSkillsRequest struct {
    RuntimeId  string                     `json:"runtime_id"`  // Required: Agent 的 RuntimeId
    SkillInfos []model.UninstallSkillInfo `json:"skill_infos"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 说明 |
|------|------|----------|------|------|
| RuntimeId | string | runtime_id | 是 | Agent 的运行时 ID（用于统一封装底层 IdentityId/DesktopId） |
| SkillInfos | []model.UninstallSkillInfo | skill_infos | 是 | 要卸载的技能信息列表 |

---

## 同步/异步调用模式

所有 Skill Manager 方法均支持通过 `CallOption` 切换同步/异步模式：

### 同步模式（默认）

不传入 `WithAsync` 选项时，方法会阻塞等待结果返回。

```
categories, err := mgr.ListCategories(ctx, nil)
```

### 异步模式

传入 `WithAsync(callback)` 选项时，方法在后台 goroutine 中执行，立即返回 `(nil, nil)`，完成后通过 callback 返回结果。

```
mgr.ListCategories(ctx, nil, manager.WithAsync(func(result interface{}, err error) {
    categories := result.([]*model.SkillCategory)
    // 处理结果
}))
```

---

## 伪代码示例

### 获取分类列表（同步）

```
ctx = context.Background()

categories, err = mgr.ListCategories(ctx, nil)
if err != nil {
    print("获取分类失败:", err)
    return
}

for _, c := range categories {
    print("分类:", c.CategoryName, "ID:", c.CategoryId)
}
```

### 获取分类列表（异步）

```
mgr.ListCategories(ctx, nil, manager.WithAsync(func(result interface{}, err error) {
    if err != nil {
        print("获取分类失败:", err)
        return
    }
    categories := result.([]*model.SkillCategory)
    for _, c := range categories {
        print("分类:", c.CategoryName)
    }
}))

print("请求已发起，等待回调...")
```

### 启用技能（同步）

```
req = &manager.SetSkillEnabledRequest{
    SkillNames: []string{"skill_a", "skill_b"},
    Enabled:    true,
}

tasks, err = mgr.SetSkillEnabled(ctx, req)
if err != nil {
    print("启用技能失败:", err)
    return
}

for _, task := range tasks {
    print("任务:", task.TaskId, "状态:", task.OperationStatus)
}
```

### 禁用技能（异步）

```
req = &manager.SetSkillEnabledRequest{
    RuntimeId:  "runtime-001",
    SkillNames: []string{"skill_a"},
    Enabled:    false,
}

mgr.SetSkillEnabled(ctx, req, manager.WithAsync(func(result interface{}, err error) {
    if err != nil {
        print("禁用技能失败:", err)
        return
    }
    tasks := result.([]*model.OperationTask)
    for _, task := range tasks {
        print("任务:", task.TaskId, "状态:", task.OperationStatus)
    }
}))
```

### 完整使用流程

```
// 1. 获取 SkillManager（轻量级，无需 Agent/IM 初始化）
mgr, err = client.BuildSkillManager(ctx)
if err != nil { ... }

// 2. 获取分类列表
categories, _ = mgr.ListCategories(ctx, nil)

// 3. 查询已安装技能
installedSkills, _ = mgr.ListInstalledSkills(ctx, &manager.ListInstalledSkillsRequest{
    RuntimeId: "runtime-xxx",
})

// 4. 启用指定技能（自动等待完成）
tasks, _ = mgr.SetSkillEnabled(ctx, &manager.SetSkillEnabledRequest{
    RuntimeId:  "runtime-xxx",
    SkillNames: []string{"skill_a"},
    Enabled:    true,
})
for _, task := range tasks {
    print("任务:", task.TaskId, "状态:", task.OperationStatus)
}
// 无需手动查询操作状态，SetSkillEnabled 已自动轮询至完成

// 查看 Agent 授权的技能列表（指定平台和提供商）
result, _ = mgr.ListAgentAuthedSkills(ctx, &manager.ListAgentAuthedSkillsRequest{
    RuntimeId:     "runtime-xxx",
    AgentPlatform: "ENTERPRISE",
    AgentProvider: "OpenClaw",
})
for _, skill := range result.Skills {
    print("技能:", skill.DisplayName)
}
```

---

## 注意事项

1. **方法归属**: 所有 Skill 方法都定义在独立的 `SkillManager` 上，与 `SingleAgentManager` 完全解耦，不依赖 Agent/IM 组件
2. **对外暴露 6 个 API**: `ListCategories`、`ListInstalledSkills`、`SetSkillEnabled`、`ListAgentAuthedSkills`、`EntInstallSkills`、`EntUninstallSkills`
3. **req nil 处理**: `ListCategories` 和 `ListAgentAuthedSkills` 允许 `req` 为 nil（内部会创建空请求），但 `ListInstalledSkills`、`SetSkillEnabled`、`EntInstallSkills`、`EntUninstallSkills` 要求 `req` 不为 nil
4. **参数校验**: `SetSkillEnabled` 在方法开头进行参数校验，如果 `req` 为 nil 或 `SkillNames` 为空会立即返回错误，不会进入异步流程
5. **异步回调线程安全**: 异步回调在独立 goroutine 中执行，业务层需要注意线程安全
6. **自动轮询**: `SetSkillEnabled`、`EntInstallSkills`、`EntUninstallSkills` 内部自动轮询直到所有操作任务完成，调用方无需手动查询任务状态
