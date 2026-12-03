package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class MessagePresentation {
    @com.fasterxml.jackson.annotation.JsonProperty("schemaVersion")
    @com.fasterxml.jackson.annotation.JsonAlias({"SchemaVersion"})
    public String schemaVersion = "";
    @com.fasterxml.jackson.annotation.JsonProperty("message")
    @com.fasterxml.jackson.annotation.JsonAlias({"Message"})
    public Message message;
    @com.fasterxml.jackson.annotation.JsonProperty("snapshotRevision")
    @com.fasterxml.jackson.annotation.JsonAlias({"SnapshotRevision"})
    public String snapshotRevision = "";
    @com.fasterxml.jackson.annotation.JsonProperty("answer")
    @com.fasterxml.jackson.annotation.JsonAlias({"Answer"})
    public PresentationAnswer answer;
    @com.fasterxml.jackson.annotation.JsonProperty("process")
    @com.fasterxml.jackson.annotation.JsonAlias({"Process"})
    public PresentationProcess process;
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("timing")
    @com.fasterxml.jackson.annotation.JsonAlias({"Timing"})
    public ExecutionTiming timing;
}
