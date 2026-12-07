package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class ConversationRef extends RuntimeRef {
    @com.fasterxml.jackson.annotation.JsonProperty("conversationId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ConversationID", "ConversationId", "conversationID"})
    public String conversationId = "";
}
