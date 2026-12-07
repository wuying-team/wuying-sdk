package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/credit.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class CreditUsageInfo {
    @com.fasterxml.jackson.annotation.JsonProperty("usage_info_list")
    @com.fasterxml.jackson.annotation.JsonAlias({"UsageInfoList", "Usage_info_list", "usageInfoList"})
    public java.util.List<CreditUsageInfoItem> usageInfoList = new java.util.ArrayList<>();
}
