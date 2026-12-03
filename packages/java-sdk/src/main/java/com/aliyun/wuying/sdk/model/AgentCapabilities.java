package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class AgentCapabilities {
    @com.fasterxml.jackson.annotation.JsonProperty("group")
    @com.fasterxml.jackson.annotation.JsonAlias({"Group", "Group"})
    public Capability group;
    @com.fasterxml.jackson.annotation.JsonProperty("modelConfig")
    @com.fasterxml.jackson.annotation.JsonAlias({"ModelConfig", "ModelConfig"})
    public Capability modelConfig;
    @com.fasterxml.jackson.annotation.JsonProperty("cancel")
    @com.fasterxml.jackson.annotation.JsonAlias({"Cancel", "Cancel"})
    public Capability cancel;
}
