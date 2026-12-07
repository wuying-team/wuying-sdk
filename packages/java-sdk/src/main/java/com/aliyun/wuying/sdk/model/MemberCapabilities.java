package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class MemberCapabilities {
    @com.fasterxml.jackson.annotation.JsonProperty("editName")
    @com.fasterxml.jackson.annotation.JsonAlias({"EditName", "EditName"})
    public Capability editName;
    @com.fasterxml.jackson.annotation.JsonProperty("editModel")
    @com.fasterxml.jackson.annotation.JsonAlias({"EditModel", "EditModel"})
    public Capability editModel;
    @com.fasterxml.jackson.annotation.JsonProperty("editResponsibility")
    @com.fasterxml.jackson.annotation.JsonAlias({"EditResponsibility", "EditResponsibility"})
    public Capability editResponsibility;
    @com.fasterxml.jackson.annotation.JsonProperty("remove")
    @com.fasterxml.jackson.annotation.JsonAlias({"Remove", "Remove"})
    public Capability remove;
}
