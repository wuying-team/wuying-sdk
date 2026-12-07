package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/credit.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class CreditTrendItem {
    @com.fasterxml.jackson.annotation.JsonProperty("used_credit")
    @com.fasterxml.jackson.annotation.JsonAlias({"UsedCredit", "Used_credit", "usedCredit"})
    public long usedCredit = 0L;
    @com.fasterxml.jackson.annotation.JsonProperty("time_point")
    @com.fasterxml.jackson.annotation.JsonAlias({"TimePoint", "Time_point", "timePoint"})
    public String timePoint = "";
}
