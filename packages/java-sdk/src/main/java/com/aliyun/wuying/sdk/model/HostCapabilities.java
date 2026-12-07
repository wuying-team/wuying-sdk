package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class HostCapabilities extends RuntimeRef {
    @com.fasterxml.jackson.annotation.JsonProperty("workspaceQuery")
    @com.fasterxml.jackson.annotation.JsonAlias({"WorkspaceQuery"})
    public Capability workspaceQuery;
    @com.fasterxml.jackson.annotation.JsonProperty("workspaceCreate")
    @com.fasterxml.jackson.annotation.JsonAlias({"WorkspaceCreate"})
    public Capability workspaceCreate;
    @com.fasterxml.jackson.annotation.JsonProperty("workspaceSearch")
    @com.fasterxml.jackson.annotation.JsonAlias({"WorkspaceSearch"})
    public Capability workspaceSearch;
    @com.fasterxml.jackson.annotation.JsonProperty("voice")
    @com.fasterxml.jackson.annotation.JsonAlias({"Voice"})
    public Capability voice;
    @com.fasterxml.jackson.annotation.JsonProperty("plugins")
    @com.fasterxml.jackson.annotation.JsonAlias({"Plugins"})
    public Capability plugins;
    @com.fasterxml.jackson.annotation.JsonProperty("clipboard")
    @com.fasterxml.jackson.annotation.JsonAlias({"Clipboard"})
    public Capability clipboard;
}
