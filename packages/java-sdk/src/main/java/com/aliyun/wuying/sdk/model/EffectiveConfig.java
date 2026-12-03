package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class EffectiveConfig {
    @com.fasterxml.jackson.annotation.JsonProperty("desired")
    @com.fasterxml.jackson.annotation.JsonAlias({"Desired"})
    public ConversationSettings desired;
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("applied")
    @com.fasterxml.jackson.annotation.JsonAlias({"Applied"})
    public ConversationSettings applied;
    @com.fasterxml.jackson.annotation.JsonProperty("revision")
    @com.fasterxml.jackson.annotation.JsonAlias({"Revision"})
    public String revision = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("writeVersion")
    @com.fasterxml.jackson.annotation.JsonAlias({"WriteVersion"})
    public String writeVersion = "";
    @com.fasterxml.jackson.annotation.JsonProperty("application")
    @com.fasterxml.jackson.annotation.JsonAlias({"Application"})
    public String application = "";
    @com.fasterxml.jackson.annotation.JsonProperty("errors")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public java.util.List<ErrorsValueItem> errors;
    public static class ErrorsValueItem {
    @com.fasterxml.jackson.annotation.JsonProperty("field")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public ConversationSettings field;
    @com.fasterxml.jackson.annotation.JsonProperty("code")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String code;
    }
}
