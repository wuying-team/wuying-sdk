package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class ActiveExecution extends ConversationRef {
    @com.fasterxml.jackson.annotation.JsonProperty("executionId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ExecutionID", "ExecutionId", "executionID"})
    public String executionId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("ownerConversationId")
    @com.fasterxml.jackson.annotation.JsonAlias({"OwnerConversationID", "OwnerConversationId", "ownerConversationID"})
    public String ownerConversationId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("turnId")
    @com.fasterxml.jackson.annotation.JsonAlias({"TurnID", "TurnId", "turnID"})
    public String turnId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("memberId")
    @com.fasterxml.jackson.annotation.JsonAlias({"MemberID", "MemberId", "memberID"})
    public String memberId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("role")
    @com.fasterxml.jackson.annotation.JsonAlias({"Role"})
    public String role = "";
    @com.fasterxml.jackson.annotation.JsonProperty("state")
    @com.fasterxml.jackson.annotation.JsonAlias({"State"})
    public String state = "";
    @com.fasterxml.jackson.annotation.JsonProperty("cancel")
    @com.fasterxml.jackson.annotation.JsonAlias({"Cancel"})
    public Capability cancel;
    @com.fasterxml.jackson.annotation.JsonProperty("revision")
    @com.fasterxml.jackson.annotation.JsonAlias({"Revision"})
    public String revision = "";
}
