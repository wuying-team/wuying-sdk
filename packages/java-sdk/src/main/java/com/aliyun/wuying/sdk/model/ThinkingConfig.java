package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class ThinkingConfig {
    @com.fasterxml.jackson.annotation.JsonProperty("supported")
    @com.fasterxml.jackson.annotation.JsonAlias({"Supported", "Supported"})
    public boolean supported = false;
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("required")
    @com.fasterxml.jackson.annotation.JsonAlias({"Required", "Required"})
    public Boolean required;
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("defaultValue")
    @com.fasterxml.jackson.annotation.JsonAlias({"DefaultValue", "DefaultValue"})
    public String defaultValue = "";
    @com.fasterxml.jackson.annotation.JsonProperty("options")
    @com.fasterxml.jackson.annotation.JsonAlias({"Options", "Options"})
    public java.util.List<Choice> options = new java.util.ArrayList<>();
}
