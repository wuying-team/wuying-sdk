package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/skill.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class ListAgentAuthedSkillsResult {
    @com.fasterxml.jackson.annotation.JsonProperty("skills")
    @com.fasterxml.jackson.annotation.JsonAlias({"Skills"})
    public java.util.List<AgentAuthedSkill> skills = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("total_count")
    @com.fasterxml.jackson.annotation.JsonAlias({"TotalCount", "Total_count", "totalCount"})
    public int totalCount = 0;
}
