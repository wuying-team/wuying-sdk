package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class SendRequest extends ConversationRef {
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("clientCommandId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ClientCommandID", "ClientCommandId", "clientCommandID"})
    public String clientCommandId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("mentions")
    @com.fasterxml.jackson.annotation.JsonAlias({"Mentions"})
    public java.util.List<MemberMention> mentions = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("inputParts")
    @com.fasterxml.jackson.annotation.JsonAlias({"InputParts"})
    public java.util.List<InputPart> inputParts = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("text")
    @com.fasterxml.jackson.annotation.JsonAlias({"Text"})
    public String text = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("targetMemberId")
    @com.fasterxml.jackson.annotation.JsonAlias({"TargetMemberID", "TargetMemberId", "targetMemberID"})
    public String targetMemberId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("attachmentIds")
    @com.fasterxml.jackson.annotation.JsonAlias({"AttachmentIDs", "AttachmentIds", "attachmentIDs"})
    public java.util.List<String> attachmentIds = new java.util.ArrayList<>();
}
