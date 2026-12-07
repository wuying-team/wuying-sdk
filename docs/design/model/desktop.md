# model/desktop.go - Desktop 数据模型

> **重要说明**：Desktop 相关查询接口（`DescribeDesktops`）已内部化，不再直接对外暴露。用户通过 `listAgents(queryFotaUpdate=true)` / `ListAgents(QueryFotaUpdate=true)` 间接获取 FOTA 升级信息，结果填充在 `Agent.FotaUpdate` 字段中（类型为 `AgentFotaUpdate`）。详见 [model/agent.md#agentfotaupdate](./agent.md#agentfotaupdate-结构体)。

## 文件概述

定义无影桌面（Desktop）实例及其 FOTA（Firmware Over The Air）升级信息相关的数据模型。
所有字段均与阿里云 POP API `DescribeDesktops`（产品 `ecd`，版本 `2020-10-02`，命名空间 `ecd::2020-10-02`，运行时类型 `pop`，API 风格 `RPC`，后端服务 `eds-openapi-service-aliyun-com`）的响应字段一一对应。

**对应源码**：
- Go：`wuying-sdk-go/model/desktop.go`
- Node.js：`wuying-sdk-nodejs/src/model/desktop.ts`

## 类型定义

### ProtocolType（桌面流化协议类型）

```
枚举 ProtocolType {
  HDX = "0"    // HDX 协议
  ASP = "1"    // ASP 协议（默认）
}
```

| 取值 | 常量名 | 说明 |
|------|--------|------|
| `"0"` | `ProtocolTypeHDX` / `ProtocolType.HDX` | HDX 协议 |
| `"1"` | `ProtocolTypeASP` / `ProtocolType.ASP` | ASP 协议（默认） |

**用途**：作为 `DescribeDesktops` POP API 的 `ProtocolType` 入参，用于筛选指定协议类型的桌面实例。

### FotaUpdate 结构体

```
数据结构 FotaUpdate {
  // Go 与 Node.js 共有字段
  NewDcdVersion: string         // 新的 DCD 版本号

  // 仅 Node.js 当前定义（Go 后续可对齐扩展）
  CurrentAppVersion?: string    // 当前已安装的应用版本
  NewAppVersion?: string        // 可升级到的目标应用版本
  ReleaseNote?: string          // 升级说明（发布备注）
  Size?: number                 // 升级包大小（字节）
}
```

#### 字段说明

| 字段名 | 类型 | JSON 标签（Go）| 必填 | 说明 | 数据来源 |
|--------|------|----------------|------|------|----------|
| NewDcdVersion | string | `new_dcd_version` | 是 | 可升级到的目标 DCD 版本号；为空表示当前桌面无可用升级 | `DescribeDesktops.FotaUpdate.NewDcdVersion` |
| CurrentAppVersion | string | —（仅 Node.js）| 否 | 当前桌面已安装的应用版本（"当前版本"） | `DescribeDesktops.FotaUpdate.CurrentAppVersion` |
| NewAppVersion | string | —（仅 Node.js）| 否 | 可升级到的目标应用版本 | `DescribeDesktops.FotaUpdate.NewAppVersion` |
| ReleaseNote | string | —（仅 Node.js）| 否 | 升级说明、发布备注（通常为多行文本/富文本） | `DescribeDesktops.FotaUpdate.ReleaseNote` |
| Size | number | —（仅 Node.js）| 否 | 升级包大小，单位字节 | `DescribeDesktops.FotaUpdate.Size` |

**填充时机**：仅当调用 `DescribeDesktops` 时显式设置 `QueryFotaUpdate=true`，且后端确认该桌面存在可用升级时，`FotaUpdate` 字段才会非空。

### Desktop 结构体

```
数据结构 Desktop {
  DesktopId: string         // 桌面实例 ID
  DesktopName: string       // 桌面名称
  Status: string            // 桌面状态（来自 DesktopStatus 枚举字符串）
  FotaUpdate?: *FotaUpdate  // 可选的 FOTA 升级信息
}
```

#### 字段说明

| 字段名 | 类型 | JSON 标签（Go）| 必填 | 说明 | 数据来源 |
|--------|------|----------------|------|------|----------|
| DesktopId | string | `desktop_id` | 是 | 桌面实例唯一标识，与云端 `DesktopId` 对齐 | `DescribeDesktops.Desktops[*].DesktopId` |
| DesktopName | string | `desktop_name` | 是 | 桌面显示名称 | `DescribeDesktops.Desktops[*].DesktopName` |
| Status | string | `status` | 是 | 桌面运行状态字符串（参考下文 DesktopStatus 取值） | `DescribeDesktops.Desktops[*].DesktopStatus` |
| FotaUpdate | *FotaUpdate | `fota_update,omitempty` | 否 | 仅当请求方传入 `QueryFotaUpdate=true` 且后端返回时存在 | `DescribeDesktops.Desktops[*].FotaUpdate` |

### DesktopList 结构体

```
数据结构 DesktopList {
  Desktops: []*Desktop      // 桌面列表
  NextToken?: string        // 下一页分页 Token，空表示已到末尾
}
```

#### 字段说明

| 字段名 | 类型 | JSON 标签（Go）| 必填 | 说明 |
|--------|------|----------------|------|------|
| Desktops | []*Desktop | `desktops` | 是 | 桌面实例数组；可能为空数组但不应为 `nil` |
| NextToken | string | `next_token,omitempty` | 否 | POP API 返回的分页游标；为空（或 `undefined`）表示无更多数据，否则可作为下一次 `DescribeDesktops` 请求的 `NextToken` 入参 |

## 枚举常量（来源约定）

以下枚举来自 `DescribeDesktops` POP API 文档，当前 SDK 以字符串形式承载在 `Desktop.Status` 等字段中（未来可按需在 `model` 包内固化为常量）。

### DesktopStatus（桌面状态）

| 取值 | 说明 |
|------|------|
| `Pending` | 创建中 |
| `Starting` | 启动中 |
| `Running` | 运行中（可连接） |
| `Stopping` | 停止中 |
| `Stopped` | 已停止 |
| `Rebooting` | 重启中 |
| `Deleted` | 已删除 |
| `Expired` | 已过期 |
| `Backuping` | 备份中 |

> 说明：上述取值来源于 POP API 约定，SDK 不限制枚举范围，使用方需在业务侧做兜底判断。

### DesktopChargeType（计费类型）

| 取值 | 说明 |
|------|------|
| `PrePaid` | 包年包月 |
| `PostPaid` | 按量付费 |

> 说明：当前 SDK 未直接暴露 `ChargeType` 字段；如业务需要按计费类型筛选，应通过 `DescribeDesktops` 的 `ChargeType` 入参完成，或扩展 `Desktop` 结构体补充该字段。

## 使用场景

1. **桌面列表查询**：通过 `DescribeDesktops` POP API 拉取桌面实例列表，映射为 `DesktopList`
2. **FOTA 升级检测**：开启 `QueryFotaUpdate=true` 后，根据 `Desktop.FotaUpdate` 判断是否存在可升级版本，并向终端用户展示版本差异与升级说明
3. **桌面状态展示**：基于 `Desktop.Status` 在客户端展示运行状态（如"运行中/已停止"等）
4. **分页拉取**：使用 `DesktopList.NextToken` 实现按需分页加载

## 数据流转

```
DescribeDesktops POP API（ecd::2020-10-02，eds-openapi-service-aliyun-com）
  ↓ HTTP 响应（JSON）
原始 Desktops 数组 + FotaUpdate 子对象
  ↓ Router/Service 层映射
Desktop / FotaUpdate / DesktopList（SDK 模型）
  ↓ 返回上层
Manager / Mobile 接口对外暴露
```

## 字段映射约定

| POP API 字段（响应） | SDK 字段（Go / Node.js） |
|----------------------|----------------------------|
| `Desktops[*].DesktopId` | `Desktop.DesktopId` / `desktop.desktopId` |
| `Desktops[*].DesktopName` | `Desktop.DesktopName` / `desktop.desktopName` |
| `Desktops[*].DesktopStatus` | `Desktop.Status` / `desktop.status` |
| `Desktops[*].FotaUpdate.NewDcdVersion` | `FotaUpdate.NewDcdVersion` / `fotaUpdate.newDcdVersion` |
| `Desktops[*].FotaUpdate.CurrentAppVersion` | `fotaUpdate.currentAppVersion`（Node.js）|
| `Desktops[*].FotaUpdate.NewAppVersion` | `fotaUpdate.newAppVersion`（Node.js） |
| `Desktops[*].FotaUpdate.ReleaseNote` | `fotaUpdate.releaseNote`（Node.js） |
| `Desktops[*].FotaUpdate.Size` | `fotaUpdate.size`（Node.js） |
| `NextToken`（顶层） | `DesktopList.NextToken` / `desktopList.nextToken` |

## Go / Node.js 差异

| 项目 | Go (`model/desktop.go`) | Node.js (`src/model/desktop.ts`) |
|------|--------------------------|----------------------------------|
| `ProtocolType` | `type ProtocolType string`，常量 `ProtocolTypeHDX/ProtocolTypeASP` | `enum ProtocolType { HDX = '0', ASP = '1' }` |
| `FotaUpdate` 字段 | 仅 `NewDcdVersion` | 包含 `newDcdVersion`、`currentAppVersion?`、`newAppVersion?`、`releaseNote?`、`size?` |
| `Desktop` 字段 | `DesktopId / DesktopName / Status / FotaUpdate*` | 同上（命名采用 camelCase） |
| `DesktopList` | `Desktops []*Desktop` + `NextToken` | `desktops: Desktop[]` + `nextToken?` |
| JSON 标签 | snake_case（`desktop_id` 等） | 字段名即 JSON 键（camelCase） |

> 说明：Go 版本 `FotaUpdate` 当前仅暴露 `NewDcdVersion`，与 Node.js 的扩展字段（`currentAppVersion` 等）尚未对齐。如业务需要这些字段，建议在 Go 端按需补充并对齐 JSON 标签。

## 注意事项

1. **`FotaUpdate` 仅在显式请求时返回**：调用 `DescribeDesktops` 时必须传入 `QueryFotaUpdate=true`，否则 `Desktop.FotaUpdate` 字段始终为空，无法判定是否存在升级。
2. **`NewDcdVersion` 空值语义**：当 `FotaUpdate.NewDcdVersion` 为空字符串时，表示该桌面**当前无可用升级**；非空时即代表存在新版本。
3. **`Status` 字段为字符串**：SDK 未对 `Desktop.Status` 强制做枚举约束，业务侧应根据 POP API 文档列出的 `DesktopStatus` 取值进行匹配，并对未识别状态做兜底处理。
4. **分页处理**：迭代 `DesktopList` 时应循环判断 `NextToken`，直到其为空字符串或 `undefined`，避免漏取。
5. **后端服务**：`DescribeDesktops` 由后端应用 `eds-openapi-service-aliyun-com` 提供，归属命名空间 `ecd::2020-10-02`，API 风格 RPC；SDK 通过 POP 运行时（`runtime=pop`）发起调用。
6. **`ProtocolType` 作为入参使用**：枚举值用于 `DescribeDesktops` 的入参筛选，不会出现在返回的 `Desktop` 结构体字段中。
