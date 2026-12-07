package com.aliyun.wuying.sdk.model;
// Public Node DTO binding from wuying-sdk-nodejs/src/model/wydrive.ts at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class JvsMsg {
    @com.fasterxml.jackson.annotation.JsonProperty("msgId")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonAlias({"msgID"})
    public String msgId;
    @com.fasterxml.jackson.annotation.JsonProperty("msgTime")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String msgTime;
}
