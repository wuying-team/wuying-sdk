package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class CommandReceiptRef extends RuntimeRef {
    @com.fasterxml.jackson.annotation.JsonProperty("clientCommandId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ClientCommandID", "ClientCommandId", "clientCommandID"})
    public String clientCommandId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("conversationId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ConversationID", "ConversationId", "conversationID"})
    public String conversationId = "";
}
