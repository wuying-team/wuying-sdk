package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class AttachmentAccess {
    @com.fasterxml.jackson.annotation.JsonProperty("url")
    @com.fasterxml.jackson.annotation.JsonAlias({"URL", "Url"})
    public String url = "";
    @com.fasterxml.jackson.annotation.JsonProperty("expiresAt")
    @com.fasterxml.jackson.annotation.JsonAlias({"ExpiresAt", "ExpiresAt"})
    public String expiresAt = "";
}
