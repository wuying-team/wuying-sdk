package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class PresentationAnswer {
    @com.fasterxml.jackson.annotation.JsonProperty("state")
    @com.fasterxml.jackson.annotation.JsonAlias({"State", "State"})
    public String state = "";
    @com.fasterxml.jackson.annotation.JsonProperty("itemIds")
    @com.fasterxml.jackson.annotation.JsonAlias({"ItemIDs", "ItemIds"})
    public java.util.List<String> itemIds = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("blocks")
    @com.fasterxml.jackson.annotation.JsonAlias({"Blocks", "Blocks"})
    public java.util.List<Block> blocks = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("coverage")
    @com.fasterxml.jackson.annotation.JsonAlias({"Coverage", "Coverage"})
    public Coverage coverage;
}
