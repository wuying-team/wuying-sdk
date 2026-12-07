package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class Conversation extends ConversationRef {
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("presentation")
    @com.fasterxml.jackson.annotation.JsonAlias({"Presentation"})
    public ConversationPresentation presentation;
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("header")
    @com.fasterxml.jackson.annotation.JsonAlias({"Header"})
    public ConversationHeaderMetadata header;
    @com.fasterxml.jackson.annotation.JsonProperty("name")
    @com.fasterxml.jackson.annotation.JsonAlias({"Name"})
    public String name = "";
    @com.fasterxml.jackson.annotation.JsonProperty("mode")
    @com.fasterxml.jackson.annotation.JsonAlias({"Mode"})
    public String mode = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("agentId")
    @com.fasterxml.jackson.annotation.JsonAlias({"AgentID", "AgentId", "agentID"})
    public String agentId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("revision")
    @com.fasterxml.jackson.annotation.JsonAlias({"Revision"})
    public String revision = "";
    @com.fasterxml.jackson.annotation.JsonProperty("executionState")
    @com.fasterxml.jackson.annotation.JsonAlias({"ExecutionState"})
    public String executionState = "";
    @com.fasterxml.jackson.annotation.JsonProperty("availability")
    @com.fasterxml.jackson.annotation.JsonAlias({"Availability"})
    public String availability = "";
    @com.fasterxml.jackson.annotation.JsonProperty("archived")
    @com.fasterxml.jackson.annotation.JsonAlias({"Archived"})
    public boolean archived = false;
    @com.fasterxml.jackson.annotation.JsonProperty("pinned")
    @com.fasterxml.jackson.annotation.JsonAlias({"Pinned"})
    public boolean pinned = false;
    @com.fasterxml.jackson.annotation.JsonProperty("lastActivityAt")
    @com.fasterxml.jackson.annotation.JsonAlias({"LastActivityAt"})
    public String lastActivityAt = "";
    @com.fasterxml.jackson.annotation.JsonProperty("capabilities")
    @com.fasterxml.jackson.annotation.JsonAlias({"Capabilities"})
    public ConversationCapabilities capabilities;
}
