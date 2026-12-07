package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/skill.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class SkillCategory {
    @com.fasterxml.jackson.annotation.JsonProperty("category_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"CategoryId", "Category_id", "categoryId", "categoryID"})
    public String categoryId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("category_name")
    @com.fasterxml.jackson.annotation.JsonAlias({"CategoryName", "Category_name", "categoryName"})
    public String categoryName = "";
}
