package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class ComposerCapabilities extends ConversationRef {
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("agentId")
    @com.fasterxml.jackson.annotation.JsonAlias({"AgentID", "AgentId", "agentID"})
    public String agentId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("memberId")
    @com.fasterxml.jackson.annotation.JsonAlias({"MemberID", "MemberId", "memberID"})
    public String memberId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("capabilities")
    @com.fasterxml.jackson.annotation.JsonAlias({"Capabilities"})
    public java.util.Map<String, Capability> capabilities = new java.util.LinkedHashMap<>();
    @com.fasterxml.jackson.annotation.JsonProperty("configOptions")
    @com.fasterxml.jackson.annotation.JsonAlias({"ConfigOptions"})
    public java.util.List<ComposerOption> configOptions = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("attachments")
    @com.fasterxml.jackson.annotation.JsonAlias({"Attachments"})
    public AttachmentsValue attachments;
    @com.fasterxml.jackson.annotation.JsonProperty("revision")
    @com.fasterxml.jackson.annotation.JsonAlias({"Revision"})
    public String revision = "";
    @com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
    public static class AttachmentsValue {
    @com.fasterxml.jackson.annotation.JsonProperty("maxFileBytes")
    @com.fasterxml.jackson.annotation.JsonAlias({"MaxFileBytes"})
    public String maxFileBytes = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("maxCount")
    @com.fasterxml.jackson.annotation.JsonAlias({"MaxCount"})
    public Integer maxCount;
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("mimeTypes")
    @com.fasterxml.jackson.annotation.JsonAlias({"MimeTypes"})
    public java.util.List<String> mimeTypes = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("coverage")
    @com.fasterxml.jackson.annotation.JsonAlias({"Coverage"})
    public Coverage coverage;
    }
}
