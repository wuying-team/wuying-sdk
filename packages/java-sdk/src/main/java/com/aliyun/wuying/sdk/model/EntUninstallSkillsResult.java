package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/skill.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class EntUninstallSkillsResult {
    @com.fasterxml.jackson.annotation.JsonProperty("operation_tasks")
    @com.fasterxml.jackson.annotation.JsonAlias({"OperationTasks", "Operation_tasks", "operationTasks"})
    public java.util.List<EntOperationTask> operationTasks = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("skipped_skill_ids")
    @com.fasterxml.jackson.annotation.JsonAlias({"SkippedSkillIds", "Skipped_skill_ids", "skippedSkillIds", "skippedSkillIDs"})
    public java.util.List<String> skippedSkillIds = new java.util.ArrayList<>();
}
