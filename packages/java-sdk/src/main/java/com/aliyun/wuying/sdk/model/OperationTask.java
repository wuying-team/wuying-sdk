package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/skill.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class OperationTask {
    @com.fasterxml.jackson.annotation.JsonProperty("task_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"TaskId", "Task_id", "taskId", "taskID"})
    public String taskId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("skill_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"SkillId", "Skill_id", "skillId", "skillID"})
    public String skillId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("operation_type")
    @com.fasterxml.jackson.annotation.JsonAlias({"OperationType", "Operation_type", "operationType"})
    public String operationType = "";
    @com.fasterxml.jackson.annotation.JsonProperty("operation_status")
    @com.fasterxml.jackson.annotation.JsonAlias({"OperationStatus", "Operation_status", "operationStatus"})
    public String operationStatus = "";
    @com.fasterxml.jackson.annotation.JsonProperty("error_msg")
    @com.fasterxml.jackson.annotation.JsonAlias({"ErrorMsg", "Error_msg", "errorMsg"})
    public String errorMsg = "";
    @com.fasterxml.jackson.annotation.JsonProperty("gmt_complete")
    @com.fasterxml.jackson.annotation.JsonAlias({"GmtComplete", "Gmt_complete", "gmtComplete"})
    public String gmtComplete = "";
    @com.fasterxml.jackson.annotation.JsonProperty("skill_name")
    @com.fasterxml.jackson.annotation.JsonAlias({"SkillName", "Skill_name", "skillName"})
    public String skillName = "";
}
