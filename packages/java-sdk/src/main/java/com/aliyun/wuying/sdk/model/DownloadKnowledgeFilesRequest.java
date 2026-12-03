package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/cloud_resources.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class DownloadKnowledgeFilesRequest {
    @com.fasterxml.jackson.annotation.JsonProperty("knowledgeSpaceId")
    @com.fasterxml.jackson.annotation.JsonAlias({"KnowledgeSpaceID", "KnowledgeSpaceId", "knowledgeSpaceID"})
    public String knowledgeSpaceId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("files")
    @com.fasterxml.jackson.annotation.JsonAlias({"Files"})
    public java.util.List<DownloadFileRef> files = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("uuid")
    @com.fasterxml.jackson.annotation.JsonAlias({"UUID", "Uuid"})
    public String uuid = "";
}
