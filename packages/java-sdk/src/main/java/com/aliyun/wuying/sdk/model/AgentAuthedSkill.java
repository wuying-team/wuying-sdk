package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/skill.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class AgentAuthedSkill {
    @com.fasterxml.jackson.annotation.JsonProperty("skill_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"SkillId", "Skill_id", "skillId", "skillID"})
    public String skillId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("auto_install")
    @com.fasterxml.jackson.annotation.JsonAlias({"AutoInstall", "Auto_install", "autoInstall"})
    public boolean autoInstall = false;
    @com.fasterxml.jackson.annotation.JsonProperty("channel")
    @com.fasterxml.jackson.annotation.JsonAlias({"Channel"})
    public String channel = "";
    @com.fasterxml.jackson.annotation.JsonProperty("skill_name")
    @com.fasterxml.jackson.annotation.JsonAlias({"SkillName", "Skill_name", "skillName"})
    public String skillName = "";
    @com.fasterxml.jackson.annotation.JsonProperty("slug")
    @com.fasterxml.jackson.annotation.JsonAlias({"Slug"})
    public String slug = "";
    @com.fasterxml.jackson.annotation.JsonProperty("display_name")
    @com.fasterxml.jackson.annotation.JsonAlias({"DisplayName", "Display_name", "displayName"})
    public String displayName = "";
    @com.fasterxml.jackson.annotation.JsonProperty("description")
    @com.fasterxml.jackson.annotation.JsonAlias({"Description"})
    public String description = "";
    @com.fasterxml.jackson.annotation.JsonProperty("skill_icon")
    @com.fasterxml.jackson.annotation.JsonAlias({"SkillIcon", "Skill_icon", "skillIcon"})
    public String skillIcon = "";
    @com.fasterxml.jackson.annotation.JsonProperty("skill_icon_url")
    @com.fasterxml.jackson.annotation.JsonAlias({"SkillIconUrl", "Skill_icon_url", "skillIconUrl"})
    public String skillIconUrl = "";
    @com.fasterxml.jackson.annotation.JsonProperty("skill_summary")
    @com.fasterxml.jackson.annotation.JsonAlias({"SkillSummary", "Skill_summary", "skillSummary"})
    public String skillSummary = "";
    @com.fasterxml.jackson.annotation.JsonProperty("category_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"CategoryId", "Category_id", "categoryId", "categoryID"})
    public String categoryId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("category_name")
    @com.fasterxml.jackson.annotation.JsonAlias({"CategoryName", "Category_name", "categoryName"})
    public String categoryName = "";
    @com.fasterxml.jackson.annotation.JsonProperty("category_icon")
    @com.fasterxml.jackson.annotation.JsonAlias({"CategoryIcon", "Category_icon", "categoryIcon"})
    public String categoryIcon = "";
    @com.fasterxml.jackson.annotation.JsonProperty("supplier_type")
    @com.fasterxml.jackson.annotation.JsonAlias({"SupplierType", "Supplier_type", "supplierType"})
    public String supplierType = "";
    @com.fasterxml.jackson.annotation.JsonProperty("author")
    @com.fasterxml.jackson.annotation.JsonAlias({"Author"})
    public String author = "";
    @com.fasterxml.jackson.annotation.JsonProperty("source_market")
    @com.fasterxml.jackson.annotation.JsonAlias({"SourceMarket", "Source_market", "sourceMarket"})
    public String sourceMarket = "";
    @com.fasterxml.jackson.annotation.JsonProperty("source_link")
    @com.fasterxml.jackson.annotation.JsonAlias({"SourceLink", "Source_link", "sourceLink"})
    public String sourceLink = "";
    @com.fasterxml.jackson.annotation.JsonProperty("gmt_created")
    @com.fasterxml.jackson.annotation.JsonAlias({"GmtCreated", "Gmt_created", "gmtCreated"})
    public String gmtCreated = "";
    @com.fasterxml.jackson.annotation.JsonProperty("version")
    @com.fasterxml.jackson.annotation.JsonAlias({"Version"})
    public String version = "";
    @com.fasterxml.jackson.annotation.JsonProperty("admin_enabled")
    @com.fasterxml.jackson.annotation.JsonAlias({"AdminEnabled", "Admin_enabled", "adminEnabled"})
    public boolean adminEnabled = false;
    @com.fasterxml.jackson.annotation.JsonProperty("support_os_list")
    @com.fasterxml.jackson.annotation.JsonAlias({"SupportOSList", "Support_os_list", "supportOsList", "supportOSList"})
    public java.util.List<String> supportOsList = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("identity_resource_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"IdentityResourceId", "Identity_resource_id", "identityResourceId", "identityResourceID"})
    public String identityResourceId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("installed")
    @com.fasterxml.jackson.annotation.JsonAlias({"Installed"})
    public boolean installed = false;
    @com.fasterxml.jackson.annotation.JsonProperty("user_enabled")
    @com.fasterxml.jackson.annotation.JsonAlias({"UserEnabled", "User_enabled", "userEnabled"})
    public boolean userEnabled = false;
    @com.fasterxml.jackson.annotation.JsonProperty("gmt_installed")
    @com.fasterxml.jackson.annotation.JsonAlias({"GmtInstalled", "Gmt_installed", "gmtInstalled"})
    public String gmtInstalled = "";
    @com.fasterxml.jackson.annotation.JsonProperty("task_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"TaskId", "Task_id", "taskId", "taskID"})
    public String taskId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("operation_status")
    @com.fasterxml.jackson.annotation.JsonAlias({"OperationStatus", "Operation_status", "operationStatus"})
    public String operationStatus = "";
    @com.fasterxml.jackson.annotation.JsonProperty("operation_type")
    @com.fasterxml.jackson.annotation.JsonAlias({"OperationType", "Operation_type", "operationType"})
    public String operationType = "";
    @com.fasterxml.jackson.annotation.JsonProperty("trigger_words")
    @com.fasterxml.jackson.annotation.JsonAlias({"TriggerWords", "Trigger_words", "triggerWords"})
    public java.util.List<String> triggerWords = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("tags")
    @com.fasterxml.jackson.annotation.JsonAlias({"Tags"})
    public java.util.List<SkillTag> tags = new java.util.ArrayList<>();
}
