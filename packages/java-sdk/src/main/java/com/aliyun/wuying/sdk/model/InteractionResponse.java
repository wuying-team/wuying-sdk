package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class InteractionResponse {
    @com.fasterxml.jackson.annotation.JsonProperty("interactionId")
    @com.fasterxml.jackson.annotation.JsonAlias({"InteractionID", "InteractionId", "interactionID"})
    public String interactionId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("state")
    @com.fasterxml.jackson.annotation.JsonAlias({"State"})
    public String state = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("status")
    @com.fasterxml.jackson.annotation.JsonAlias({"Status"})
    public String status = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("outcome")
    @com.fasterxml.jackson.annotation.JsonAlias({"Outcome"})
    public String outcome = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("selectedOptionId")
    @com.fasterxml.jackson.annotation.JsonAlias({"SelectedOptionID", "SelectedOptionId", "selectedOptionID"})
    public String selectedOptionId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("resolvedAt")
    @com.fasterxml.jackson.annotation.JsonAlias({"ResolvedAt"})
    public String resolvedAt = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_DEFAULT)
    @com.fasterxml.jackson.annotation.JsonProperty("isAuto")
    @com.fasterxml.jackson.annotation.JsonAlias({"IsAuto"})
    public boolean isAuto = false;
}
