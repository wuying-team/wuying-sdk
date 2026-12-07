package com.aliyun.wuying.sdk.model;
// Public Node DTO binding from wuying-sdk-nodejs/src/model/business.ts at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class ConversationHistory extends Page<Message> {
    @com.fasterxml.jackson.annotation.JsonProperty("conversation")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public Conversation conversation;
    @com.fasterxml.jackson.annotation.JsonProperty("members")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public java.util.List<Member> members;
    @com.fasterxml.jackson.annotation.JsonProperty("turnItems")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public java.util.List<Item> turnItems;
    @com.fasterxml.jackson.annotation.JsonProperty("turns")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public java.util.List<Turn> turns;
    @com.fasterxml.jackson.annotation.JsonProperty("activities")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public java.util.List<ExecutionActivity> activities;
    @com.fasterxml.jackson.annotation.JsonProperty("presentations")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public java.util.List<MessagePresentation> presentations;
}
