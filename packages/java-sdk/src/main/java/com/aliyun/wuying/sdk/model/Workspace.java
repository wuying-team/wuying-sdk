package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class Workspace {
    @com.fasterxml.jackson.annotation.JsonProperty("workspaceId")
    @com.fasterxml.jackson.annotation.JsonAlias({"WorkspaceID", "WorkspaceId", "workspaceID"})
    public String workspaceId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("name")
    @com.fasterxml.jackson.annotation.JsonAlias({"Name"})
    public String name = "";
    @com.fasterxml.jackson.annotation.JsonProperty("displayPath")
    @com.fasterxml.jackson.annotation.JsonAlias({"DisplayPath"})
    public String displayPath = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("environmentId")
    @com.fasterxml.jackson.annotation.JsonAlias({"EnvironmentID", "EnvironmentId", "environmentID"})
    public String environmentId = "";
}
