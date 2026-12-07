package com.aliyun.wuying.sdk.model;
// Public Node DTO binding from wuying-sdk-nodejs/src/model/business.ts at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class MessageFilesQuery extends ConversationRef {
    @com.fasterxml.jackson.annotation.JsonProperty("messages")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public java.util.List<MessagesValueItem> messages;
    public static class MessagesValueItem {
    @com.fasterxml.jackson.annotation.JsonProperty("messageId")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonAlias({"messageID"})
    public String messageId;
    @com.fasterxml.jackson.annotation.JsonProperty("cursor")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String cursor;
    }
}
