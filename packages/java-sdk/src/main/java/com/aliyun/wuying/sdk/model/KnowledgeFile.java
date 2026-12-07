package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/cloud_resources.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class KnowledgeFile {
    @com.fasterxml.jackson.annotation.JsonProperty("id")
    @com.fasterxml.jackson.annotation.JsonAlias({"ID", "Id"})
    public long id = 0L;
    @com.fasterxml.jackson.annotation.JsonProperty("fileId")
    @com.fasterxml.jackson.annotation.JsonAlias({"FileID", "FileId", "fileID"})
    public String fileId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("fileName")
    @com.fasterxml.jackson.annotation.JsonAlias({"FileName"})
    public String fileName = "";
    @com.fasterxml.jackson.annotation.JsonProperty("fileSize")
    @com.fasterxml.jackson.annotation.JsonAlias({"FileSize"})
    public long fileSize = 0L;
    @com.fasterxml.jackson.annotation.JsonProperty("fileType")
    @com.fasterxml.jackson.annotation.JsonAlias({"FileType"})
    public String fileType = "";
    @com.fasterxml.jackson.annotation.JsonProperty("fileIconUrl")
    @com.fasterxml.jackson.annotation.JsonAlias({"FileIconURL", "FileIconUrl"})
    public String fileIconUrl = "";
    @com.fasterxml.jackson.annotation.JsonProperty("fileMd5")
    @com.fasterxml.jackson.annotation.JsonAlias({"FileMD5", "FileMd5"})
    public String fileMd5 = "";
    @com.fasterxml.jackson.annotation.JsonProperty("categoryId")
    @com.fasterxml.jackson.annotation.JsonAlias({"CategoryID", "CategoryId", "categoryID"})
    public String categoryId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("status")
    @com.fasterxml.jackson.annotation.JsonAlias({"Status"})
    public String status = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("failReason")
    @com.fasterxml.jackson.annotation.JsonAlias({"FailReason"})
    public String failReason = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("bailianFileId")
    @com.fasterxml.jackson.annotation.JsonAlias({"BailianFileID", "BailianFileId", "bailianFileID"})
    public String bailianFileId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("gmtCreated")
    @com.fasterxml.jackson.annotation.JsonAlias({"GmtCreated"})
    public String gmtCreated = "";
    @com.fasterxml.jackson.annotation.JsonProperty("gmtModified")
    @com.fasterxml.jackson.annotation.JsonAlias({"GmtModified"})
    public String gmtModified = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("gmtCompleted")
    @com.fasterxml.jackson.annotation.JsonAlias({"GmtCompleted"})
    public String gmtCompleted = "";
}
