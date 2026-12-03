package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class MemberConfiguration {
    @com.fasterxml.jackson.annotation.JsonProperty("responsibility")
    @com.fasterxml.jackson.annotation.JsonAlias({"Responsibility", "Responsibility"})
    public ResponsibilityValue responsibility;
    @com.fasterxml.jackson.annotation.JsonProperty("desired")
    @com.fasterxml.jackson.annotation.JsonAlias({"Desired", "Desired"})
    public MemberSettings desired;
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("applied")
    @com.fasterxml.jackson.annotation.JsonAlias({"Applied", "Applied"})
    public MemberSettings applied;
    @com.fasterxml.jackson.annotation.JsonProperty("application")
    @com.fasterxml.jackson.annotation.JsonAlias({"Application", "Application"})
    public String application = "";
    @com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
    public static class ResponsibilityValue {
    @com.fasterxml.jackson.annotation.JsonProperty("source")
    @com.fasterxml.jackson.annotation.JsonAlias({"Source", "Source"})
    public String source = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("text")
    @com.fasterxml.jackson.annotation.JsonAlias({"Text", "Text"})
    public String text = "";
    }
}
