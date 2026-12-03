package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class ExecutionActivity extends ConversationRef {
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("scope")
    @com.fasterxml.jackson.annotation.JsonAlias({"Scope"})
    public String scope = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("messageId")
    @com.fasterxml.jackson.annotation.JsonAlias({"MessageID", "MessageId", "messageID"})
    public String messageId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("memberId")
    @com.fasterxml.jackson.annotation.JsonAlias({"MemberID", "MemberId", "memberID"})
    public String memberId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("canonicalItemId")
    @com.fasterxml.jackson.annotation.JsonAlias({"CanonicalItemID", "CanonicalItemId", "canonicalItemID"})
    public String canonicalItemId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("toolCallId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ToolCallID", "ToolCallId", "toolCallID"})
    public String toolCallId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("activityId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ActivityID", "ActivityId", "activityID"})
    public String activityId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("turnId")
    @com.fasterxml.jackson.annotation.JsonAlias({"TurnID", "TurnId", "turnID"})
    public String turnId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("kind")
    @com.fasterxml.jackson.annotation.JsonAlias({"Kind"})
    public String kind = "";
    @com.fasterxml.jackson.annotation.JsonProperty("name")
    @com.fasterxml.jackson.annotation.JsonAlias({"Name"})
    public String name = "";
    @com.fasterxml.jackson.annotation.JsonProperty("text")
    @com.fasterxml.jackson.annotation.JsonAlias({"Text"})
    public String text = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("result")
    @com.fasterxml.jackson.annotation.JsonAlias({"Result"})
    public String result = "";
    @com.fasterxml.jackson.annotation.JsonProperty("state")
    @com.fasterxml.jackson.annotation.JsonAlias({"State"})
    public String state = "";
    @com.fasterxml.jackson.annotation.JsonProperty("sequence")
    @com.fasterxml.jackson.annotation.JsonAlias({"Sequence"})
    public String sequence = "";
    @com.fasterxml.jackson.annotation.JsonProperty("revision")
    @com.fasterxml.jackson.annotation.JsonAlias({"Revision"})
    public String revision = "";
    @com.fasterxml.jackson.annotation.JsonProperty("frameCount")
    @com.fasterxml.jackson.annotation.JsonAlias({"FrameCount"})
    public int frameCount = 0;
}
