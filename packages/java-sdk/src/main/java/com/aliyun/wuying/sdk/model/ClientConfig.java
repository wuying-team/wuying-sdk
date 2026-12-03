package com.aliyun.wuying.sdk.model;
// Public Node DTO binding from wuying-sdk-nodejs/src/model/business.ts at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class ClientConfig {
    @com.fasterxml.jackson.annotation.JsonProperty("relayRequestDiagnostics")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public Boolean relayRequestDiagnostics;
    @com.fasterxml.jackson.annotation.JsonProperty("relayMaxDataBytes")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public Long relayMaxDataBytes;
    @com.fasterxml.jackson.annotation.JsonProperty("clientId")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonAlias({"clientID"})
    public String clientId;
    @com.fasterxml.jackson.annotation.JsonProperty("readinessMode")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String readinessMode;
    @com.fasterxml.jackson.annotation.JsonProperty("initialSync")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public InitialSyncValue initialSync;
    @com.fasterxml.jackson.annotation.JsonProperty("directory")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public DirectoryValue directory;
    @com.fasterxml.jackson.annotation.JsonProperty("streaming")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public StreamingValue streaming;
    public static class InitialSyncValue {
    @com.fasterxml.jackson.annotation.JsonProperty("readyGroupLimit")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public Long readyGroupLimit;
    @com.fasterxml.jackson.annotation.JsonProperty("waitForAllGroups")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public Boolean waitForAllGroups;
    }
    public static class DirectoryValue {
    @com.fasterxml.jackson.annotation.JsonProperty("reconcileIntervalMs")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public Long reconcileIntervalMs;
    }
    public static class StreamingValue {
    @com.fasterxml.jackson.annotation.JsonProperty("enabled")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public Boolean enabled;
    @com.fasterxml.jackson.annotation.JsonProperty("onEvent")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public Object onEvent;
    }
}
