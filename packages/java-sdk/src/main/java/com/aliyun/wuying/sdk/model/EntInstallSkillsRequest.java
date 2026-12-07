package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go manager/types.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class EntInstallSkillsRequest {
    @com.fasterxml.jackson.annotation.JsonProperty("runtime_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"RuntimeId", "Runtime_id", "runtimeId", "runtimeID"})
    public String runtimeId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("skill_ids")
    @com.fasterxml.jackson.annotation.JsonAlias({"SkillIDs", "Skill_ids", "skillIds", "skillIDs"})
    public java.util.List<String> skillIds = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("agentProvider")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String agentProvider;
    @com.fasterxml.jackson.annotation.JsonProperty("agentPlatform")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String agentPlatform;
    /** Optional explicit native provider; omitted means server-owned routing. */
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("subAgentProvider")
    @com.fasterxml.jackson.annotation.JsonAlias({"SubAgentProvider", "sub_agent_provider"})
    public String subAgentProvider;
}
