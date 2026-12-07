package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class ConversationPresentation {
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("productId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ProductID", "ProductId", "productID"})
    public String productId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("environmentId")
    @com.fasterxml.jackson.annotation.JsonAlias({"EnvironmentID", "EnvironmentId", "environmentID"})
    public String environmentId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("environmentName")
    @com.fasterxml.jackson.annotation.JsonAlias({"EnvironmentName"})
    public String environmentName = "";
    @com.fasterxml.jackson.annotation.JsonProperty("kind")
    @com.fasterxml.jackson.annotation.JsonAlias({"Kind"})
    public String kind = "";
    @com.fasterxml.jackson.annotation.JsonProperty("visibleInSidebar")
    @com.fasterxml.jackson.annotation.JsonAlias({"VisibleInSidebar"})
    public boolean visibleInSidebar = false;
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("pinOrder")
    @com.fasterxml.jackson.annotation.JsonAlias({"PinOrder"})
    public String pinOrder = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("pinnedAt")
    @com.fasterxml.jackson.annotation.JsonAlias({"PinnedAt"})
    public String pinnedAt = "";
}
