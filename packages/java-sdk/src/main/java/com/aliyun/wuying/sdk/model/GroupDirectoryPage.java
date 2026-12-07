package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/group_sync.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class GroupDirectoryPage {
    @com.fasterxml.jackson.annotation.JsonProperty("groups")
    @com.fasterxml.jackson.annotation.JsonAlias({"Groups"})
    public java.util.List<Group> groups = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("nextCursor")
    @com.fasterxml.jackson.annotation.JsonAlias({"NextCursor"})
    public String nextCursor = "";
    @com.fasterxml.jackson.annotation.JsonProperty("hasMore")
    @com.fasterxml.jackson.annotation.JsonAlias({"HasMore"})
    public boolean hasMore = false;
}
