package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/cloud_resources.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class WyDriveFile {
    @com.fasterxml.jackson.annotation.JsonProperty("fileId")
    @com.fasterxml.jackson.annotation.JsonAlias({"FileID", "FileId", "fileID"})
    public String fileId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("fileName")
    @com.fasterxml.jackson.annotation.JsonAlias({"FileName"})
    public String fileName = "";
    @com.fasterxml.jackson.annotation.JsonProperty("path")
    @com.fasterxml.jackson.annotation.JsonAlias({"Path"})
    public String path = "";
    @com.fasterxml.jackson.annotation.JsonProperty("fileType")
    @com.fasterxml.jackson.annotation.JsonAlias({"FileType"})
    public String fileType = "";
    @com.fasterxml.jackson.annotation.JsonProperty("size")
    @com.fasterxml.jackson.annotation.JsonAlias({"Size"})
    public long size = 0L;
    @com.fasterxml.jackson.annotation.JsonProperty("status")
    @com.fasterxml.jackson.annotation.JsonAlias({"Status"})
    public String status = "";
    @com.fasterxml.jackson.annotation.JsonProperty("fileFormatIconUrl")
    @com.fasterxml.jackson.annotation.JsonAlias({"FileFormatIconURL", "FileFormatIconUrl"})
    public String fileFormatIconUrl = "";
    @com.fasterxml.jackson.annotation.JsonProperty("gmtCreate")
    @com.fasterxml.jackson.annotation.JsonAlias({"GmtCreate"})
    public String gmtCreate = "";
    @com.fasterxml.jackson.annotation.JsonProperty("gmtModified")
    @com.fasterxml.jackson.annotation.JsonAlias({"GmtModified"})
    public String gmtModified = "";
    @com.fasterxml.jackson.annotation.JsonProperty("eTag")
    @com.fasterxml.jackson.annotation.JsonAlias({"ETag"})
    public String eTag = "";
    @com.fasterxml.jackson.annotation.JsonProperty("parentFileId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ParentFileID", "ParentFileId", "parentFileID"})
    public String parentFileId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("parentFileName")
    @com.fasterxml.jackson.annotation.JsonAlias({"ParentFileName"})
    public String parentFileName = "";
    @com.fasterxml.jackson.annotation.JsonProperty("supportPreview")
    @com.fasterxml.jackson.annotation.JsonAlias({"SupportPreview"})
    public boolean supportPreview = false;
    @com.fasterxml.jackson.annotation.JsonProperty("creator")
    @com.fasterxml.jackson.annotation.JsonAlias({"Creator"})
    public String creator = "";
    @com.fasterxml.jackson.annotation.JsonProperty("tags")
    @com.fasterxml.jackson.annotation.JsonAlias({"Tags"})
    public java.util.List<FileTag> tags = new java.util.ArrayList<>();
}
