package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class InteractionOption {
    @com.fasterxml.jackson.annotation.JsonProperty("optionId")
    @com.fasterxml.jackson.annotation.JsonAlias({"OptionID", "OptionId"})
    public String optionId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("label")
    @com.fasterxml.jackson.annotation.JsonAlias({"Label", "Label"})
    public String label = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("kind")
    @com.fasterxml.jackson.annotation.JsonAlias({"Kind", "Kind"})
    public String kind = "";
}
