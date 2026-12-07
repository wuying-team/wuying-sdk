package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/skill.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class UninstallSkillInfo {
    @com.fasterxml.jackson.annotation.JsonProperty("skill_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"SkillID", "Skill_id", "skillId", "skillID"})
    public String skillId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("skill_name")
    @com.fasterxml.jackson.annotation.JsonAlias({"SkillName", "Skill_name", "skillName"})
    public String skillName = "";
}
