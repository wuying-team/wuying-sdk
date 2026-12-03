# AuthChecker 逻辑文档

## 文件概述

`auth_checker.go` 实现了权限检查器 `AuthChecker`，用于验证特定的认证类型（AuthType）是否有权限调用指定的 SDK 能力（Capability）。它通过权限矩阵（Permission Matrix）定义了每个能力允许的认证类型，是所有路由方法的统一鉴权入口。

**文件路径**: `internal/router/auth_checker.go`

## 依赖导入

```go
import (
    sdkerr "github.com/aliyun/wuying-sdk-go/internal/errors"
    "github.com/aliyun/wuying-sdk-go/model"
)
```

## 类型定义

### Capability 类型

```go
type Capability string
```

`Capability` 是一个字符串类型别名，表示 SDK 中可被路由调用的能力。

#### 能力常量

| 常量名 | 值 | 说明 |
|--------|-----|------|
| `CapGetAgentList` | `"GetAgentList"` | 获取 Agent 列表 |
| `CapGetAgentStatus` | `"GetAgentStatus"` | 获取 Agent 状态 |
| `CapCreateSession` | `"CreateSession"` | 创建会话 |
| `CapSendMessage` | `"SendMessage"` | 发送消息 |
| `CapGetHistory` | `"GetSessionHistoryMessageList"` | 获取历史消息 |
| `CapSubscribeEvent` | `"SubscribeEvent"` | 订阅事件 |
| `CapGetSkill` | `"GetSkill"` | 获取技能详情 |
| `CapListSkills` | `"ListSkills"` | 获取技能列表 |
| `CapListInstalledSkills` | `"ListInstalledSkills"` | 获取已安装技能 |
| `CapListCategories` | `"ListCategories"` | 获取技能分类 |
| `CapSetSkillEnabled` | `"SetSkillEnabled"` | 启用/禁用技能 |
| `CapGetOperationTask` | `"GetOperationTask"` | 查询操作任务 |
| `CapBatchGetOperationTask` | `"BatchGetOperationTask"` | 批量查询操作任务 |
| `CapListAgentAuthedSkills` | `"ListAgentAuthedSkills"` | 获取 Agent 已授权技能 |
| `CapEntInstallSkills` | `"EntInstallSkills"` | 企业安装技能 |
| `CapEntUninstallSkills` | `"EntUninstallSkills"` | 企业卸载技能 |
| `CapDescribeCreditPackageAgents` | `"DescribeCreditPackageAgents"` | 查询积分包 Agent |
| `CapDescribeCreditUsageInfo` | `"DescribeCreditUsageInfo"` | 查询积分使用信息 |

### AuthChecker 结构体

```go
type AuthChecker struct {
    permissionMatrix map[Capability][]model.AuthType
}
```

#### 字段说明

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `permissionMatrix` | `map[Capability][]model.AuthType` | 权限矩阵，键为能力名称，值为允许使用的认证类型列表 |

## 方法签名和说明

### NewAuthChecker

```go
func NewAuthChecker() *AuthChecker
```

| 项目 | 说明 |
|------|------|
| **输入参数** | 无 |
| **返回值** | `*AuthChecker` — 新创建的权限检查器实例 |
| **功能描述** | 创建一个带有默认权限矩阵的 AuthChecker 实例 |

#### 默认权限矩阵

```
CapGetAgentList    -> [AuthTypeAuthCode]
CapGetAgentStatus  -> [AuthTypeAuthCode]
CapCreateSession   -> [AuthTypeAuthCode]
CapSendMessage     -> [AuthTypeAuthCode]
CapGetHistory      -> [AuthTypeAuthCode]
CapSubscribeEvent  -> [AuthTypeAuthCode]

// Skill permissions
CapGetSkill              -> [AuthTypeAuthCode]
CapListSkills            -> [AuthTypeAuthCode]
CapListInstalledSkills   -> [AuthTypeAuthCode]
CapListCategories        -> [AuthTypeAuthCode]
CapSetSkillEnabled       -> [AuthTypeAuthCode]
CapGetOperationTask      -> [AuthTypeAuthCode]
CapBatchGetOperationTask -> [AuthTypeAuthCode]

// Skill extension permissions
CapListAgentAuthedSkills -> [AuthTypeAuthCode]
CapEntInstallSkills      -> [AuthTypeAuthCode]
CapEntUninstallSkills    -> [AuthTypeAuthCode]

// Credit permissions
CapDescribeCreditPackageAgents -> [AuthTypeAuthCode]
CapDescribeCreditUsageInfo     -> [AuthTypeAuthCode]

// Model config permissions
```

当前所有能力都只允许 `AuthTypeAuthCode` 认证类型使用。

### Check

```go
func (c *AuthChecker) Check(cap Capability, authType model.AuthType) error
```

| 项目 | 说明 |
|------|------|
| **输入参数** | `cap Capability` — 要检查的能力名称<br>`authType model.AuthType` — 当前的认证类型 |
| **返回值** | `error` — 验证结果。`nil` 表示通过，非 `nil` 表示拒绝 |
| **功能描述** | 检查给定的认证类型是否被允许调用指定的能力 |

#### 错误类型

| 场景 | 错误代码 | 错误消息 |
|------|----------|----------|
| 未知的能力 | `ErrCodeInternal` | `"wuying: unknown capability: <cap>"` |
| 权限不足 | `ErrCodePermissionDenied` | `"wuying: permission denied: <cap> requires <authType>"` |

## 权限检查流程

```
Check(cap, authType) 调用
    -> 查找 permissionMatrix[cap]
        -> 不存在:
            -> 返回 SDKError(ErrCodeInternal, "unknown capability: " + cap)
        -> 存在（获取 allowedAuthTypes 列表）:
            -> 遍历 allowedAuthTypes
                -> 找到匹配项:
                    -> 返回 nil（通过）
                -> 遍历完成无匹配:
                    -> 返回 SDKError(ErrCodePermissionDenied, "permission denied: ...")
```

## 伪代码

```
CLASS AuthChecker
    FIELDS
        permissionMatrix: Map<Capability, List<AuthType>>

    CONSTRUCTOR NewAuthChecker():
        this.permissionMatrix = {
            CapGetAgentList:    [AuthTypeAuthCode],
            CapGetAgentStatus:  [AuthTypeAuthCode],
            CapCreateSession:   [AuthTypeAuthCode],
            CapSendMessage:     [AuthTypeAuthCode],
            CapGetHistory:      [AuthTypeAuthCode],
            CapSubscribeEvent:  [AuthTypeAuthCode],
            // Skill
            CapGetSkill:              [AuthTypeAuthCode],
            CapListSkills:            [AuthTypeAuthCode],
            CapListInstalledSkills:   [AuthTypeAuthCode],
            CapListCategories:        [AuthTypeAuthCode],
            CapSetSkillEnabled:       [AuthTypeAuthCode],
            CapGetOperationTask:      [AuthTypeAuthCode],
            CapBatchGetOperationTask: [AuthTypeAuthCode],
            // Skill extension
            CapListAgentAuthedSkills: [AuthTypeAuthCode],
            CapEntInstallSkills:      [AuthTypeAuthCode],
            CapEntUninstallSkills:    [AuthTypeAuthCode],
            // Credit
            CapDescribeCreditPackageAgents: [AuthTypeAuthCode],
            CapDescribeCreditUsageInfo:     [AuthTypeAuthCode],
            // Model config
        }

    METHOD Check(cap, authType) -> error:
        // 1. 查找能力是否在权限矩阵中
        allowed = this.permissionMatrix[cap]
        IF allowed DOES NOT EXIST:
            RETURN NEW SDKError{
                Code:    ErrCodeInternal.Code(),
                CodeStr: ErrCodeInternal.Message(),
                Message: "wuying: unknown capability: " + cap,
            }

        // 2. 检查认证类型是否在允许列表中
        FOR a IN allowed:
            IF a == authType:
                RETURN nil  // 权限通过

        // 3. 认证类型不在允许列表中
        RETURN NEW SDKError{
            Code:    ErrCodePermissionDenied.Code(),
            CodeStr: ErrCodePermissionDenied.Message(),
            Message: "wuying: permission denied: " + cap + " requires " + authType.String(),
        }
```

## 使用示例

```go
// 在路由方法中的典型使用模式
func (r *CapabilityRouter) SomeMethod(ctx context.Context) error {
    authType := r.container.Credential().Type()

    // 权限检查
    if err := r.authChecker.Check(CapSendMessage, authType); err != nil {
        return err  // 返回 SDKError
    }

    // 权限通过后继续处理...
}
```

## 注意事项

1. **集中管理权限**: 所有能力的权限定义集中在 `NewAuthChecker` 中，新增能力或修改权限只需修改一处
2. **可扩展性**: 权限矩阵的设计支持未来添加更多认证类型。例如，可以添加 `AuthTypeAKSK` 并指定其允许调用的能力列表
3. **错误信息**: 拒绝访问时返回的错误消息包含了能力和要求的认证类型，便于调试和日志记录
4. **未知能力处理**: 如果传入了未在权限矩阵中定义的能力，会返回内部错误而不是静默通过，这是一种安全的默认行为
5. **性能**: 权限检查的时间复杂度为 O(n)，其中 n 是某个能力允许的认证类型数量。当前每个能力最多只有 1 个认证类型，性能开销可忽略不计
6. **线程安全**: `permissionMatrix` 在构造后不会被修改，因此 `Check` 方法是线程安全的，可以在多个 goroutine 中并发调用
