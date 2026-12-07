package com.aliyun.wuying.sdk.model;
// Public Node DTO binding from wuying-sdk-nodejs/src/manager/cloud-agent-manager.ts at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class GenerateSceneUrlItem {
    @com.fasterxml.jackson.annotation.JsonProperty("requestId")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonAlias({"requestID"})
    public String requestId;
    @com.fasterxml.jackson.annotation.JsonProperty("url")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String url;
    @com.fasterxml.jackson.annotation.JsonProperty("feature")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public SceneFeatureInfo feature;
}
