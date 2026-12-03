package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class Turn extends ConversationRef {
    @com.fasterxml.jackson.annotation.JsonProperty("turnId")
    @com.fasterxml.jackson.annotation.JsonAlias({"TurnID", "TurnId", "turnID"})
    public String turnId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("messageIds")
    @com.fasterxml.jackson.annotation.JsonAlias({"MessageIDs", "MessageIds", "messageIDs"})
    public java.util.List<String> messageIds = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("state")
    @com.fasterxml.jackson.annotation.JsonAlias({"State"})
    public String state = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("errorCode")
    @com.fasterxml.jackson.annotation.JsonAlias({"ErrorCode"})
    public String errorCode = "";
    @com.fasterxml.jackson.annotation.JsonProperty("revision")
    @com.fasterxml.jackson.annotation.JsonAlias({"Revision"})
    public String revision = "";
}
