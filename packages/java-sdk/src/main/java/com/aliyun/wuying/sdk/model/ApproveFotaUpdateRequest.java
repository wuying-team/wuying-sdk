package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go manager/types.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class ApproveFotaUpdateRequest {
    @com.fasterxml.jackson.annotation.JsonProperty("resource_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"ResourceId", "Resource_id", "resourceId", "resourceID"})
    public String resourceId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("app_version")
    @com.fasterxml.jackson.annotation.JsonAlias({"AppVersion", "App_version", "appVersion"})
    public String appVersion = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("uuid")
    @com.fasterxml.jackson.annotation.JsonAlias({"Uuid"})
    public String uuid = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("target_status")
    @com.fasterxml.jackson.annotation.JsonAlias({"TargetStatus", "Target_status", "targetStatus"})
    public String targetStatus = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("region_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"RegionId", "Region_id", "regionId", "regionID"})
    public String regionId = "";
}
