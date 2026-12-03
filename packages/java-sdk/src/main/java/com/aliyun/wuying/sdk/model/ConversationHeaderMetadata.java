package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class ConversationHeaderMetadata {
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("workspace")
    @com.fasterxml.jackson.annotation.JsonAlias({"Workspace"})
    public WorkspaceDisplay workspace;
    @com.fasterxml.jackson.annotation.JsonProperty("actions")
    @com.fasterxml.jackson.annotation.JsonAlias({"Actions"})
    public HeaderActions actions;
}
