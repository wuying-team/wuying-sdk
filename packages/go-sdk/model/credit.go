package model

// CreditPackageAgent represents an agent bound to a credit package.
type CreditPackageAgent struct {
	AgentId     string `json:"agent_id"`
	UsedCredit  string `json:"used_credit"`
	TotalCredit string `json:"total_credit"`
	ExpiredTime string `json:"expired_time"`
}

// CreditUsageInfo represents credit usage information.
type CreditUsageInfo struct {
	UsageInfoList []CreditUsageInfoItem `json:"usage_info_list"`
}

// CreditUsageInfoItem represents a single usage info entry.
type CreditUsageInfoItem struct {
	UsageInfoKey string          `json:"usage_info_key"`
	UsageInfo    CreditUsageData `json:"usage_info"`
}

// CreditTrendItem represents a single point in the credit usage trend.
type CreditTrendItem struct {
	UsedCredit int64  `json:"used_credit"`
	TimePoint  string `json:"time_point"`
}

// CreditUsageData contains the credit usage details.
// Fields are populated differently depending on UsageType (Agent vs User).
// 周期类字段（PeriodTotalCredit / PeriodUsedCredit）需要将 API 原始值除以 100000 换算成积分单位。
type CreditUsageData struct {
	// Common fields (both Agent and User modes)
	TotalUsedCredit int64 `json:"total_used_credit"`
	DayUsedCredit   int64 `json:"day_used_credit"`
	WeekUsedCredit  int64 `json:"week_used_credit"`

	// 周期内额度与已用量（原始值 / 100000 后的积分单位）
	PeriodTotalCredit float64 `json:"period_total_credit"`
	PeriodUsedCredit  float64 `json:"period_used_credit"`

	// Agent mode fields
	TotalCredit int64 `json:"total_credit"`
	WarnPercent int32 `json:"warn_percent"`

	// User mode fields
	CurrentRemainCredit int64             `json:"current_remain_credit"`
	CurrentInstanceId   string            `json:"current_instance_id"`
	RemainCredit        int64             `json:"remain_credit"`
	CurrentTotalCredit  int64             `json:"current_total_credit"`
	CurrentUsedCredit   int64             `json:"current_used_credit"`
	CreditTrendList     []CreditTrendItem `json:"credit_trend_list"`
}

// DescribeCreditUsageInfoRequest is the request for querying credit usage info.
type DescribeCreditUsageInfoRequest struct {
	UsageType string   `json:"usage_type,omitempty"`
	AgentIds  []string `json:"agent_ids,omitempty"`
	FillAgent bool     `json:"fill_agent,omitempty"`
}
