package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/credit.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class CreditUsageInfoItem {
    @com.fasterxml.jackson.annotation.JsonProperty("usage_info_key")
    @com.fasterxml.jackson.annotation.JsonAlias({"UsageInfoKey", "Usage_info_key", "usageInfoKey"})
    public String usageInfoKey = "";
    @com.fasterxml.jackson.annotation.JsonProperty("usage_info")
    @com.fasterxml.jackson.annotation.JsonAlias({"UsageInfo", "Usage_info", "usageInfo"})
    public CreditUsageData usageInfo;
}
