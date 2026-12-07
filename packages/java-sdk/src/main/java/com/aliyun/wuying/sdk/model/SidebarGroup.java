package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class SidebarGroup {
    @com.fasterxml.jackson.annotation.JsonProperty("groupKey")
    @com.fasterxml.jackson.annotation.JsonAlias({"GroupKey"})
    public String groupKey = "";
    @com.fasterxml.jackson.annotation.JsonProperty("kind")
    @com.fasterxml.jackson.annotation.JsonAlias({"Kind"})
    public String kind = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("displayName")
    @com.fasterxml.jackson.annotation.JsonAlias({"DisplayName"})
    public String displayName = "";
    @com.fasterxml.jackson.annotation.JsonProperty("count")
    @com.fasterxml.jackson.annotation.JsonAlias({"Count"})
    public Integer count;
    @com.fasterxml.jackson.annotation.JsonProperty("countAccuracy")
    @com.fasterxml.jackson.annotation.JsonAlias({"CountAccuracy"})
    public String countAccuracy = "";
    @com.fasterxml.jackson.annotation.JsonProperty("lastActivityAt")
    @com.fasterxml.jackson.annotation.JsonAlias({"LastActivityAt"})
    public String lastActivityAt = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("productId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ProductID", "ProductId", "productID"})
    public String productId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("runtimeId")
    @com.fasterxml.jackson.annotation.JsonAlias({"RuntimeID", "RuntimeId", "runtimeID"})
    public String runtimeId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("environmentId")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonAlias({"environmentID"})
    public String environmentId;
    @com.fasterxml.jackson.annotation.JsonProperty("environmentType")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String environmentType;
}
