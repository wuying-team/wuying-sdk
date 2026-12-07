package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class HeaderActions {
    @com.fasterxml.jackson.annotation.JsonProperty("pin")
    @com.fasterxml.jackson.annotation.JsonAlias({"Pin", "Pin"})
    public Capability pin;
    @com.fasterxml.jackson.annotation.JsonProperty("rename")
    @com.fasterxml.jackson.annotation.JsonAlias({"Rename", "Rename"})
    public Capability rename;
    @com.fasterxml.jackson.annotation.JsonProperty("archive")
    @com.fasterxml.jackson.annotation.JsonAlias({"Archive", "Archive"})
    public Capability archive;
    @com.fasterxml.jackson.annotation.JsonProperty("copyWorkspace")
    @com.fasterxml.jackson.annotation.JsonAlias({"CopyWorkspace", "CopyWorkspace"})
    public Capability copyWorkspace;
}
