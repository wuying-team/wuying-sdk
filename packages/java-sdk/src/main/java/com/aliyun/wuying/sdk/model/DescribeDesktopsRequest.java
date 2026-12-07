package com.aliyun.wuying.sdk.model;
// Public Node DTO binding from wuying-sdk-nodejs/src/manager/cloud-agent-manager.ts at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class DescribeDesktopsRequest {
    @com.fasterxml.jackson.annotation.JsonProperty("desktopIds")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonAlias({"desktopIDs"})
    public java.util.List<String> desktopIds;
    @com.fasterxml.jackson.annotation.JsonProperty("queryFotaUpdate")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public Boolean queryFotaUpdate;
    @com.fasterxml.jackson.annotation.JsonProperty("protocolType")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String protocolType;
    @com.fasterxml.jackson.annotation.JsonProperty("maxResults")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public Long maxResults;
    @com.fasterxml.jackson.annotation.JsonProperty("nextToken")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String nextToken;
    @com.fasterxml.jackson.annotation.JsonProperty("regionId")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonAlias({"regionID"})
    public String regionId;
}
