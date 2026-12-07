# SkillService 逻辑文档

## 文件概述

`skill_service.go` 是 Wuying SDK 中技能（Skill）业务逻辑的服务层文件。它定义了独立的 `SkillService` 结构体，提供与技能相关的操作方法，包括技能详情查询、技能列表查询、已安装技能查询、分类列表查询、技能启用/禁用以及操作任务状态查询等功能。

`SkillService` 与 `AgentService` 完全解耦，拥有独立的依赖注入容器、重试器、错误分类器和日志记录器（module=skill-service）。

该服务层所有方法均内置了**重试机制**和**错误分类机制**，确保在网络抖动或临时故障时能自动恢复。

文件路径：`wuying-sdk-go/internal/service/skill_service.go`

## 结构体定义

```go
type SkillService struct {
    container    interfaces.Container
    retryer      *Retryer
    errorHandler *ErrorHandler
    logger       *slog.Logger
    taskPoller   *TaskPoller
}

func NewSkillService(c interfaces.Container) *SkillService
```

`SkillService` 拥有独立的 `Container`、`Retryer`、`ErrorHandler`、`logger`（module=skill-service）和 `taskPoller`。通过 `container.SkillRouter()` 委托给路由层执行实际操作。

**字段说明：**

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `container` | `interfaces.Container` | IoC 容器，提供依赖访问 |
| `retryer` | `*Retryer` | 指数退避重试器 |
| `errorHandler` | `*ErrorHandler` | 错误分类处理器 |
| `logger` | `*slog.Logger` | 结构化日志记录器（module=skill-service） |
| `taskPoller` | `*TaskPoller` | 全局任务轮询器，处理异步操作任务状态查询 |

---

## 方法签名与说明

### GetSkill

```go
func (s *SkillService) GetSkill(ctx context.Context, skillID string, skillChannel string) (*model.SkillInfo, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文，用于取消和超时控制 |
| `skillID` | `string` | 技能唯一标识 |
| `skillChannel` | `string` | 技能渠道 |

**返回值：**
- `*model.SkillInfo` — 技能详情
- `error` — 错误信息

**功能描述：** 获取指定技能的详细信息，支持自动重试。内部调用 `SkillRouter().GetSkill()` 并通过 `Retryer.Do()` 包裹执行。

---

### ListSkills

```go
func (s *SkillService) ListSkills(ctx context.Context, skillIDs []string, supplierType, skillChannel, categoryId, filter string, pageSize, pageNumber int32) ([]*model.SkillItem, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文 |
| `skillIDs` | `[]string` | 技能 ID 列表（可选过滤） |
| `supplierType` | `string` | 供应商类型过滤，如 "WUYING"、"TENANT"（可选） |
| `skillChannel` | `string` | 技能渠道过滤，如 "ENTERPRISE"（可选） |
| `categoryId` | `string` | 分类 ID 过滤（可选） |
| `filter` | `string` | 模糊搜索关键词（可选） |
| `pageSize` | `int32` | 每页大小 |
| `pageNumber` | `int32` | 页码 |

**返回值：**
- `[]*model.SkillItem` — 技能列表
- `error` — 错误信息

**功能描述：** 获取技能列表（支持多维度过滤、模糊搜索和分页），支持自动重试。

---

### ListInstalledSkills

```go
func (s *SkillService) ListInstalledSkills(ctx context.Context, identityId, categoryID, skillName string) ([]*model.InstalledSkill, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文 |
| `identityId` | `string` | 身份 ID（由 Manager 层的 RuntimeId/DesktopID 统一映射而来） |
| `categoryID` | `string` | 分类 ID（可选过滤） |
| `skillName` | `string` | 技能名称（可选过滤） |

**返回值：**
- `[]*model.InstalledSkill` — 已安装技能列表
- `error` — 错误信息

**功能描述：** 获取已安装的技能列表，支持自动重试。

---

### ListCategories

```go
func (s *SkillService) ListCategories(ctx context.Context) ([]*model.SkillCategory, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文 |

**返回值：**
- `[]*model.SkillCategory` — 技能分类列表
- `error` — 错误信息

**功能描述：** 获取所有技能分类，支持自动重试。

---

### SetSkillEnabled

```go
func (s *SkillService) SetSkillEnabled(ctx context.Context, identityId string, skillNames []string, enabled bool) ([]string, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文 |
| `identityId` | `string` | 身份 ID（由 Manager 层的 RuntimeId/DesktopID 统一映射而来） |
| `skillNames` | `[]string` | 技能名称列表 |
| `enabled` | `bool` | true 启用 / false 禁用 |

**返回值：**
- `[]string` — 异步操作任务 ID 列表
- `error` — 错误信息

**功能描述：** 批量启用或禁用技能，返回操作任务 ID 列表用于状态追踪，支持自动重试。

---

### SetSkillEnabledAndWait

```go
func (s *SkillService) SetSkillEnabledAndWait(ctx context.Context, identityId string, skillNames []string, enabled bool) ([]*model.OperationTask, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文，用于取消和超时控制 |
| `identityId` | `string` | 身份 ID（由 Manager 层的 RuntimeId/DesktopID 统一映射而来） |
| `skillNames` | `[]string` | 技能名称列表 |
| `enabled` | `bool` | true 启用 / false 禁用 |

**返回值：**
- `[]*model.OperationTask` — 所有操作任务的最终状态列表
- `error` — 错误信息（超时时仍可能同时返回部分结果）

**功能描述：** 启用/禁用技能并自动轮询等待所有操作完成。这是 Manager 层 `SetSkillEnabled` 方法的实际委托目标。

**架构变更说明：**

从 SDK v1.x 开始，`SetSkillEnabledAndWait` 不再使用独立的 for 循环轮询，而是委托给全局的 `TaskPoller` 组件。这种设计解决了以下问题：

1. **资源效率**：避免每次调用都创建独立的轮询 goroutine
2. **批量优化**：TaskPoller 使用单个后台 goroutine 批量查询所有待处理任务
3. **统一调度**：多个并发调用共享同一个轮询器，减少 API 调用次数

**轮询机制（委托给 TaskPoller）：

| 参数 | 值 | 说明 |
|------|------|------|
| initialDelay | 500ms | 发起请求后等待的初始延迟 |
| pollInterval | 2s | 每次轮询的间隔 |
| maxTimeout | 60s | 最大等待时间，超时后返回部分结果+错误 |

**终态判断逻辑（isTerminalStatus）：**

```go
func isTerminalStatus(status string) bool {
    return strings.EqualFold(status, "success") || strings.EqualFold(status, "failed")
}
```

任务状态为 `success`/`failed`（不区分大小写）时视为已完成，其他状态（如 `running`、`pending`）继续轮询。

**错误处理策略：**

1. **超时**: 达到 maxTimeout 后，尝试最后一次查询，返回部分结果 + 超时错误信息（包含已完成/总数统计）
2. **查询失败**: BatchGetOperationTask 查询失败时不立即退出，记录日志后继续轮询
3. **context 取消**: 在每个等待点都检查 `ctx.Done()`，支持随时取消

**关键流程：**

```
SetSkillEnabledAndWait(ctx, identityId, skillNames, enabled)
  │
  ▼
Step 1: SetSkillEnabled(ctx, ...) ─── 获取 taskIDs
  │
  ├── taskIDs 为空 → 返回空列表
  │
  ▼
Step 2: 委托给 TaskPoller.WatchTasks(taskIDs, timeout)
  │
  ├── TaskPoller 首次使用时启动后台 pollLoop goroutine
  ├── 注册 taskWatcher 到全局 watchers 映射表
  ├── 等待 initialDelay (500ms)
  ├── 轮询循环（每 2s 执行一次批量查询）
  │     ├── 收集所有 pending task IDs
  │     ├── BatchGetOperationTask(taskIDs) 批量查询
  │     └── 分发结果给对应的 watchers
  └── 返回最终结果或超时错误
```

**TaskPoller 配置参数：**

| 参数 | 值 | 说明 |
|------|------|------|
| `pollInterval` | 2s | 轮询间隔 |
| `maxBatchSize` | 100 | 每批最大查询任务数 |
| `initialDelay` | 500ms | 发起请求后等待的初始延迟 |
| `defaultTimeout` | 60s | 默认最大等待时间 |

---

### 辅助函数

#### isTerminalStatus

```go
func isTerminalStatus(status string) bool
```

检查操作状态是否为终态（success 或 failed，不区分大小写）。

#### countCompleted

```go
func countCompleted(tasks []*model.OperationTask) int
```

统计处于终态的任务数量，用于超时时的错误信息中报告完成进度。

---

### GetOperationTask

```go
func (s *SkillService) GetOperationTask(ctx context.Context, taskID string) (*model.OperationTask, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文 |
| `taskID` | `string` | 任务 ID |

**返回值：**
- `*model.OperationTask` — 操作任务状态
- `error` — 错误信息

**功能描述：** 查询单个技能操作任务的状态，支持自动重试。

---

### BatchGetOperationTask

```go
func (s *SkillService) BatchGetOperationTask(ctx context.Context, taskIDs []string) ([]*model.OperationTask, error)
```

| 参数 | 类型 | 说明 |
|------|------|------|
| `ctx` | `context.Context` | 上下文 |
| `taskIDs` | `[]string` | 任务 ID 列表 |

**返回值：**
- `[]*model.OperationTask` — 操作任务状态列表
- `error` — 错误信息

**功能描述：** 批量查询技能操作任务的状态，支持自动重试。

---

## 业务流程图

### 通用 CRUD 操作流程（所有 Skill 方法共用）

```
调用方
  │
  ▼
[SkillService.SkillMethod()]
  │
  ▼
[Retryer.Do(ctx, fn)]
  │
  ├── 第 1 次尝试
  │    │
  │    ▼
  │  [container.SkillRouter().SkillMethod()]  ──┐
  │    │                                        │
  │    ├── 成功 ────────────────────────────────► 返回结果
  │    │
  │    └── 失败
  │         │
  │         ▼
  │      [ErrorHandler.Classify(err, opName)]
  │         │
  │         ▼
  │      分类后的 SDK 错误
  │         │
  │         ▼
  │      [isRetryable(err)?]
  │         │
  │         ├── 可重试 ──► 指数退避 + 抖动 ──► 第 2 次尝试 ...
  │         │
  │         └── 不可重试 ──► 立即返回错误
  │
  └── 所有尝试失败
       │
       ▼
  [logger.Debug("operation failed", "op", opName, "error", err)]
       │
       ▼
  返回错误给调用方
```

---

## 重试机制说明

所有 Skill 方法均通过 `Retryer.Do()` 包裹执行，使用 `SkillService` 自身的重试配置：

| 配置项 | 来源 | 说明 |
|--------|------|------|
| 最大重试次数 | `cfg.MaxRetries()` | 总尝试次数（>=1） |
| 基础延迟 | `cfg.RetryBaseDelay()` | 指数退避的基数 |
| 最大延迟 | `cfg.RetryMaxDelay()` | 延迟上限 |

**重试策略：** 指数退避 + 随机抖动（+/- 25%）

```
delay = baseDelay * 2^attempt + jitter
jitter = delay * 0.25 * (2 * rand - 1)
```

**可重试错误类型：**
- `NetworkError` — 网络连接错误
- `TimeoutError` — 请求超时
- `ServerError` — 服务端 5xx 错误
- `RateLimitError` — 请求频率限制

**不可重试错误类型：**
- `AuthError` — 认证/授权错误
- `BusinessError` — 业务逻辑错误
- `SDKError` (unknown) — 未知错误

---

## 错误分类机制

所有操作失败时，通过 `ErrorHandler.Classify()` 将原始错误转换为 SDK 标准错误，并通过 `logger.Debug()` 记录操作名称和错误信息。各方法对应的操作名称：

| 方法 | 操作名称 (opName) |
|------|-------------------|
| `GetSkill` | `"GetSkill"` |
| `ListSkills` | `"ListSkills"` |
| `ListInstalledSkills` | `"ListInstalledSkills"` |
| `ListCategories` | `"ListCategories"` |
| `SetSkillEnabled` | `"SetSkillEnabled"` |
| `GetOperationTask` | `"GetOperationTask"` |
| `BatchGetOperationTask` | `"BatchGetOperationTask"` |
| `SetSkillEnabledAndWait` | `"SetSkillEnabledAndWait"` |

注意：`SetSkillEnabledAndWait` 内部轮询时的查询失败也会记录日志，操作名称为 `"SetSkillEnabledAndWait"`。

---

## 伪代码示例

```go
// ===== 初始化（独立 SkillService） =====
container := NewContainer(config)
skillService := NewSkillService(container)

// ===== 获取技能详情 =====
skill, err := skillService.GetSkill(ctx, "skill-001", "default")
if err != nil {
    var authErr *model.AuthError
    if errors.As(err, &authErr) {
        log.Println("认证失败:", authErr.Message)
    }
    return
}
if skill != nil {
    log.Printf("技能: %s (%s)", skill.DisplayName, skill.SkillId)
}

// ===== 获取技能列表 =====
skills, err := skillService.ListSkills(ctx, nil, "", "", "", "", 20, 1)
if err != nil {
    log.Println("获取技能列表失败:", err)
    return
}
log.Printf("获取到 %d 个技能", len(skills))

// ===== 获取分类列表 =====
categories, err := skillService.ListCategories(ctx)
if err != nil {
    log.Println("获取分类列表失败:", err)
    return
}
for _, c := range categories {
    log.Printf("分类: %s (%s)", c.CategoryName, c.CategoryId)
}

// ===== 启用技能并等待完成 =====
tasks, err := skillService.SetSkillEnabledAndWait(ctx, "desktop-001", []string{"skill_a"}, true)
if err != nil {
    log.Println("启用技能失败:", err)
    // 注意：超时时 tasks 可能非 nil，包含部分结果
    if tasks != nil {
        for _, t := range tasks {
            log.Printf("任务 %s: 状态=%s", t.TaskId, t.OperationStatus)
        }
    }
    return
}
for _, task := range tasks {
    log.Printf("任务 %s: 状态=%s", task.TaskId, task.OperationStatus)
}
```

---

## 注意事项

1. **方法归属**：所有 Skill 方法都定义在独立的 `SkillService` 结构体上，与 `AgentService` 完全解耦。它们拥有独立的重试器和错误处理器实例。

2. **上下文取消**：所有方法均接受 `context.Context` 参数，调用方可以通过 cancel 随时取消操作。重试过程中如果上下文被取消，`Retryer.Do()` 会立即返回 `ctx.Err()`。

3. **委托模式**：所有方法的实际业务逻辑委托给 `container.SkillRouter()` 的对应方法，服务层仅负责重试和错误分类。

4. **日志记录**：每个方法在操作失败时通过 `logger.Debug()` 记录 `"op"` 和 `"error"` 字段，便于排查问题。

5. **分页参数类型**：`ListSkills` 的 `pageSize` 和 `pageNumber` 使用 `int32` 类型，与 Agent 相关方法的 `int` 类型不同，调用时需注意类型转换。

6. **过滤参数**：`ListSkills` 支持 4 个可选过滤参数（`supplierType`、`skillChannel`、`categoryId`、`filter`），传空字符串表示不过滤。

7. **异步轮询**: `SetSkillEnabledAndWait` 方法将原来的"调用 API + 手动查询状态"模式封装为"调用 API + 自动轮询直到完成"，Manager 层的 `SetSkillEnabled` 委托给该方法，调用方无需手动轮询任务状态。

8. **超时部分结果**: `SetSkillEnabledAndWait` 超时时同时返回 tasks 和 error，调用方可以检查已完成的任务状态。

9. **全局轮询器**: `taskPoller` 字段在 `NewSkillService` 时创建，所有 `SetSkillEnabledAndWait` 调用共享同一个轮询器实例。通过 `Close()` 方法可以优雅关闭轮询器。

---

### Close

```go
func (s *SkillService) Close() error
```

**功能描述：** 释放 SkillService 使用的资源，主要是停止内部的 TaskPoller 后台 goroutine。

**调用时机：**
- 通常在容器关闭时调用（`container.Close()` 会自动调用）
- 用户代码中不再需要 Skill 功能时手动调用

**实现细节：**
```go
func (s *SkillService) Close() error {
    if s.taskPoller != nil {
        s.taskPoller.Stop()
    }
    return nil
}
```
