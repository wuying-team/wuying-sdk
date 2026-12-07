package com.aliyun.wuying.sdk.model;
// Public Node DTO binding from wuying-sdk-nodejs/src/model/wydrive.ts at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class AddJvsFileByOssUrlRequest {
    @com.fasterxml.jackson.annotation.JsonProperty("regionId")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonAlias({"regionID"})
    public String regionId;
    @com.fasterxml.jackson.annotation.JsonProperty("ossUrl")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String ossUrl;
    @com.fasterxml.jackson.annotation.JsonProperty("fileName")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String fileName;
    @com.fasterxml.jackson.annotation.JsonProperty("jvsBotId")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonAlias({"jvsBotID"})
    public String jvsBotId;
    @com.fasterxml.jackson.annotation.JsonProperty("jvsSessionId")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonAlias({"jvsSessionID"})
    public String jvsSessionId;
    @com.fasterxml.jackson.annotation.JsonProperty("jvsMsgId")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonAlias({"jvsMsgID"})
    public String jvsMsgId;
    @com.fasterxml.jackson.annotation.JsonProperty("productType")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String productType;
}
