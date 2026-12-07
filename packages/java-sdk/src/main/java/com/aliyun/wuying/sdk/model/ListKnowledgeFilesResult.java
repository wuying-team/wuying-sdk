package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/cloud_resources.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class ListKnowledgeFilesResult {
    @com.fasterxml.jackson.annotation.JsonProperty("requestId")
    @com.fasterxml.jackson.annotation.JsonAlias({"RequestID", "RequestId"})
    public String requestId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("files")
    @com.fasterxml.jackson.annotation.JsonAlias({"Files", "Files"})
    public java.util.List<KnowledgeFile> files = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("totalCount")
    @com.fasterxml.jackson.annotation.JsonAlias({"TotalCount", "TotalCount"})
    public long totalCount = 0L;
    @com.fasterxml.jackson.annotation.JsonProperty("pageNumber")
    @com.fasterxml.jackson.annotation.JsonAlias({"PageNumber", "PageNumber"})
    public long pageNumber = 0L;
    @com.fasterxml.jackson.annotation.JsonProperty("pageSize")
    @com.fasterxml.jackson.annotation.JsonAlias({"PageSize", "PageSize"})
    public long pageSize = 0L;
}
