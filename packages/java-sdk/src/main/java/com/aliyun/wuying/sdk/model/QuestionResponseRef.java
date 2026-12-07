package com.aliyun.wuying.sdk.model;
// Public Node DTO binding from wuying-sdk-nodejs/src/model/business.ts at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class QuestionResponseRef extends ConversationRef {
    @com.fasterxml.jackson.annotation.JsonProperty("interactionId")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonAlias({"interactionID"})
    public String interactionId;
    @com.fasterxml.jackson.annotation.JsonProperty("ownerConversationId")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonAlias({"ownerConversationID"})
    public String ownerConversationId;
    @com.fasterxml.jackson.annotation.JsonProperty("turnId")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonAlias({"turnID"})
    public String turnId;
    @com.fasterxml.jackson.annotation.JsonProperty("expectedVersion")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String expectedVersion;
    @com.fasterxml.jackson.annotation.JsonProperty("clientCommandId")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonAlias({"clientCommandID"})
    public String clientCommandId;
}
