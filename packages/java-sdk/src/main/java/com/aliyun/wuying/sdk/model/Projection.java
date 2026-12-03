package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class Projection {
    @com.fasterxml.jackson.annotation.JsonProperty("phase")
    @com.fasterxml.jackson.annotation.JsonAlias({"Phase"})
    public String phase = "";
    @com.fasterxml.jackson.annotation.JsonProperty("coverage")
    @com.fasterxml.jackson.annotation.JsonAlias({"Coverage"})
    public String coverage = "";
    @com.fasterxml.jackson.annotation.JsonProperty("generation")
    @com.fasterxml.jackson.annotation.JsonAlias({"Generation"})
    public String generation = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("commitId")
    @com.fasterxml.jackson.annotation.JsonAlias({"CommitID", "CommitId", "commitID"})
    public String commitId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("viewVersion")
    @com.fasterxml.jackson.annotation.JsonAlias({"ViewVersion"})
    public String viewVersion = "";
    @com.fasterxml.jackson.annotation.JsonProperty("statusVersion")
    @com.fasterxml.jackson.annotation.JsonAlias({"StatusVersion"})
    public String statusVersion = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("lastSyncedAt")
    @com.fasterxml.jackson.annotation.JsonAlias({"LastSyncedAt"})
    public String lastSyncedAt = "";
    @com.fasterxml.jackson.annotation.JsonProperty("controlReady")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public Boolean controlReady;
    @com.fasterxml.jackson.annotation.JsonProperty("readinessDomain")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String readinessDomain;
}
