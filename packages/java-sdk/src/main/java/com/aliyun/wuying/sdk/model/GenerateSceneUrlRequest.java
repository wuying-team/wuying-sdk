package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go manager/types.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class GenerateSceneUrlRequest {
    @com.fasterxml.jackson.annotation.JsonProperty("desktop_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"DesktopId", "Desktop_id", "desktopId", "desktopID"})
    public String desktopId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("region_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"RegionId", "Region_id", "regionId", "regionID"})
    public String regionId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("scene")
    @com.fasterxml.jackson.annotation.JsonAlias({"Scene"})
    public String scene = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("client_os")
    @com.fasterxml.jackson.annotation.JsonAlias({"ClientOS", "Client_os", "clientOs", "clientOS"})
    public String clientOs = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("client_type")
    @com.fasterxml.jackson.annotation.JsonAlias({"ClientType", "Client_type", "clientType"})
    public String clientType = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("uuid")
    @com.fasterxml.jackson.annotation.JsonAlias({"Uuid"})
    public String uuid = "";
}
