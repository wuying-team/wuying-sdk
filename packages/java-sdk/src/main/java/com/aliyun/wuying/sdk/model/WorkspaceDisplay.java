package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class WorkspaceDisplay {
    @com.fasterxml.jackson.annotation.JsonProperty("displayPath")
    @com.fasterxml.jackson.annotation.JsonAlias({"DisplayPath", "DisplayPath"})
    public String displayPath = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("copyPath")
    @com.fasterxml.jackson.annotation.JsonAlias({"CopyPath", "CopyPath"})
    public String copyPath = "";
    @com.fasterxml.jackson.annotation.JsonProperty("platform")
    @com.fasterxml.jackson.annotation.JsonAlias({"Platform", "Platform"})
    public String platform = "";
}
