package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/skill.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class SkillTag {
    @com.fasterxml.jackson.annotation.JsonProperty("tag_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"TagId", "Tag_id", "tagId", "tagID"})
    public String tagId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("tag_value")
    @com.fasterxml.jackson.annotation.JsonAlias({"TagValue", "Tag_value", "tagValue"})
    public String tagValue = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("tag_type")
    @com.fasterxml.jackson.annotation.JsonAlias({"TagType", "Tag_type", "tagType"})
    public String tagType = "";
}
