package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class Question {
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("maxSelections")
    @com.fasterxml.jackson.annotation.JsonAlias({"MaxSelections"})
    public Integer maxSelections;
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("allowTextWithSelection")
    @com.fasterxml.jackson.annotation.JsonAlias({"AllowTextWithSelection"})
    public Boolean allowTextWithSelection;
    @com.fasterxml.jackson.annotation.JsonProperty("questionId")
    @com.fasterxml.jackson.annotation.JsonAlias({"QuestionID", "QuestionId", "questionID"})
    public String questionId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("title")
    @com.fasterxml.jackson.annotation.JsonAlias({"Title"})
    public String title = "";
    @com.fasterxml.jackson.annotation.JsonProperty("options")
    @com.fasterxml.jackson.annotation.JsonAlias({"Options"})
    public java.util.List<InteractionOption> options = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("allowText")
    @com.fasterxml.jackson.annotation.JsonAlias({"AllowText"})
    public boolean allowText = false;
    @com.fasterxml.jackson.annotation.JsonProperty("allowMultiple")
    @com.fasterxml.jackson.annotation.JsonAlias({"AllowMultiple"})
    public boolean allowMultiple = false;
    @com.fasterxml.jackson.annotation.JsonProperty("required")
    @com.fasterxml.jackson.annotation.JsonAlias({"Required"})
    public boolean required = false;
    @com.fasterxml.jackson.annotation.JsonProperty("isSecret")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public Boolean isSecret;
    @com.fasterxml.jackson.annotation.JsonProperty("placeholder")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String placeholder;
}
