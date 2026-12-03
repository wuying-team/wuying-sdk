package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/agent.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class RuntimeResourceInfo {
    @com.fasterxml.jackson.annotation.JsonProperty("resource_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"ResourceId", "Resource_id", "resourceId", "resourceID"})
    public String resourceId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("resource_status")
    @com.fasterxml.jackson.annotation.JsonAlias({"ResourceStatus", "Resource_status", "resourceStatus"})
    public String resourceStatus = "";
    @com.fasterxml.jackson.annotation.JsonProperty("resource_name")
    @com.fasterxml.jackson.annotation.JsonAlias({"ResourceName", "Resource_name", "resourceName"})
    public String resourceName = "";
    @com.fasterxml.jackson.annotation.JsonProperty("local_device_name")
    @com.fasterxml.jackson.annotation.JsonAlias({"LocalDeviceName", "Local_device_name", "localDeviceName"})
    public String localDeviceName = "";
}
