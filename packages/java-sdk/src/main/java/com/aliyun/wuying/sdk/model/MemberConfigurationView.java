package com.aliyun.wuying.sdk.model;
// Public Node DTO binding from wuying-sdk-nodejs/src/model/business.ts at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class MemberConfigurationView {
    @com.fasterxml.jackson.annotation.JsonProperty("responsibility")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public ResponsibilityValue responsibility;
    @com.fasterxml.jackson.annotation.JsonProperty("desired")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public DesiredValue desired;
    @com.fasterxml.jackson.annotation.JsonProperty("applied")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public AppliedValue applied;
    @com.fasterxml.jackson.annotation.JsonProperty("application")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String application;
    public static class ResponsibilityValue {
    @com.fasterxml.jackson.annotation.JsonProperty("source")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String source;
    @com.fasterxml.jackson.annotation.JsonProperty("text")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String text;
    }
    public static class DesiredValue {
    @com.fasterxml.jackson.annotation.JsonProperty("modelId")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonAlias({"modelID"})
    public String modelId;
    @com.fasterxml.jackson.annotation.JsonProperty("responsibility")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public ResponsibilityPatch responsibility;
    }
    public static class AppliedValue {
    @com.fasterxml.jackson.annotation.JsonProperty("modelId")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonAlias({"modelID"})
    public String modelId;
    @com.fasterxml.jackson.annotation.JsonProperty("responsibility")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public ResponsibilityPatch responsibility;
    }
}
