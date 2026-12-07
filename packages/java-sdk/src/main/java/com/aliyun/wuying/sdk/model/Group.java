package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/group_sync.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class Group {
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("runtimeId")
    @com.fasterxml.jackson.annotation.JsonAlias({"RuntimeID", "RuntimeId"})
    public String runtimeId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("groupId")
    @com.fasterxml.jackson.annotation.JsonAlias({"GroupID", "GroupId"})
    public String groupId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("conversationId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ConversationID", "ConversationId"})
    public String conversationId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("conversationIdIm")
    @com.fasterxml.jackson.annotation.JsonAlias({"ConversationIDIm", "ConversationIdIm"})
    public String conversationIdIm = "";
    @com.fasterxml.jackson.annotation.JsonProperty("controllerUserId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ControllerUserID", "ControllerUserId"})
    public String controllerUserId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("groupName")
    @com.fasterxml.jackson.annotation.JsonAlias({"GroupName", "GroupName"})
    public String groupName = "";
    @com.fasterxml.jackson.annotation.JsonProperty("faceURL")
    @com.fasterxml.jackson.annotation.JsonAlias({"FaceURL", "FaceURL"})
    public String faceUrl = "";
    @com.fasterxml.jackson.annotation.JsonProperty("status")
    @com.fasterxml.jackson.annotation.JsonAlias({"Status", "Status"})
    public String status = "";
    @com.fasterxml.jackson.annotation.JsonProperty("membershipGeneration")
    @com.fasterxml.jackson.annotation.JsonAlias({"MembershipGeneration", "MembershipGeneration"})
    public java.math.BigInteger membershipGeneration = java.math.BigInteger.ZERO;
    @com.fasterxml.jackson.annotation.JsonProperty("memberRevision")
    @com.fasterxml.jackson.annotation.JsonAlias({"MemberRevision", "MemberRevision"})
    public java.math.BigInteger memberRevision = java.math.BigInteger.ZERO;
    @com.fasterxml.jackson.annotation.JsonProperty("joinedAtMs")
    @com.fasterxml.jackson.annotation.JsonAlias({"JoinedAtMs", "JoinedAtMs"})
    public long joinedAtMs = 0L;
}
