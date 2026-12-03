package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/group_sync.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class GroupRef {
    @com.fasterxml.jackson.annotation.JsonProperty("runtimeId")
    @com.fasterxml.jackson.annotation.JsonAlias({"RuntimeID", "RuntimeId", "runtimeID"})
    public String runtimeId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("groupId")
    @com.fasterxml.jackson.annotation.JsonAlias({"GroupID", "GroupId", "groupID"})
    public String groupId = "";
}
