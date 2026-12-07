package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/cloud_resources.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class DownloadUrlInfo {
    @com.fasterxml.jackson.annotation.JsonProperty("url")
    @com.fasterxml.jackson.annotation.JsonAlias({"URL", "Url"})
    public String url = "";
    @com.fasterxml.jackson.annotation.JsonProperty("expireTime")
    @com.fasterxml.jackson.annotation.JsonAlias({"ExpireTime"})
    public String expireTime = "";
    @com.fasterxml.jackson.annotation.JsonProperty("fileName")
    @com.fasterxml.jackson.annotation.JsonAlias({"FileName"})
    public String fileName = "";
    @com.fasterxml.jackson.annotation.JsonProperty("size")
    @com.fasterxml.jackson.annotation.JsonAlias({"Size"})
    public long size = 0L;
}
