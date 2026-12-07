package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class MessageDetailQuery extends ConversationRef {
    @com.fasterxml.jackson.annotation.JsonProperty("messageId")
    @com.fasterxml.jackson.annotation.JsonAlias({"MessageID", "MessageId"})
    public String messageId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("itemCursor")
    @com.fasterxml.jackson.annotation.JsonAlias({"ItemCursor", "ItemCursor"})
    public String itemCursor = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_DEFAULT)
    @com.fasterxml.jackson.annotation.JsonProperty("limit")
    @com.fasterxml.jackson.annotation.JsonAlias({"Limit", "Limit"})
    public int limit = 0;
}
