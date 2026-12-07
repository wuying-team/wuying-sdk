package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class WorkspacePage {
    @com.fasterxml.jackson.annotation.JsonProperty("current")
    @com.fasterxml.jackson.annotation.JsonAlias({"Current"})
    public Workspace current;
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("parentWorkspaceId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ParentWorkspaceID", "ParentWorkspaceId", "parentWorkspaceID"})
    public String parentWorkspaceId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("entries")
    @com.fasterxml.jackson.annotation.JsonAlias({"Entries"})
    public java.util.List<Workspace> entries = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("truncated")
    @com.fasterxml.jackson.annotation.JsonAlias({"Truncated"})
    public boolean truncated = false;
}
