package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class MessageCompletion {
    @com.fasterxml.jackson.annotation.JsonProperty("accepted")
    @com.fasterxml.jackson.annotation.JsonAlias({"Accepted"})
    public MessageAccepted accepted;
    @com.fasterxml.jackson.annotation.JsonProperty("turn")
    @com.fasterxml.jackson.annotation.JsonAlias({"Turn"})
    public Turn turn;
}
