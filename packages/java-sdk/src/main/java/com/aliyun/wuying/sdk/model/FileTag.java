package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/cloud_resources.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class FileTag {
    @com.fasterxml.jackson.annotation.JsonProperty("value")
    @com.fasterxml.jackson.annotation.JsonAlias({"Value"})
    public String value = "";
    @com.fasterxml.jackson.annotation.JsonProperty("desc")
    @com.fasterxml.jackson.annotation.JsonAlias({"Desc"})
    public String desc = "";
    @com.fasterxml.jackson.annotation.JsonProperty("style")
    @com.fasterxml.jackson.annotation.JsonAlias({"Style"})
    public String style = "";
    @com.fasterxml.jackson.annotation.JsonProperty("type")
    @com.fasterxml.jackson.annotation.JsonAlias({"Type"})
    public String type = "";
}
