package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class Model {
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("isDefault")
    @com.fasterxml.jackson.annotation.JsonAlias({"IsDefault"})
    public Boolean isDefault;
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("providerName")
    @com.fasterxml.jackson.annotation.JsonAlias({"ProviderName"})
    public String providerName = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("groupName")
    @com.fasterxml.jackson.annotation.JsonAlias({"GroupName"})
    public String groupName = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("sortOrder")
    @com.fasterxml.jackson.annotation.JsonAlias({"SortOrder"})
    public Double sortOrder;
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("description")
    @com.fasterxml.jackson.annotation.JsonAlias({"Description"})
    public String description = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("features")
    @com.fasterxml.jackson.annotation.JsonAlias({"Features"})
    public java.util.Map<String, Boolean> features = new java.util.LinkedHashMap<>();
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("thinking")
    @com.fasterxml.jackson.annotation.JsonAlias({"Thinking"})
    public ThinkingConfig thinking;
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("inputModalities")
    @com.fasterxml.jackson.annotation.JsonAlias({"InputModalities"})
    public java.util.List<String> inputModalities = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("modelId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ModelID", "ModelId", "modelID"})
    public String modelId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("name")
    @com.fasterxml.jackson.annotation.JsonAlias({"Name"})
    public String name = "";
    @com.fasterxml.jackson.annotation.JsonProperty("available")
    @com.fasterxml.jackson.annotation.JsonAlias({"Available"})
    public boolean available = false;
    @com.fasterxml.jackson.annotation.JsonProperty("revision")
    @com.fasterxml.jackson.annotation.JsonAlias({"Revision"})
    public String revision = "";
}
