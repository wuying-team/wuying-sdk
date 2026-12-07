package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class PresentationItem {
    @com.fasterxml.jackson.annotation.JsonProperty("itemId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ItemID", "ItemId", "itemID"})
    public String itemId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("messageId")
    @com.fasterxml.jackson.annotation.JsonAlias({"MessageID", "MessageId", "messageID"})
    public String messageId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("turnId")
    @com.fasterxml.jackson.annotation.JsonAlias({"TurnID", "TurnId", "turnID"})
    public String turnId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("memberId")
    @com.fasterxml.jackson.annotation.JsonAlias({"MemberID", "MemberId", "memberID"})
    public String memberId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("toolCallId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ToolCallID", "ToolCallId", "toolCallID"})
    public String toolCallId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("order")
    @com.fasterxml.jackson.annotation.JsonAlias({"Order"})
    public String order = "";
    @com.fasterxml.jackson.annotation.JsonProperty("revision")
    @com.fasterxml.jackson.annotation.JsonAlias({"Revision"})
    public String revision = "";
    @com.fasterxml.jackson.annotation.JsonProperty("state")
    @com.fasterxml.jackson.annotation.JsonAlias({"State"})
    public String state = "";
    @com.fasterxml.jackson.annotation.JsonProperty("kind")
    @com.fasterxml.jackson.annotation.JsonAlias({"Kind"})
    public String kind = "";
    @com.fasterxml.jackson.annotation.JsonProperty("payload")
    @com.fasterxml.jackson.annotation.JsonAlias({"Payload"})
    public ProcessPayload payload;
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("timing")
    @com.fasterxml.jackson.annotation.JsonAlias({"Timing"})
    public ExecutionTiming timing;
}
