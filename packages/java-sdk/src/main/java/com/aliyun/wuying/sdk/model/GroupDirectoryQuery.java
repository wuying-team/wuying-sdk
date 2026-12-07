package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/group_sync.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class GroupDirectoryQuery {
    @com.fasterxml.jackson.annotation.JsonProperty("runtimeId")
    @com.fasterxml.jackson.annotation.JsonAlias({"RuntimeID", "RuntimeId", "runtimeID"})
    public String runtimeId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("conversationId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ConversationID", "ConversationId", "conversationID"})
    public String conversationId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("controllerClientInstanceId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ControllerClientInstanceID", "ControllerClientInstanceId", "controllerClientInstanceID"})
    public String controllerClientInstanceId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("cursor")
    @com.fasterxml.jackson.annotation.JsonAlias({"Cursor"})
    public String cursor = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_DEFAULT)
    @com.fasterxml.jackson.annotation.JsonProperty("limit")
    @com.fasterxml.jackson.annotation.JsonAlias({"Limit"})
    public int limit = 0;
}
