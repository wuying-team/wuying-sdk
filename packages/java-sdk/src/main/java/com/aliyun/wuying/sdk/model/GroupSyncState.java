package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/group_sync.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class GroupSyncState {
    @com.fasterxml.jackson.annotation.JsonProperty("groupId")
    @com.fasterxml.jackson.annotation.JsonAlias({"GroupID", "GroupId", "groupID"})
    public String groupId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("conversationId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ConversationID", "ConversationId", "conversationID"})
    public String conversationId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("controllerUserId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ControllerUserID", "ControllerUserId", "controllerUserID"})
    public String controllerUserId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("groupName")
    @com.fasterxml.jackson.annotation.JsonAlias({"GroupName"})
    public String groupName = "";
    @com.fasterxml.jackson.annotation.JsonProperty("membershipGeneration")
    @com.fasterxml.jackson.annotation.JsonAlias({"MembershipGeneration"})
    public java.math.BigInteger membershipGeneration = java.math.BigInteger.ZERO;
    @com.fasterxml.jackson.annotation.JsonProperty("state")
    @com.fasterxml.jackson.annotation.JsonAlias({"State"})
    public String state = "";
    @com.fasterxml.jackson.annotation.JsonProperty("targetSeq")
    @com.fasterxml.jackson.annotation.JsonAlias({"TargetSeq"})
    public String targetSeq = "";
    @com.fasterxml.jackson.annotation.JsonProperty("receivedSeq")
    @com.fasterxml.jackson.annotation.JsonAlias({"ReceivedSeq"})
    public String receivedSeq = "";
    @com.fasterxml.jackson.annotation.JsonProperty("appliedSeq")
    @com.fasterxml.jackson.annotation.JsonAlias({"AppliedSeq"})
    public String appliedSeq = "";
    @com.fasterxml.jackson.annotation.JsonProperty("hasUpdates")
    @com.fasterxml.jackson.annotation.JsonAlias({"HasUpdates"})
    public boolean hasUpdates = false;
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("errorCode")
    @com.fasterxml.jackson.annotation.JsonAlias({"ErrorCode"})
    public String errorCode = "";
}
