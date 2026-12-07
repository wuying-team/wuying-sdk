package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go manager/types.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class GetAgentStatusRequest {
    @com.fasterxml.jackson.annotation.JsonProperty("agent_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"AgentID", "Agent_id"})
    public String agentId = "";
}
