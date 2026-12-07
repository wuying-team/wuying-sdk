# Credit 数据模型文档

## 文件概述

**对应源文件**: `wuying-sdk-go/model/credit.go`

`credit.go` 定义了积分（Credit）相关的数据模型，包括积分包 Agent 信息和积分使用情况。

---

## 类型定义

### CreditPackageAgent

```go
type CreditPackageAgent struct {
    AgentId     string `json:"agent_id"`
    UsedCredit  string `json:"used_credit"`
    TotalCredit string `json:"total_credit"`
    ExpiredTime string `json:"expired_time"`
}
```

| 字段 | 类型 | JSON Tag | 说明 |
|------|------|----------|------|
| AgentId | string | agent_id | Agent ID |
| UsedCredit | string | used_credit | 已使用积分 |
| TotalCredit | string | total_credit | 总积分 |
| ExpiredTime | string | expired_time | 过期时间 |

---

### CreditUsageInfo

```go
type CreditUsageInfo struct {
    UsageInfoList []CreditUsageInfoItem `json:"usage_info_list"`
}
```

| 字段 | 类型 | JSON Tag | 说明 |
|------|------|----------|------|
| UsageInfoList | []CreditUsageInfoItem | usage_info_list | 使用信息列表 |

---

### CreditUsageInfoItem

```go
type CreditUsageInfoItem struct {
    UsageInfoKey string          `json:"usage_info_key"`
    UsageInfo    CreditUsageData `json:"usage_info"`
}
```

| 字段 | 类型 | JSON Tag | 说明 |
|------|------|----------|------|
| UsageInfoKey | string | usage_info_key | 使用信息键 |
| UsageInfo | CreditUsageData | usage_info | 使用数据详情 |

---

### CreditTrendItem

```go
type CreditTrendItem struct {
    UsedCredit int64  `json:"used_credit"`
    TimePoint  string `json:"time_point"`
}
```

| 字段 | 类型 | JSON Tag | 说明 |
|------|------|----------|------|
| UsedCredit | int64 | used_credit | 该时间点的已用积分 |
| TimePoint | string | time_point | 趋势时间点 |

---

### CreditUsageData

积分使用详情数据。Agent 模式与 User 模式共用同一结构体，依据 `UsageType` 不同，部分字段仅在对应模式下有值。`PeriodTotalCredit` / `PeriodUsedCredit` 已在 SDK 解析层将 API 原始值除以 100000 换算为积分单位。

```go
type CreditUsageData struct {
    // 共有字段（Agent 模式 / User 模式均填充）
    TotalUsedCredit   int64   `json:"total_used_credit"`
    DayUsedCredit     int64   `json:"day_used_credit"`
    WeekUsedCredit    int64   `json:"week_used_credit"`

    // 周期内额度与已用量（API 原始值 / 100000 后的积分单位）
    PeriodTotalCredit float64 `json:"period_total_credit"`
    PeriodUsedCredit  float64 `json:"period_used_credit"`

    // Agent 模式特有
    TotalCredit         int64             `json:"total_credit"`
    WarnPercent         int32             `json:"warn_percent"`

    // User 模式特有
    CurrentRemainCredit int64             `json:"current_remain_credit"`
    CurrentInstanceId   string            `json:"current_instance_id"`
    RemainCredit        int64             `json:"remain_credit"`
    CurrentTotalCredit  int64             `json:"current_total_credit"`
    CurrentUsedCredit   int64             `json:"current_used_credit"`
    CreditTrendList     []CreditTrendItem `json:"credit_trend_list"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 适用模式 | 说明 |
|------|------|----------|------|----------|------|
| TotalUsedCredit | int64 | total_used_credit | 是 | Agent / User | 累计已使用积分 |
| DayUsedCredit | int64 | day_used_credit | 是 | Agent / User | 当日已使用积分 |
| WeekUsedCredit | int64 | week_used_credit | 是 | Agent / User | 当周已使用积分 |
| PeriodTotalCredit | float64 | period_total_credit | 是 | Agent / User | 周期内总额度（API 原始值 / 100000，单位：积分） |
| PeriodUsedCredit | float64 | period_used_credit | 是 | Agent / User | 周期内已使用积分（API 原始值 / 100000，单位：积分） |
| TotalCredit | int64 | total_credit | 否 | Agent | Agent 模式下的总积分额度 |
| WarnPercent | int32 | warn_percent | 否 | Agent | Agent 模式下的告警阈值百分比 |
| CurrentRemainCredit | int64 | current_remain_credit | 否 | User | User 模式下当前剩余积分 |
| CurrentInstanceId | string | current_instance_id | 否 | User | User 模式下当前实例 ID |
| RemainCredit | int64 | remain_credit | 否 | User | User 模式下总剩余积分 |
| CurrentTotalCredit | int64 | current_total_credit | 否 | User | User 模式下当前实例总积分 |
| CurrentUsedCredit | int64 | current_used_credit | 否 | User | User 模式下当前实例已用积分 |
| CreditTrendList | []CreditTrendItem | credit_trend_list | 否 | User | User 模式下积分使用趋势数据 |

**Node.js 对应说明**：Node.js 版本中 Agent 模式特有字段（`totalCredit`、`warnPercent`）以及 User 模式特有字段（`currentRemainCredit`、`currentInstanceId`、`remainCredit`、`currentTotalCredit`、`currentUsedCredit`、`creditTrendList`）均标记为可选（`?`），两种模式共有字段（`totalUsedCredit`、`dayUsedCredit`、`weekUsedCredit`、`periodTotalCredit`、`periodUsedCredit`）为必填。

---

### DescribeCreditUsageInfoRequest

```go
type DescribeCreditUsageInfoRequest struct {
    UsageType string   `json:"usage_type,omitempty"`
    AgentIds  []string `json:"agent_ids,omitempty"`
    FillAgent bool     `json:"fill_agent,omitempty"`
}
```

| 字段 | 类型 | JSON Tag | 必填 | 说明 |
|------|------|----------|------|------|
| UsageType | string | usage_type | 否 | 使用类型过滤 |
| AgentIds | []string | agent_ids | 否 | Agent ID 列表，SDK 内部映射为 POP API 的 InstanceIds |
| FillAgent | bool | fill_agent | 否 | 是否填充 Agent 详情，SDK 内部映射为 POP API 的 FillInstance |

---

## 注意事项

1. **积分值类型**: `CreditPackageAgent` 中 UsedCredit/TotalCredit 为 string 类型，`CreditUsageData` 中多为 int64，周期字段 `PeriodTotalCredit` / `PeriodUsedCredit` 为 float64（原始值已除以 100000）
2. **请求定义位置**: `DescribeCreditUsageInfoRequest` 定义在 model 包中，而非 manager/types.go
3. **模式差异**：`CreditUsageData` 的字段填充依赖 `UsageType`，Agent 模式填充 `TotalCredit` / `WarnPercent`，User 模式填充 `CurrentRemainCredit`、`CurrentInstanceId`、`RemainCredit`、`CurrentTotalCredit`、`CurrentUsedCredit`、`CreditTrendList`
4. **数据来源**: 数据通过 AgentManager → CreditService → CreditRouter → CloudAPI（SalesClient）链路获取
