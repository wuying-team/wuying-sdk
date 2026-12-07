package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class ConversationCapabilities {
    @com.fasterxml.jackson.annotation.JsonProperty("send")
    @com.fasterxml.jackson.annotation.JsonAlias({"Send", "Send"})
    public Capability send;
    @com.fasterxml.jackson.annotation.JsonProperty("configure")
    @com.fasterxml.jackson.annotation.JsonAlias({"Configure", "Configure"})
    public Capability configure;
    @com.fasterxml.jackson.annotation.JsonProperty("members")
    @com.fasterxml.jackson.annotation.JsonAlias({"Members", "Members"})
    public Capability members;
}
