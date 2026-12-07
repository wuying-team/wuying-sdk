package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class QuestionAnswer {
    @com.fasterxml.jackson.annotation.JsonProperty("questionId")
    @com.fasterxml.jackson.annotation.JsonAlias({"QuestionID", "QuestionId"})
    public String questionId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("optionIds")
    @com.fasterxml.jackson.annotation.JsonAlias({"OptionIDs", "OptionIds"})
    public java.util.List<String> optionIds = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("text")
    @com.fasterxml.jackson.annotation.JsonAlias({"Text", "Text"})
    public String text = "";
}
