package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class ConversationGroupQuery extends SidebarFilter {
    @com.fasterxml.jackson.annotation.JsonProperty("dimension")
    @com.fasterxml.jackson.annotation.JsonAlias({"Dimension"})
    public String dimension = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("groupSearch")
    @com.fasterxml.jackson.annotation.JsonAlias({"GroupSearch"})
    public String groupSearch = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("specialLabelMatches")
    @com.fasterxml.jackson.annotation.JsonAlias({"SpecialLabelMatches"})
    public java.util.List<String> specialLabelMatches = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_DEFAULT)
    @com.fasterxml.jackson.annotation.JsonProperty("limit")
    @com.fasterxml.jackson.annotation.JsonAlias({"Limit"})
    public int limit = 0;
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("cursor")
    @com.fasterxml.jackson.annotation.JsonAlias({"Cursor"})
    public String cursor = "";
}
