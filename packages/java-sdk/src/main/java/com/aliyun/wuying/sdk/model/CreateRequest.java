package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class CreateRequest extends RuntimeRef {
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("workspaceId")
    @com.fasterxml.jackson.annotation.JsonAlias({"WorkspaceID", "WorkspaceId", "workspaceID"})
    public String workspaceId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("subAgentId")
    @com.fasterxml.jackson.annotation.JsonAlias({"SubAgentID", "SubAgentId", "subAgentID"})
    public String subAgentId = "";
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
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("coordinatorAgentId")
    @com.fasterxml.jackson.annotation.JsonAlias({"CoordinatorAgentID", "CoordinatorAgentId", "coordinatorAgentID"})
    public String coordinatorAgentId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("members")
    @com.fasterxml.jackson.annotation.JsonAlias({"Members"})
    public java.util.List<CreateMember> members = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("config")
    @com.fasterxml.jackson.annotation.JsonAlias({"Config"})
    public ConversationSettings config;
}
