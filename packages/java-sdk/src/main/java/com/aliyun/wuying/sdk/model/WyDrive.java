package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/cloud_resources.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class WyDrive {
    @com.fasterxml.jackson.annotation.JsonProperty("wyDriveId")
    @com.fasterxml.jackson.annotation.JsonAlias({"WyDriveID", "WyDriveId", "wyDriveID"})
    public String wyDriveId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("createdTime")
    @com.fasterxml.jackson.annotation.JsonAlias({"CreatedTime"})
    public String createdTime = "";
    @com.fasterxml.jackson.annotation.JsonProperty("regionId")
    @com.fasterxml.jackson.annotation.JsonAlias({"RegionID", "RegionId", "regionID"})
    public String regionId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("name")
    @com.fasterxml.jackson.annotation.JsonAlias({"Name"})
    public String name = "";
    @com.fasterxml.jackson.annotation.JsonProperty("ownerId")
    @com.fasterxml.jackson.annotation.JsonAlias({"OwnerID", "OwnerId", "ownerID"})
    public String ownerId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("totalSize")
    @com.fasterxml.jackson.annotation.JsonAlias({"TotalSize"})
    public long totalSize = 0L;
    @com.fasterxml.jackson.annotation.JsonProperty("usedSize")
    @com.fasterxml.jackson.annotation.JsonAlias({"UsedSize"})
    public long usedSize = 0L;
    @com.fasterxml.jackson.annotation.JsonProperty("status")
    @com.fasterxml.jackson.annotation.JsonAlias({"Status"})
    public String status = "";
    @com.fasterxml.jackson.annotation.JsonProperty("botId")
    @com.fasterxml.jackson.annotation.JsonAlias({"BotID", "BotId", "botID"})
    public String botId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("botIcon")
    @com.fasterxml.jackson.annotation.JsonAlias({"BotIcon"})
    public String botIcon = "";
    @com.fasterxml.jackson.annotation.JsonProperty("deletable")
    @com.fasterxml.jackson.annotation.JsonAlias({"Deletable"})
    public boolean deletable = false;
    @com.fasterxml.jackson.annotation.JsonProperty("enableAutoSync")
    @com.fasterxml.jackson.annotation.JsonAlias({"EnableAutoSync"})
    public boolean enableAutoSync = false;
}
