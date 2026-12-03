package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class AgentModelCatalog {
    @com.fasterxml.jackson.annotation.JsonProperty("models")
    @com.fasterxml.jackson.annotation.JsonAlias({"Models"})
    public java.util.List<Model> models = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("defaultModelId")
    @com.fasterxml.jackson.annotation.JsonAlias({"DefaultModelID", "DefaultModelId", "defaultModelID"})
    public String defaultModelId = "";
}
