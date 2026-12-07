package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/desktop.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class FotaUpdate {
    @com.fasterxml.jackson.annotation.JsonProperty("new_dcd_version")
    @com.fasterxml.jackson.annotation.JsonAlias({"NewDcdVersion", "New_dcd_version", "newDcdVersion"})
    public String newDcdVersion = "";
    @com.fasterxml.jackson.annotation.JsonProperty("current_app_version")
    @com.fasterxml.jackson.annotation.JsonAlias({"CurrentAppVersion", "Current_app_version", "currentAppVersion"})
    public String currentAppVersion = "";
    @com.fasterxml.jackson.annotation.JsonProperty("new_app_version")
    @com.fasterxml.jackson.annotation.JsonAlias({"NewAppVersion", "New_app_version", "newAppVersion"})
    public String newAppVersion = "";
    @com.fasterxml.jackson.annotation.JsonProperty("release_note")
    @com.fasterxml.jackson.annotation.JsonAlias({"ReleaseNote", "Release_note", "releaseNote"})
    public String releaseNote = "";
    @com.fasterxml.jackson.annotation.JsonProperty("size")
    @com.fasterxml.jackson.annotation.JsonAlias({"Size"})
    public long size = 0L;
}
