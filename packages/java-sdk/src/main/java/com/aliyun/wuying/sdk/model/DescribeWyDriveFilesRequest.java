package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/cloud_resources.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class DescribeWyDriveFilesRequest {
    @com.fasterxml.jackson.annotation.JsonProperty("regionId")
    @com.fasterxml.jackson.annotation.JsonAlias({"RegionID", "RegionId", "regionID"})
    public String regionId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("wyDriveId")
    @com.fasterxml.jackson.annotation.JsonAlias({"WyDriveID", "WyDriveId", "wyDriveID"})
    public String wyDriveId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("parentFolderId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ParentFolderID", "ParentFolderId", "parentFolderID"})
    public String parentFolderId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("parentFolderPath")
    @com.fasterxml.jackson.annotation.JsonAlias({"ParentFolderPath"})
    public String parentFolderPath = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("fileNameFilter")
    @com.fasterxml.jackson.annotation.JsonAlias({"FileNameFilter"})
    public String fileNameFilter = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("orderType")
    @com.fasterxml.jackson.annotation.JsonAlias({"OrderType"})
    public String orderType = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("productType")
    @com.fasterxml.jackson.annotation.JsonAlias({"ProductType"})
    public String productType = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("jvsSessionId")
    @com.fasterxml.jackson.annotation.JsonAlias({"JvsSessionID", "JvsSessionId", "jvsSessionID"})
    public String jvsSessionId = "";
}
