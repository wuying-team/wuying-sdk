package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/credit.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class CreditPackageAgent {
    @com.fasterxml.jackson.annotation.JsonProperty("agent_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"AgentId", "Agent_id", "agentId", "agentID"})
    public String agentId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("used_credit")
    @com.fasterxml.jackson.annotation.JsonAlias({"UsedCredit", "Used_credit", "usedCredit"})
    public String usedCredit = "";
    @com.fasterxml.jackson.annotation.JsonProperty("total_credit")
    @com.fasterxml.jackson.annotation.JsonAlias({"TotalCredit", "Total_credit", "totalCredit"})
    public String totalCredit = "";
    @com.fasterxml.jackson.annotation.JsonProperty("expired_time")
    @com.fasterxml.jackson.annotation.JsonAlias({"ExpiredTime", "Expired_time", "expiredTime"})
    public String expiredTime = "";
}
