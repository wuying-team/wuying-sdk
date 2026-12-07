package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class ActiveExecutionSnapshot {
    @com.fasterxml.jackson.annotation.JsonProperty("executions")
    @com.fasterxml.jackson.annotation.JsonAlias({"Executions"})
    public java.util.List<ActiveExecution> executions = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("complete")
    @com.fasterxml.jackson.annotation.JsonAlias({"Complete"})
    public boolean complete = false;
}
