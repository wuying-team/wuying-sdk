package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/skill.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class SkillItem {
    @com.fasterxml.jackson.annotation.JsonProperty("skill_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"SkillId", "Skill_id", "skillId", "skillID"})
    public String skillId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("skill_name")
    @com.fasterxml.jackson.annotation.JsonAlias({"SkillName", "Skill_name", "skillName"})
    public String skillName = "";
    @com.fasterxml.jackson.annotation.JsonProperty("slug")
    @com.fasterxml.jackson.annotation.JsonAlias({"Slug"})
    public String slug = "";
    @com.fasterxml.jackson.annotation.JsonProperty("skill_icon_url")
    @com.fasterxml.jackson.annotation.JsonAlias({"SkillIconUrl", "Skill_icon_url", "skillIconUrl"})
    public String skillIconUrl = "";
    @com.fasterxml.jackson.annotation.JsonProperty("display_name")
    @com.fasterxml.jackson.annotation.JsonAlias({"DisplayName", "Display_name", "displayName"})
    public String displayName = "";
    @com.fasterxml.jackson.annotation.JsonProperty("category_name")
    @com.fasterxml.jackson.annotation.JsonAlias({"CategoryName", "Category_name", "categoryName"})
    public String categoryName = "";
    @com.fasterxml.jackson.annotation.JsonProperty("tags")
    @com.fasterxml.jackson.annotation.JsonAlias({"Tags"})
    public java.util.List<SkillTag> tags = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("support_os_list")
    @com.fasterxml.jackson.annotation.JsonAlias({"SupportOSList", "Support_os_list", "supportOsList", "supportOSList"})
    public java.util.List<SkillTag> supportOsList = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("default_version")
    @com.fasterxml.jackson.annotation.JsonAlias({"DefaultVersion", "Default_version", "defaultVersion"})
    public String defaultVersion = "";
    @com.fasterxml.jackson.annotation.JsonProperty("description")
    @com.fasterxml.jackson.annotation.JsonAlias({"Description"})
    public String description = "";
    @com.fasterxml.jackson.annotation.JsonProperty("supplier_type")
    @com.fasterxml.jackson.annotation.JsonAlias({"SupplierType", "Supplier_type", "supplierType"})
    public String supplierType = "";
    @com.fasterxml.jackson.annotation.JsonProperty("source_market")
    @com.fasterxml.jackson.annotation.JsonAlias({"SourceMarket", "Source_market", "sourceMarket"})
    public String sourceMarket = "";
    @com.fasterxml.jackson.annotation.JsonProperty("enable")
    @com.fasterxml.jackson.annotation.JsonAlias({"Enable"})
    public String enable = "";
}
