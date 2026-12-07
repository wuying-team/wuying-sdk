package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class SidebarGroupRef {
    @com.fasterxml.jackson.annotation.JsonProperty("dimension")
    @com.fasterxml.jackson.annotation.JsonAlias({"Dimension", "Dimension"})
    public String dimension = "";
    @com.fasterxml.jackson.annotation.JsonProperty("groupKey")
    @com.fasterxml.jackson.annotation.JsonAlias({"GroupKey", "GroupKey"})
    public String groupKey = "";
}
