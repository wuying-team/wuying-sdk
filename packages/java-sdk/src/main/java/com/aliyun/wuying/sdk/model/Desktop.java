package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/desktop.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class Desktop {
    @com.fasterxml.jackson.annotation.JsonProperty("desktop_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"DesktopId", "Desktop_id", "desktopId", "desktopID"})
    public String desktopId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("desktop_name")
    @com.fasterxml.jackson.annotation.JsonAlias({"DesktopName", "Desktop_name", "desktopName"})
    public String desktopName = "";
    @com.fasterxml.jackson.annotation.JsonProperty("status")
    @com.fasterxml.jackson.annotation.JsonAlias({"Status"})
    public String status = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("fota_update")
    @com.fasterxml.jackson.annotation.JsonAlias({"FotaUpdate", "Fota_update", "fotaUpdate"})
    public FotaUpdate fotaUpdate;
}
