package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class Item {
    @com.fasterxml.jackson.annotation.JsonProperty("itemId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ItemID", "ItemId", "itemID"})
    public String itemId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("turnId")
    @com.fasterxml.jackson.annotation.JsonAlias({"TurnID", "TurnId", "turnID"})
    public String turnId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("messageId")
    @com.fasterxml.jackson.annotation.JsonAlias({"MessageID", "MessageId", "messageID"})
    public String messageId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("blocks")
    @com.fasterxml.jackson.annotation.JsonAlias({"Blocks"})
    public java.util.List<Block> blocks = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("state")
    @com.fasterxml.jackson.annotation.JsonAlias({"State"})
    public String state = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("outcome")
    @com.fasterxml.jackson.annotation.JsonAlias({"Outcome"})
    public String outcome = "";
    @com.fasterxml.jackson.annotation.JsonProperty("position")
    @com.fasterxml.jackson.annotation.JsonAlias({"Position"})
    public String position = "";
    @com.fasterxml.jackson.annotation.JsonProperty("revision")
    @com.fasterxml.jackson.annotation.JsonAlias({"Revision"})
    public String revision = "";
}
