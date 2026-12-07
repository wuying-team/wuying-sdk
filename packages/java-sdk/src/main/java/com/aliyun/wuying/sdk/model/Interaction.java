package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class Interaction extends ConversationRef {
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("unavailableReason")
    @com.fasterxml.jackson.annotation.JsonAlias({"UnavailableReason"})
    public String unavailableReason = "";
    @com.fasterxml.jackson.annotation.JsonProperty("interactionId")
    @com.fasterxml.jackson.annotation.JsonAlias({"InteractionID", "InteractionId", "interactionID"})
    public String interactionId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("turnId")
    @com.fasterxml.jackson.annotation.JsonAlias({"TurnID", "TurnId", "turnID"})
    public String turnId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("kind")
    @com.fasterxml.jackson.annotation.JsonAlias({"Kind"})
    public String kind = "";
    @com.fasterxml.jackson.annotation.JsonProperty("state")
    @com.fasterxml.jackson.annotation.JsonAlias({"State"})
    public String state = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("outcome")
    @com.fasterxml.jackson.annotation.JsonAlias({"Outcome"})
    public String outcome = "";
    @com.fasterxml.jackson.annotation.JsonProperty("deliveryState")
    @com.fasterxml.jackson.annotation.JsonAlias({"DeliveryState"})
    public String deliveryState = "";
    @com.fasterxml.jackson.annotation.JsonProperty("title")
    @com.fasterxml.jackson.annotation.JsonAlias({"Title"})
    public String title = "";
    @com.fasterxml.jackson.annotation.JsonProperty("revision")
    @com.fasterxml.jackson.annotation.JsonAlias({"Revision"})
    public String revision = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("writeVersion")
    @com.fasterxml.jackson.annotation.JsonAlias({"WriteVersion"})
    public String writeVersion = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("options")
    @com.fasterxml.jackson.annotation.JsonAlias({"Options"})
    public java.util.List<InteractionOption> options = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("questions")
    @com.fasterxml.jackson.annotation.JsonAlias({"Questions"})
    public java.util.List<Question> questions = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_DEFAULT)
    @com.fasterxml.jackson.annotation.JsonProperty("allowSkip")
    @com.fasterxml.jackson.annotation.JsonAlias({"AllowSkip"})
    public boolean allowSkip = false;
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("agentId")
    @com.fasterxml.jackson.annotation.JsonAlias({"AgentID", "AgentId", "agentID"})
    public String agentId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("ownerConversationId")
    @com.fasterxml.jackson.annotation.JsonAlias({"OwnerConversationID", "OwnerConversationId", "ownerConversationID"})
    public String ownerConversationId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("expiresAt")
    @com.fasterxml.jackson.annotation.JsonAlias({"ExpiresAt"})
    public String expiresAt = "";
    @com.fasterxml.jackson.annotation.JsonProperty("canonicalInteractionId")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonAlias({"canonicalInteractionID"})
    public String canonicalInteractionId;
    @com.fasterxml.jackson.annotation.JsonProperty("identityAliases")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public java.util.List<String> identityAliases;
    @com.fasterxml.jackson.annotation.JsonProperty("validity")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String validity;
}
