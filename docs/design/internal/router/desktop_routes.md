# DesktopRoutes 路由文档

## 文件概述

**对应源文件**: `wuying-sdk-go/internal/router/desktop_routes.go`

`desktop_routes.go` 实现了与 Cloud Desktop（云桌面）相关的路由方法，主要服务于 0.6 版本新增的两个 ECD 接口：`DescribeDesktops`（查询桌面列表 / FOTA 状态检测）和 `ApproveFotaUpdate`（执行 FOTA 升级）。两者均归属阿里云 ECD（Elastic Cloud Desktop）产品，属于 `ecd::2020-10-02` 命名空间。

**API 命名空间**: `ecd::2020-10-02`（alicloud.ECD.ecd.v20201002）

**认证类型**: Anonymous（匿名调用，使用 LoginToken + SessionId 鉴权，不依赖 AK/SK）

**文件路径**: `internal/router/desktop_routes.go`

---

## 依赖导入

```go
import (
    "context"

    internalauth "github.com/aliyun/wuying-sdk-go/internal/auth"
    "github.com/aliyun/wuying-sdk-go/internal/integrate/cloudapi"
    "github.com/aliyun/wuying-sdk-go/internal/interfaces"
    "github.com/aliyun/wuying-sdk-go/model"
)
```

---

## 结构体定义

```go
type DesktopRouter struct {
    container   interfaces.Container
    authChecker *AuthChecker
    logger      *slog.Logger
}
```

| 字段 | 类型 | 说明 |
|------|------|------|
| container | interfaces.Container | 依赖注入容器 |
| authChecker | *AuthChecker | 权限检查器 |
| logger | *slog.Logger | 日志记录器（module: "desktop-router"） |

### NewDesktopRouter()

```go
func NewDesktopRouter(c interfaces.Container) *DesktopRouter
```

**功能描述**: 创建新的 DesktopRouter 实例。内部创建 AuthChecker 和 logger。

---

## 方法签名和说明

### DescribeDesktops（查询桌面列表 / FOTA 状态检测）

```go
func (r *DesktopRouter) DescribeDesktops(ctx context.Context, req *model.DescribeDesktopsRequest) (*model.DescribeDesktopsResult, error)
```

| 项目 | 说明 |
|------|------|
| **HTTP 方法** | POST / GET（query 参数） |
| **操作类型** | read / list |
| **认证类型** | Anonymous |
| **API 版本** | `ecd::2020-10-02` |
| **输入参数** | `ctx context.Context` — 请求上下文<br>`req *model.DescribeDesktopsRequest` — 查询请求体 |
| **返回值** | `*model.DescribeDesktopsResult` — 桌面列表及 FOTA 信息<br>`error` — 错误信息 |
| **功能描述** | 查询当前用户名下的云桌面列表。当 `QueryFotaUpdate=true` 时，响应中的每个桌面会附带 `FotaUpdate` 字段，SDK 通过判断 `FotaUpdate.NewDcdVersion` 是否非空来决定是否在 cloudspace 入口展示「有可用更新」红点。 |

#### 业务参数（query）

| 参数名 | 类型 | 必填 | 默认值 | 说明 |
|--------|------|------|--------|------|
| `RegionId` | string | required | - | 区域 ID（如 `cn-hangzhou`） |
| `ClientId` | string | required | - | 客户端 ID |
| `LoginToken` | string | docRequired | - | 登录 Token（文档要求必填，运行时由 AnonymousCredential 注入） |
| `SessionId` | string | optional | - | 会话 ID |
| `DesktopId` | repeatList<string> | optional | - | 桌面 ID 列表，最多 100 项；HTTP 层使用 `repeatList` 模式（`DesktopId.1`、`DesktopId.2` ...） |
| `QueryFotaUpdate` | boolean | optional | false | **是否查询 FOTA 升级信息**。需显式设置为 `true` 才会在响应中返回 `FotaUpdate` 字段；用于驱动 cloudspace 入口红点显示 |
| `ProtocolType` | string | optional | `"1"` | 协议类型枚举，详见下方[协议类型枚举](#协议类型枚举-protocoltype) |
| `MaxResults` | int32 | optional | - | 分页大小 |
| `NextToken` | string | optional | - | 分页 Token |
| `DesktopStatus` | string | optional | - | 桌面状态过滤 |
| `DesktopName` | string | optional | - | 桌面名称过滤 |
| `GroupId` | string | optional | - | 分组 ID |
| `OrderBy` | string | optional | - | 排序字段 |
| `SortType` | string | optional | - | 排序方式（如 `ASC`、`DESC`） |

#### 协议类型枚举（ProtocolType）

| 枚举值 | 协议名称 | 说明 |
|--------|----------|------|
| `"0"` | HDX | HDX 协议（兼容历史桌面） |
| `"1"` | ASP | ASP 协议（**默认值**，新一代云桌面协议） |

> ⚠️ 注意：该字段类型为 `string` 而非 `int`，传值时需使用字符串 `"0"` 或 `"1"`，避免序列化偏差。

#### 响应结构

```text
DescribeDesktopsResult
├── RequestId      string             — 阿里云请求 ID
├── NextToken      string             — 下一页 Token（无更多数据时为空）
└── Desktops       []DesktopInfo      — 桌面列表
    ├── ...                           — 标准桌面信息字段（DesktopId / DesktopName / DesktopStatus / OsType / ...）
    └── FotaUpdate *FotaUpdateInfo    — FOTA 升级信息（仅当请求参数 QueryFotaUpdate=true 时返回）
        └── NewDcdVersion string      — 新版本号；非空表示存在可用更新
```

| 字段路径 | 类型 | 说明 |
|----------|------|------|
| `RequestId` | string | 阿里云请求追踪 ID |
| `NextToken` | string | 分页游标，下一页起始位置 |
| `Desktops[]` | array | 桌面对象列表 |
| `Desktops[].FotaUpdate` | object \| nil | FOTA 升级信息对象（条件返回） |
| `Desktops[].FotaUpdate.NewDcdVersion` | string | 新可用版本号；**非空 = 有更新可升级** |

#### 处理流程

1. 从容器获取凭证并确定认证类型（预期为 `AuthTypeAnonymous`）
2. 通过 `AuthChecker` 检查 `CapDescribeDesktops` 权限
3. 注入运行时上下文（LoginToken / SessionId 由 AnonymousCredential 提供）
4. 构建 `cloudapi.DescribeDesktopsReq` 请求对象，按需透传 `QueryFotaUpdate`、`ProtocolType` 等参数
5. 调用 `EcdClient().DescribeDesktops(ctx, req)` 发起 POP 请求（endpoint: `eds-openapi-service.aliyuncs.com`）
6. 将响应字段映射到 `model.DescribeDesktopsResult`，逐项转换 `Desktops` 数组
7. 当 `QueryFotaUpdate=true` 且响应包含 `FotaUpdate` 时，原样回填 `NewDcdVersion`
8. 返回结果给上层 ManagerService 用于业务判断

#### SDK 用途

- **FOTA 状态检测**：调用方设置 `QueryFotaUpdate=true`，遍历响应 `Desktops[].FotaUpdate.NewDcdVersion`；只要任一桌面 `NewDcdVersion` 非空，即在 cloudspace 入口显示「升级红点」
- **桌面列表展示**：默认 `QueryFotaUpdate=false`（或不传），仅获取桌面基础信息

---

### ApproveFotaUpdate（执行 FOTA 升级）

```go
func (r *DesktopRouter) ApproveFotaUpdate(ctx context.Context, req *model.ApproveFotaUpdateRequest) (*model.ApproveFotaUpdateResult, error)
```

| 项目 | 说明 |
|------|------|
| **HTTP 方法** | GET / POST（query 参数） |
| **操作类型** | write |
| **认证类型** | Anonymous |
| **API 版本** | `ecd::2020-10-02`（alicloud.ECD.ecd.v20201002） |
| **输入参数** | `ctx context.Context` — 请求上下文<br>`req *model.ApproveFotaUpdateRequest` — 升级请求体 |
| **返回值** | `*model.ApproveFotaUpdateResult` — 仅含 RequestId<br>`error` — 错误信息 |
| **功能描述** | 触发指定桌面执行 FOTA（Firmware Over-The-Air）升级流程。**替代旧的 `RebootDesktopsService` 接口**，是 0.6 版本对外推荐的专用 FOTA 升级接口。 |

> ✅ **接口名确认**：实际接口名为 `ApproveFotaUpdate`（无 `Service` 后缀），曾在历史调研中误标为 `ApproveFotaUpdateService`，现已与 POP 端定义对齐。

#### 业务参数（query）

| 参数名 | 类型 | 必填 | 默认值 | 说明 |
|--------|------|------|--------|------|
| `RegionId` | string | required | - | 区域 ID |
| `ClientId` | string | required | - | 客户端 ID |
| `LoginToken` | string | required | - | 登录 Token |
| `SessionId` | string | optional | - | 会话 ID |
| `DesktopId` | string | optional | - | 桌面 ID（指定升级的目标桌面） |
| `AppVersion` | string | required | - | 当前应用版本（升级前的客户端版本） |
| `Uuid` | string | optional | - | 客户端 UUID（backendName: `clientUuid`） |
| `TargetStatus` | string | optional | - | 目标状态（升级完成后期望桌面进入的状态） |

#### 响应结构

```text
ApproveFotaUpdateResult
└── RequestId string — 阿里云请求 ID
```

| 字段 | 类型 | 说明 |
|------|------|------|
| `RequestId` | string | 阿里云请求追踪 ID（用于排障） |

#### 处理流程

1. 从容器获取凭证并确定认证类型（预期为 `AuthTypeAnonymous`）
2. 通过 `AuthChecker` 检查 `CapApproveFotaUpdate` 权限
3. 校验必填参数：`RegionId`、`ClientId`、`LoginToken`、`AppVersion`
4. 构建 `cloudapi.ApproveFotaUpdateReq` 请求对象，将 `Uuid` 字段映射到后端 `clientUuid`
5. 调用 `EcdClient().ApproveFotaUpdate(ctx, req)` 发起 POP 请求
6. 将 `RequestId` 回填到 `model.ApproveFotaUpdateResult` 返回上层

#### SDK 用途

- 当 `DescribeDesktops` 检测到 `FotaUpdate.NewDcdVersion` 非空后，由用户确认升级，SDK 通过本接口提交升级动作
- 替代旧链路 `RebootDesktopsService` 中暗含的升级语义，提供独立、语义清晰的 FOTA 升级入口

---

## 权限检查流程

```
DescribeDesktops 请求
    -> credential = r.container.Credential()
    -> authType = credential.Type()
    -> r.authChecker.Check(CapDescribeDesktops, authType)
        -> 检查 permissionMatrix["DescribeDesktops"]
        -> 允许: [AuthTypeAnonymous]
    -> 通过后调用 EcdClient().DescribeDesktops()
```

```
ApproveFotaUpdate 请求
    -> credential = r.container.Credential()
    -> authType = credential.Type()
    -> r.authChecker.Check(CapApproveFotaUpdate, authType)
        -> 检查 permissionMatrix["ApproveFotaUpdate"]
        -> 允许: [AuthTypeAnonymous]
    -> 通过后调用 EcdClient().ApproveFotaUpdate()
```

---

## 注意事项 / 设计决策

1. **API 命名空间独立**：两个接口归属 `ecd::2020-10-02`，使用独立的 `EcdClient`（endpoint: `eds-openapi-service.aliyuncs.com`），与 `appstream-center` 严格区分。
2. **匿名认证统一**：全部使用 `AuthTypeAnonymous` + LoginToken 鉴权，**无需** AK/SK，符合 SDK 0.6 的匿名优先策略。
3. **`ProtocolType` 枚举严格化**：取值仅限 `"0"`（HDX）/ `"1"`（ASP），默认 `"1"`；建议在 model 层使用枚举常量替代魔法值（参见编程实践规范）。
4. **`QueryFotaUpdate` 行为开关**：该参数是 `DescribeDesktops` 是否承载 FOTA 检测语义的关键，默认 `false` 时响应不包含 `FotaUpdate` 字段；切勿与桌面普通查询混用解析逻辑。
5. **`FotaUpdate.NewDcdVersion` 业务约定**：`""`（空字符串）表示当前版本最新无需升级；非空字符串即为「有更新可升级」标志，**不要**用 `nil`/对象存在性判断作为唯一标准，应以字符串非空为准。
6. **`ApproveFotaUpdate` 接口名**：曾在历史文档中被记录为 `ApproveFotaUpdateService`，**实际接口名无 `Service` 后缀**，已与 POP 元数据对齐，新增 / 重构代码请使用 `ApproveFotaUpdate`。
7. **`Uuid` 字段映射**：SDK 入参字段名 `Uuid`，但后端字段名为 `clientUuid`，需在 cloudapi 层显式映射（backendName tag）。
8. **`DesktopId` 列表上限**：`DescribeDesktops` 的 `DesktopId` 为 `repeatList`，单次最多 100 项，超过应在 Manager 层分批调用。
9. **替代关系**：`ApproveFotaUpdate` 替代旧 `RebootDesktopsService` 中的隐式升级逻辑，新代码应优先使用本接口；`RebootDesktopsService` 不再承载 FOTA 升级语义。
10. **POP 成功判定**：响应中只要包含 `RequestId` 即视为 POP 调用成功；业务结果以业务字段（如 `FotaUpdate.NewDcdVersion`）为准。
11. **升级判定逻辑**：执行 ApproveFotaUpdate 前，应先调用 DescribeDesktops（设置 QueryFotaUpdate=true），检查响应中 FotaUpdate.NewDcdVersion 是否非空。非空表示有可用更新，此时才应调用 ApproveFotaUpdate 执行升级。如果桌面已是最新版本（NewDcdVersion 为空），调用 ApproveFotaUpdate 可能会返回业务错误。
