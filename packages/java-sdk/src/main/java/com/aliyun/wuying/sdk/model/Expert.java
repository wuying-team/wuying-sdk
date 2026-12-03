package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class Expert extends AgentRef {
    @com.fasterxml.jackson.annotation.JsonProperty("expertId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ExpertID", "ExpertId", "expertID"})
    public String expertId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("name")
    @com.fasterxml.jackson.annotation.JsonAlias({"Name"})
    public String name = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("description")
    @com.fasterxml.jackson.annotation.JsonAlias({"Description"})
    public String description = "";
    @com.fasterxml.jackson.annotation.JsonProperty("primaryAgentId")
    @com.fasterxml.jackson.annotation.JsonAlias({"PrimaryAgentID", "PrimaryAgentId", "primaryAgentID"})
    public String primaryAgentId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("status")
    @com.fasterxml.jackson.annotation.JsonAlias({"Status"})
    public String status = "";
    @com.fasterxml.jackson.annotation.JsonProperty("capabilities")
    @com.fasterxml.jackson.annotation.JsonAlias({"Capabilities"})
    public CapabilitiesValue capabilities;
    @com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
    public static class CapabilitiesValue {
    @com.fasterxml.jackson.annotation.JsonProperty("privateChat")
    @com.fasterxml.jackson.annotation.JsonAlias({"PrivateChat"})
    public Capability privateChat;
    @com.fasterxml.jackson.annotation.JsonProperty("groupMember")
    @com.fasterxml.jackson.annotation.JsonAlias({"GroupMember"})
    public Capability groupMember;
    }
}
