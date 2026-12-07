package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class SteerRequest extends TurnRef {
    @com.fasterxml.jackson.annotation.JsonProperty("text")
    @com.fasterxml.jackson.annotation.JsonAlias({"Text", "Text"})
    public String text = "";
    @com.fasterxml.jackson.annotation.JsonProperty("clientCommandId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ClientCommandID", "ClientCommandId"})
    public String clientCommandId = "";
}
