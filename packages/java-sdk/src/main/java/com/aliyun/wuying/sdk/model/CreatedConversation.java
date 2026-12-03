package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class CreatedConversation extends ConversationRef {
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("coordinatorMemberId")
    @com.fasterxml.jackson.annotation.JsonAlias({"CoordinatorMemberID", "CoordinatorMemberId", "coordinatorMemberID"})
    public String coordinatorMemberId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("memberMappings")
    @com.fasterxml.jackson.annotation.JsonAlias({"MemberMappings"})
    public java.util.List<MemberMapping> memberMappings = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("mappingState")
    @com.fasterxml.jackson.annotation.JsonAlias({"MappingState"})
    public String mappingState = "";
}
