package com.aliyun.wuying.sdk.model;
// Public Node DTO binding from wuying-sdk-nodejs/src/manager/cloud-agent-manager.ts at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class SceneFeatureInfo {
    @com.fasterxml.jackson.annotation.JsonProperty("featureId")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonAlias({"featureID"})
    public String featureId;
    @com.fasterxml.jackson.annotation.JsonProperty("featureName")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String featureName;
    @com.fasterxml.jackson.annotation.JsonProperty("icon")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String icon;
}
