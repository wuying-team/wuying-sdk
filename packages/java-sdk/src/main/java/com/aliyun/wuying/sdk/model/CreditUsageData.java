package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/credit.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class CreditUsageData {
    @com.fasterxml.jackson.annotation.JsonProperty("total_used_credit")
    @com.fasterxml.jackson.annotation.JsonAlias({"TotalUsedCredit", "Total_used_credit", "totalUsedCredit"})
    public long totalUsedCredit = 0L;
    @com.fasterxml.jackson.annotation.JsonProperty("day_used_credit")
    @com.fasterxml.jackson.annotation.JsonAlias({"DayUsedCredit", "Day_used_credit", "dayUsedCredit"})
    public long dayUsedCredit = 0L;
    @com.fasterxml.jackson.annotation.JsonProperty("week_used_credit")
    @com.fasterxml.jackson.annotation.JsonAlias({"WeekUsedCredit", "Week_used_credit", "weekUsedCredit"})
    public long weekUsedCredit = 0L;
    @com.fasterxml.jackson.annotation.JsonProperty("period_total_credit")
    @com.fasterxml.jackson.annotation.JsonAlias({"PeriodTotalCredit", "Period_total_credit", "periodTotalCredit"})
    public double periodTotalCredit = 0.0;
    @com.fasterxml.jackson.annotation.JsonProperty("period_used_credit")
    @com.fasterxml.jackson.annotation.JsonAlias({"PeriodUsedCredit", "Period_used_credit", "periodUsedCredit"})
    public double periodUsedCredit = 0.0;
    @com.fasterxml.jackson.annotation.JsonProperty("total_credit")
    @com.fasterxml.jackson.annotation.JsonAlias({"TotalCredit", "Total_credit", "totalCredit"})
    public long totalCredit = 0L;
    @com.fasterxml.jackson.annotation.JsonProperty("warn_percent")
    @com.fasterxml.jackson.annotation.JsonAlias({"WarnPercent", "Warn_percent", "warnPercent"})
    public int warnPercent = 0;
    @com.fasterxml.jackson.annotation.JsonProperty("current_remain_credit")
    @com.fasterxml.jackson.annotation.JsonAlias({"CurrentRemainCredit", "Current_remain_credit", "currentRemainCredit"})
    public long currentRemainCredit = 0L;
    @com.fasterxml.jackson.annotation.JsonProperty("current_instance_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"CurrentInstanceId", "Current_instance_id", "currentInstanceId", "currentInstanceID"})
    public String currentInstanceId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("remain_credit")
    @com.fasterxml.jackson.annotation.JsonAlias({"RemainCredit", "Remain_credit", "remainCredit"})
    public long remainCredit = 0L;
    @com.fasterxml.jackson.annotation.JsonProperty("current_total_credit")
    @com.fasterxml.jackson.annotation.JsonAlias({"CurrentTotalCredit", "Current_total_credit", "currentTotalCredit"})
    public long currentTotalCredit = 0L;
    @com.fasterxml.jackson.annotation.JsonProperty("current_used_credit")
    @com.fasterxml.jackson.annotation.JsonAlias({"CurrentUsedCredit", "Current_used_credit", "currentUsedCredit"})
    public long currentUsedCredit = 0L;
    @com.fasterxml.jackson.annotation.JsonProperty("credit_trend_list")
    @com.fasterxml.jackson.annotation.JsonAlias({"CreditTrendList", "Credit_trend_list", "creditTrendList"})
    public java.util.List<CreditTrendItem> creditTrendList = new java.util.ArrayList<>();
}
