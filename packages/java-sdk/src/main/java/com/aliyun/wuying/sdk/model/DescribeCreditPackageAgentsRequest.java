package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go manager/types.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class DescribeCreditPackageAgentsRequest {
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("agent_type")
    @com.fasterxml.jackson.annotation.JsonAlias({"AgentType", "Agent_type", "agentType"})
    public String agentType = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("agent_ids")
    @com.fasterxml.jackson.annotation.JsonAlias({"AgentIds", "Agent_ids", "agentIds", "agentIDs"})
    public java.util.List<String> agentIds = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_DEFAULT)
    @com.fasterxml.jackson.annotation.JsonProperty("fill_agent")
    @com.fasterxml.jackson.annotation.JsonAlias({"FillAgent", "Fill_agent", "fillAgent"})
    public boolean fillAgent = false;
}
