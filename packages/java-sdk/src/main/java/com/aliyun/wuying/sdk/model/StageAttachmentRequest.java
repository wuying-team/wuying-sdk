package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class StageAttachmentRequest extends ConversationRef {
    @com.fasterxml.jackson.annotation.JsonIgnore
    public byte[] data = new byte[0];
    @com.fasterxml.jackson.annotation.JsonProperty("name")
    @com.fasterxml.jackson.annotation.JsonAlias({"Name", "Name"})
    public String name = "";
    @com.fasterxml.jackson.annotation.JsonProperty("mime")
    @com.fasterxml.jackson.annotation.JsonAlias({"Mime", "Mime"})
    public String mime = "";
}
