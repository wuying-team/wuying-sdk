package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/cloud_resources.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class KnowledgeSpace {
    @com.fasterxml.jackson.annotation.JsonProperty("spaceId")
    @com.fasterxml.jackson.annotation.JsonAlias({"SpaceID", "SpaceId", "spaceID"})
    public String spaceId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("spaceName")
    @com.fasterxml.jackson.annotation.JsonAlias({"SpaceName"})
    public String spaceName = "";
    @com.fasterxml.jackson.annotation.JsonProperty("regionId")
    @com.fasterxml.jackson.annotation.JsonAlias({"RegionID", "RegionId", "regionID"})
    public String regionId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("wyDriveId")
    @com.fasterxml.jackson.annotation.JsonAlias({"WyDriveID", "WyDriveId", "wyDriveID"})
    public String wyDriveId = "";
}
