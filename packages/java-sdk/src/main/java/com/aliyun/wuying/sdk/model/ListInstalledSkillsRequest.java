package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go manager/types.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class ListInstalledSkillsRequest {
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("runtime_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"RuntimeId", "Runtime_id", "runtimeId", "runtimeID"})
    public String runtimeId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("desktop_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"DesktopID", "Desktop_id", "desktopId", "desktopID"})
    public String desktopId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("category_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"CategoryID", "Category_id", "categoryId", "categoryID"})
    public String categoryId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("skill_name")
    @com.fasterxml.jackson.annotation.JsonAlias({"SkillName", "Skill_name", "skillName"})
    public String skillName = "";
    /** Optional explicit native provider; omitted means server-owned routing. */
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("subAgentProvider")
    @com.fasterxml.jackson.annotation.JsonAlias({"SubAgentProvider", "sub_agent_provider"})
    public String subAgentProvider;
}
