# SkillRoutes 逻辑文档

## 文件概述

`skill_routes.go` 实现了与技能（Skill）相关的路由方法，包括获取技能详情、技能列表查询、已安装技能查询、分类列表查询、技能启用/禁用以及操作任务状态查询。这些方法通过独立的 `SkillRouter` 结构体提供，根据认证类型将请求分发到对应的后端 API（如阿里云 CloudAPI）。当前仅支持 `AuthTypeAuthCode` 认证类型。

**文件路径**: `internal/router/skill_routes.go`

## 依赖导入

```go
import (
    "context"
    "fmt"
    "log/slog"

    internalauth "github.com/aliyun/wuying-sdk-go/internal/auth"
    "github.com/aliyun/wuying-sdk-go/internal/integrate/cloudapi"
    "github.com/aliyun/wuying-sdk-go/internal/interfaces"
    "github.com/aliyun/wuying-sdk-go/model"
)
```

## 结构体定义

```go
type SkillRouter struct {
    container   interfaces.Container
    authChecker *AuthChecker
    logger      *slog.Logger
}

func NewSkillRouter(c interfaces.Container) *SkillRouter
```

`SkillRouter` 是独立的路由结构体，与 `CapabilityRouter` 完全解耦。它持有自己的 `Container`、`AuthChecker` 和 `logger`（module=skill-router），不依赖 Agent/IM 组件。

## 方法签名和说明

### GetSkill

```go
func (r *SkillRouter) GetSkill(ctx context.Context, skillID string, skillChannel string) (*model.SkillInfo, error)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `ctx context.Context` — 请求上下文<br>`skillID string` — 技能唯一标识<br>`skillChannel string` — 技能渠道 |
| **返回值** | `*model.SkillInfo` — 技能详情（如果技能不存在则为 nil）<br>`error` — 错误信息 |
| **功能描述** | 获取指定技能的详细信息。通过 AuthCode 凭证调用 `GetSkill` API，将响应数据通过 `convertSkillInfo` 转换为 SDK 的 `model.SkillInfo` 结构 |

#### 处理流程

1. 从容器获取凭证并确定认证类型
2. 通过 `AuthChecker` 检查 `CapGetSkill` 权限
3. 如果是 `AuthTypeAuthCode`：
   - 类型断言获取 `AuthCodeCredential`
   - 调用 `SkillMgmtClient().GetSkill()`
   - 如果 `resp.Skill` 为 nil，返回 `(nil, nil)`
   - 通过 `convertSkillInfo` 将 API 响应转换为 `model.SkillInfo`
4. 其他认证类型返回 `errNotImplemented`

---

### ListSkills

```go
func (r *SkillRouter) ListSkills(ctx context.Context, skillIDs []string, supplierType, skillChannel, categoryId, filter string, pageSize, pageNumber int32) ([]*model.SkillItem, error)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `ctx context.Context` — 请求上下文<br>`skillIDs []string` — 技能 ID 列表（可选过滤）<br>`supplierType string` — 供应商类型过滤，如 "WUYING"、"TENANT"（可选）<br>`skillChannel string` — 技能渠道过滤，如 "ENTERPRISE"（可选）<br>`categoryId string` — 分类 ID 过滤（可选）<br>`filter string` — 模糊搜索关键词（可选）<br>`pageSize int32` — 每页大小<br>`pageNumber int32` — 页码 |
| **返回值** | `[]*model.SkillItem` — 技能列表<br>`error` — 错误信息 |
| **功能描述** | 获取技能列表，支持按技能 ID、供应商类型、技能渠道、分类 ID 过滤，以及模糊搜索和分页。通过 AuthCode 凭证调用 `ListSkills` API，将响应数据通过 `convertSkillItem` 逐个转换为 SDK 的 `model.SkillItem` 结构 |

#### 处理流程

1. 从容器获取凭证并确定认证类型
2. 通过 `AuthChecker` 检查 `CapListSkills` 权限
3. 如果是 `AuthTypeAuthCode`：
   - 类型断言获取 `AuthCodeCredential`
   - 调用 `SkillMgmtClient().ListSkills()`
   - 遍历 `resp.Skills`，通过 `convertSkillItem` 逐个转换
4. 其他认证类型返回 `errNotImplemented`

---

### ListInstalledSkills

```go
func (r *SkillRouter) ListInstalledSkills(ctx context.Context, identityId, categoryID, skillName string) ([]*model.InstalledSkill, error)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `ctx context.Context` — 请求上下文<br>`identityId string` — 身份 ID（由 Manager 层的 RuntimeId/DesktopID 统一映射而来）<br>`categoryID string` — 分类 ID（可选过滤）<br>`skillName string` — 技能名称（可选过滤） |
| **返回值** | `[]*model.InstalledSkill` — 已安装技能列表<br>`error` — 错误信息 |
| **功能描述** | 获取已安装的技能列表，支持按分类和技能名称过滤。通过 AuthCode 凭证调用 `ListInstalledSkills` API，将响应数据通过 `convertInstalledSkill` 逐个转换 |

#### 处理流程

1. 从容器获取凭证并确定认证类型
2. 通过 `AuthChecker` 检查 `CapListInstalledSkills` 权限
3. 如果是 `AuthTypeAuthCode`：
   - 类型断言获取 `AuthCodeCredential`
   - 调用 `SkillMgmtClient().ListInstalledSkills()`
   - 遍历 `resp.InstalledSkills`，通过 `convertInstalledSkill` 逐个转换
4. 其他认证类型返回 `errNotImplemented`

---

### ListCategories

```go
func (r *SkillRouter) ListCategories(ctx context.Context) ([]*model.SkillCategory, error)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `ctx context.Context` — 请求上下文 |
| **返回值** | `[]*model.SkillCategory` — 技能分类列表<br>`error` — 错误信息 |
| **功能描述** | 获取所有可用的技能分类。通过 AuthCode 凭证调用 `ListCategories` API，直接构造 `model.SkillCategory` 结构 |

#### 处理流程

1. 从容器获取凭证并确定认证类型
2. 通过 `AuthChecker` 检查 `CapListCategories` 权限
3. 如果是 `AuthTypeAuthCode`：
   - 类型断言获取 `AuthCodeCredential`
   - 调用 `SkillMgmtClient().ListCategories()`
   - 遍历 `resp.Categories`，直接构造 `model.SkillCategory`
4. 其他认证类型返回 `errNotImplemented`

---

### SetSkillEnabled

```go
func (r *SkillRouter) SetSkillEnabled(ctx context.Context, identityId string, skillNames []string, enabled bool) ([]string, error)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `ctx context.Context` — 请求上下文<br>`identityId string` — 身份 ID（由 Manager 层的 RuntimeId/DesktopID 统一映射而来）<br>`skillNames []string` — 技能名称列表<br>`enabled bool` — true 启用 / false 禁用 |
| **返回值** | `[]string` — 异步操作任务 ID 列表（如果 resp.Data 为 nil 则返回 nil）<br>`error` — 错误信息 |
| **功能描述** | 批量启用或禁用技能，返回异步操作任务 ID 列表用于追踪操作状态 |

#### 处理流程

1. 从容器获取凭证并确定认证类型
2. 通过 `AuthChecker` 检查 `CapSetSkillEnabled` 权限
3. 如果是 `AuthTypeAuthCode`：
   - 类型断言获取 `AuthCodeCredential`
   - 调用 `SkillMgmtClient().SetSkillEnabled()`
   - 如果 `resp.Data` 为 nil，返回 `(nil, nil)`
   - 返回 `resp.Data.TaskIds`
4. 其他认证类型返回 `errNotImplemented`

---

### GetOperationTask

```go
func (r *SkillRouter) GetOperationTask(ctx context.Context, taskID string) (*model.OperationTask, error)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `ctx context.Context` — 请求上下文<br>`taskID string` — 任务 ID |
| **返回值** | `*model.OperationTask` — 操作任务状态（如果不存在则为 nil）<br>`error` — 错误信息 |
| **功能描述** | 查询单个技能操作任务的状态。通过 `convertOperationTask` 转换为 SDK 的 `model.OperationTask` 结构 |

#### 处理流程

1. 从容器获取凭证并确定认证类型
2. 通过 `AuthChecker` 检查 `CapGetOperationTask` 权限
3. 如果是 `AuthTypeAuthCode`：
   - 类型断言获取 `AuthCodeCredential`
   - 调用 `SkillMgmtClient().GetOperationTask()`
   - 如果 `resp.OperationTask` 为 nil，返回 `(nil, nil)`
   - 通过 `convertOperationTask` 转换
4. 其他认证类型返回 `errNotImplemented`

---

### BatchGetOperationTask

```go
func (r *SkillRouter) BatchGetOperationTask(ctx context.Context, taskIDs []string) ([]*model.OperationTask, error)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `ctx context.Context` — 请求上下文<br>`taskIDs []string` — 任务 ID 列表 |
| **返回值** | `[]*model.OperationTask` — 操作任务状态列表<br>`error` — 错误信息 |
| **功能描述** | 批量查询技能操作任务的状态。通过 `convertOperationTask` 逐个转换 |

#### 处理流程

1. 从容器获取凭证并确定认证类型
2. 通过 `AuthChecker` 检查 `CapBatchGetOperationTask` 权限
3. 如果是 `AuthTypeAuthCode`：
   - 类型断言获取 `AuthCodeCredential`
   - 调用 `SkillMgmtClient().BatchGetOperationTask()`
   - 遍历 `resp.OperationTasks`，通过 `convertOperationTask` 逐个转换
4. 其他认证类型返回 `errNotImplemented`

---

### ListAgentAuthedSkills

```go
func (r *SkillRouter) ListAgentAuthedSkills(ctx context.Context, identityId string, agentPlatform string, agentProvider string) (*model.ListAgentAuthedSkillsResult, error)
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `ctx context.Context` — 请求上下文<br>`identityId string` — 身份 ID（桌面 ID）<br>`agentPlatform string` — Agent 平台（可选），如 "ENTERPRISE", "ENTERPRISE_JVS"<br>`agentProvider string` — Agent 提供商（可选），如 "OpenClaw", "JVSClaw" |
| **返回值** | `*model.ListAgentAuthedSkillsResult` — 包含 Skills 列表和 TotalCount<br>`error` — 错误信息 |
| **功能描述** | 获取指定身份已授权的技能列表。通过 AuthCode 凭证调用 `ListIdentityAuthedSkills` API，将响应数据转换为 SDK 的 `model.ListAgentAuthedSkillsResult` 结构 |

#### 处理流程

1. 从容器获取凭证并确定认证类型
2. 通过 `AuthChecker` 检查 `CapListAgentAuthedSkills` 权限
3. 如果是 `AuthTypeAuthCode`：
   - 类型断言获取 `AuthCodeCredential`
   - 调用 `SkillMgmtClient().ListIdentityAuthedSkills()` ，传入 identityId、agentPlatform、agentProvider
   - 将 `AuthedSkillItem` 列表转换为 `model.AuthedSkill` 并返回
4. 其他认证类型返回 `errNotImplemented`

---

## 权限检查映射

所有 Skill 路由方法的 Capability 与 AuthType 映射关系如下（定义于 `auth_checker.go`）：

| Capability | 允许的 AuthType | 对应方法 |
|------------|-----------------|----------|
| `CapGetSkill` | `AuthTypeAuthCode` | `GetSkill` |
| `CapListSkills` | `AuthTypeAuthCode` | `ListSkills` |
| `CapListInstalledSkills` | `AuthTypeAuthCode` | `ListInstalledSkills` |
| `CapListCategories` | `AuthTypeAuthCode` | `ListCategories` |
| `CapSetSkillEnabled` | `AuthTypeAuthCode` | `SetSkillEnabled` |
| `CapGetOperationTask` | `AuthTypeAuthCode` | `GetOperationTask` |
| `CapBatchGetOperationTask` | `AuthTypeAuthCode` | `BatchGetOperationTask` |

| `CapListAgentAuthedSkills` | `AuthTypeAuthCode` | `ListAgentAuthedSkills` |

权限检查流程统一为：

```
Skill 请求
    -> credential = r.container.Credential()
    -> authType = credential.Type()
    -> r.authChecker.Check(CapXxx, authType)
        -> 检查 permissionMatrix["Xxx"]
        -> 允许: [AuthTypeAuthCode]
            -> authType == AuthTypeAuthCode -> 通过
            -> authType != AuthTypeAuthCode -> 拒绝
    -> 通过后执行 AuthCode 特定逻辑
```

## 类型转换说明

文件中定义了以下类型转换辅助函数，将 CloudAPI 响应类型转换为 SDK Model 类型：

| 转换函数 | 源类型 | 目标类型 |
|----------|--------|----------|
| `convertSkillInfo` | `*cloudapi.SkillInfo` | `*model.SkillInfo` |
| `convertSkillTags` | `[]cloudapi.SkillTag` | `[]model.SkillTag` |
| `convertSkillItem` | `*cloudapi.SkillItem` | `*model.SkillItem` |
| `convertInstalledSkill` | `*cloudapi.InstalledSkillItem` | `*model.InstalledSkill` |
| `convertInstalledSkillTags` | `[]cloudapi.InstalledSkillTag` | `[]model.SkillTag` |
| `convertOperationTask` | `*cloudapi.OperationTask` | `*model.OperationTask` |

**注意**: `convertInstalledSkillTags` 与 `convertSkillTags` 的区别在于 `InstalledSkillTag` 没有 `TagType` 字段，转换时 `TagType` 为空。

## 伪代码

```
METHOD GetSkill(ctx, skillID, skillChannel) -> (skillInfo, error):
    // 1. 获取认证信息
    credential = container.Credential()
    authType = credential.Type()

    // 2. 权限检查
    err = authChecker.Check(CapGetSkill, authType)
    IF err != nil:
        RETURN nil, err

    // 3. 根据认证类型分发
    IF authType == AuthTypeAuthCode:
        authCodeCred = credential AS AuthCodeCredential
        IF authCodeCred == nil:
            RETURN nil, "credential type mismatch"

        resp, err = container.SkillMgmtClient().GetSkill(ctx, &GetSkillReq{
            LoginToken:    authCodeCred.LoginToken(),
            SessionId:     authCodeCred.SessionID(),
            LoginRegionId: "",
            SkillId:       skillID,
            SkillChannel:  skillChannel,
        })
        IF err != nil:
            RETURN nil, err

        IF resp.Skill == nil:
            RETURN nil, nil

        RETURN convertSkillInfo(resp.Skill), nil

    RETURN nil, errNotImplemented


METHOD ListSkills(ctx, skillIDs, supplierType, skillChannel, categoryId, filter, pageSize, pageNumber) -> (skills, error):
    credential = container.Credential()
    authType = credential.Type()
    err = authChecker.Check(CapListSkills, authType)
    IF err != nil:
        RETURN nil, err

    IF authType == AuthTypeAuthCode:
        authCodeCred = credential AS AuthCodeCredential
        resp, err = container.SkillMgmtClient().ListSkills(ctx, &ListSkillsReq{
            LoginToken:   authCodeCred.LoginToken(),
            SessionId:    authCodeCred.SessionID(),
            SkillIds:     skillIDs,
            PageSize:     pageSize,
            PageNumber:   pageNumber,
            SupplierType: supplierType,
            SkillChannel: skillChannel,
            CategoryId:   categoryId,
            Filter:       filter,
        })
        IF err != nil:
            RETURN nil, err

        items = MAKE([]*SkillItem, len(resp.Skills))
        FOR i IN resp.Skills:
            items[i] = convertSkillItem(&resp.Skills[i])
        RETURN items, nil

    RETURN nil, errNotImplemented


METHOD SetSkillEnabled(ctx, identityId, skillNames, enabled) -> (taskIDs, error):
    credential = container.Credential()
    authType = credential.Type()
    err = authChecker.Check(CapSetSkillEnabled, authType)
    IF err != nil:
        RETURN nil, err

    IF authType == AuthTypeAuthCode:
        authCodeCred = credential AS AuthCodeCredential
        resp, err = container.SkillMgmtClient().SetSkillEnabled(ctx, &SetSkillEnabledReq{
            LoginToken: authCodeCred.LoginToken(),
            SessionId:  authCodeCred.SessionID(),
            DesktopId:  identityId,
            SkillNames: skillNames,
            Enabled:    enabled,
        })
        IF err != nil:
            RETURN nil, err

        IF resp.Data == nil:
            RETURN nil, nil
        RETURN resp.Data.TaskIds, nil

    RETURN nil, errNotImplemented
```

## 注意事项

1. **类型安全**: 所有方法均使用 `AuthCodeCredential` 类型断言进行安全检查，不匹配时返回明确的错误信息
2. **区域默认值**: `LoginRegionId` 传空字符串时，API 默认使用 `cn-hangzhou`
3. **nil 响应处理**: `GetSkill`、`SetSkillEnabled`、`GetOperationTask` 在响应数据为 nil 时返回 `(nil, nil)` 而非错误
4. **InstalledSkillTag 差异**: `InstalledSkillTag` 与 `SkillTag` 的 CloudAPI 类型不同，`InstalledSkillTag` 没有 `TagType` 字段，转换后 `TagType` 为空字符串
5. **分页参数**: `ListSkills` 使用 `int32` 类型的 `pageSize` 和 `pageNumber` 参数，与 Agent 相关方法的 `int` 类型不同
6. **异步操作**: `SetSkillEnabled` 返回任务 ID 列表，需要通过 `GetOperationTask` 或 `BatchGetOperationTask` 轮询最终状态
7. **扩展性**: 所有方法当前仅支持 `AuthTypeAuthCode`，其他认证类型返回 `errNotImplemented`，后续可扩展
