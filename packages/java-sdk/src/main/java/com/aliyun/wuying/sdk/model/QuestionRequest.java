package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class QuestionRequest extends ConversationRef {
    @com.fasterxml.jackson.annotation.JsonProperty("interactionId")
    @com.fasterxml.jackson.annotation.JsonAlias({"InteractionID", "InteractionId"})
    public String interactionId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("expectedVersion")
    @com.fasterxml.jackson.annotation.JsonAlias({"ExpectedVersion", "ExpectedVersion"})
    public String expectedVersion = "";
    @com.fasterxml.jackson.annotation.JsonProperty("answer")
    @com.fasterxml.jackson.annotation.JsonAlias({"Answer", "Answer"})
    public AnswerValue answer;
    @com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
    public static class AnswerValue {
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("answers")
    @com.fasterxml.jackson.annotation.JsonAlias({"Answers", "Answers"})
    public java.util.List<QuestionAnswer> answers = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_DEFAULT)
    @com.fasterxml.jackson.annotation.JsonProperty("skip")
    @com.fasterxml.jackson.annotation.JsonAlias({"Skip", "Skip"})
    public boolean skip = false;
    }
}
