package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/cloud_resources.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class DeleteWyDriveFileRequest {
    @com.fasterxml.jackson.annotation.JsonProperty("regionId")
    @com.fasterxml.jackson.annotation.JsonAlias({"RegionID", "RegionId", "regionID"})
    public String regionId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("fileId")
    @com.fasterxml.jackson.annotation.JsonAlias({"FileID", "FileId", "fileID"})
    public String fileId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("filePath")
    @com.fasterxml.jackson.annotation.JsonAlias({"FilePath"})
    public String filePath = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("wyDriveId")
    @com.fasterxml.jackson.annotation.JsonAlias({"WyDriveID", "WyDriveId", "wyDriveID"})
    public String wyDriveId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("fileName")
    @com.fasterxml.jackson.annotation.JsonAlias({"FileName"})
    public String fileName = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("eTag")
    @com.fasterxml.jackson.annotation.JsonAlias({"ETag"})
    public String eTag = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("isSyncDisk")
    @com.fasterxml.jackson.annotation.JsonAlias({"IsSyncDisk"})
    public Boolean isSyncDisk;
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("productType")
    @com.fasterxml.jackson.annotation.JsonAlias({"ProductType"})
    public String productType = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("parentFolderPath")
    @com.fasterxml.jackson.annotation.JsonAlias({"ParentFolderPath"})
    public String parentFolderPath = "";
}
