package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class DraftAttachment extends DraftRef {
    @com.fasterxml.jackson.annotation.JsonProperty("attachmentId")
    @com.fasterxml.jackson.annotation.JsonAlias({"AttachmentID", "AttachmentId", "attachmentID"})
    public String attachmentId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("name")
    @com.fasterxml.jackson.annotation.JsonAlias({"Name"})
    public String name = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("mime")
    @com.fasterxml.jackson.annotation.JsonAlias({"Mime"})
    public String mime = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("size")
    @com.fasterxml.jackson.annotation.JsonAlias({"Size"})
    public String size = "";
    @com.fasterxml.jackson.annotation.JsonProperty("kind")
    @com.fasterxml.jackson.annotation.JsonAlias({"Kind"})
    public String kind = "";
    @com.fasterxml.jackson.annotation.JsonProperty("createdAt")
    @com.fasterxml.jackson.annotation.JsonAlias({"CreatedAt"})
    public String createdAt = "";
}
