package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class MemberCandidate extends AgentRef {
    @com.fasterxml.jackson.annotation.JsonProperty("add")
    @com.fasterxml.jackson.annotation.JsonAlias({"Add"})
    public Capability add;
    @com.fasterxml.jackson.annotation.JsonProperty("multipleIdentities")
    @com.fasterxml.jackson.annotation.JsonAlias({"MultipleIdentities"})
    public Capability multipleIdentities;
    @com.fasterxml.jackson.annotation.JsonProperty("configurable")
    @com.fasterxml.jackson.annotation.JsonAlias({"Configurable"})
    public ConfigurableValue configurable;
    @com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
    public static class ConfigurableValue {
    @com.fasterxml.jackson.annotation.JsonProperty("displayName")
    @com.fasterxml.jackson.annotation.JsonAlias({"DisplayName"})
    public Capability displayName;
    @com.fasterxml.jackson.annotation.JsonProperty("model")
    @com.fasterxml.jackson.annotation.JsonAlias({"Model"})
    public Capability model;
    @com.fasterxml.jackson.annotation.JsonProperty("responsibility")
    @com.fasterxml.jackson.annotation.JsonAlias({"Responsibility"})
    public Capability responsibility;
    }
}
