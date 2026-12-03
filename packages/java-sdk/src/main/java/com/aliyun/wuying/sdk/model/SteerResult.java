package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class SteerResult {
    @com.fasterxml.jackson.annotation.JsonProperty("state")
    @com.fasterxml.jackson.annotation.JsonAlias({"State", "State"})
    public String state = "";
    @com.fasterxml.jackson.annotation.JsonProperty("turnId")
    @com.fasterxml.jackson.annotation.JsonAlias({"TurnID", "TurnId"})
    public String turnId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("messageId")
    @com.fasterxml.jackson.annotation.JsonAlias({"MessageID", "MessageId"})
    public String messageId = "";
}
