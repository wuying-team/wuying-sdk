package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/cloud_resources.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class DescribeWyDrivesResult {
    @com.fasterxml.jackson.annotation.JsonProperty("requestId")
    @com.fasterxml.jackson.annotation.JsonAlias({"RequestID", "RequestId"})
    public String requestId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("drives")
    @com.fasterxml.jackson.annotation.JsonAlias({"Drives", "Drives"})
    public java.util.List<WyDrive> drives = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("totalSize")
    @com.fasterxml.jackson.annotation.JsonAlias({"TotalSize", "TotalSize"})
    public long totalSize = 0L;
    @com.fasterxml.jackson.annotation.JsonProperty("usedSize")
    @com.fasterxml.jackson.annotation.JsonAlias({"UsedSize", "UsedSize"})
    public long usedSize = 0L;
    @com.fasterxml.jackson.annotation.JsonProperty("capacityNotEnough")
    @com.fasterxml.jackson.annotation.JsonAlias({"CapacityNotEnough", "CapacityNotEnough"})
    public boolean capacityNotEnough = false;
}
