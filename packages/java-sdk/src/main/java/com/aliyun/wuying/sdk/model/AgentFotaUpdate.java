package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/agent.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class AgentFotaUpdate {
    @com.fasterxml.jackson.annotation.JsonProperty("NewFotaVersion")
    @com.fasterxml.jackson.annotation.JsonAlias({"NewFotaVersion", "newFotaVersion"})
    public String newFotaVersion = "";
    @com.fasterxml.jackson.annotation.JsonProperty("CurrentFotaVersion")
    @com.fasterxml.jackson.annotation.JsonAlias({"CurrentFotaVersion", "currentFotaVersion"})
    public String currentFotaVersion = "";
}
