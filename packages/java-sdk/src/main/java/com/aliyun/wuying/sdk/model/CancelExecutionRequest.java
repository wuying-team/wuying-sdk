package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class CancelExecutionRequest extends ConversationRef {
    @com.fasterxml.jackson.annotation.JsonProperty("executionId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ExecutionID", "ExecutionId"})
    public String executionId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("expectedVersion")
    @com.fasterxml.jackson.annotation.JsonAlias({"ExpectedVersion", "ExpectedVersion"})
    public String expectedVersion = "";
}
