package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go manager/types.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class GenerateSceneUrlResponse {
    @com.fasterxml.jackson.annotation.JsonProperty("request_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"RequestId", "Request_id", "requestId", "requestID"})
    public String requestId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("url")
    @com.fasterxml.jackson.annotation.JsonAlias({"Url"})
    public String url = "";
    @com.fasterxml.jackson.annotation.JsonProperty("expire_time")
    @com.fasterxml.jackson.annotation.JsonAlias({"ExpireTime", "Expire_time", "expireTime"})
    public String expireTime = "";
    @com.fasterxml.jackson.annotation.JsonProperty("items")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public java.util.List<GenerateSceneUrlItem> items;
}
