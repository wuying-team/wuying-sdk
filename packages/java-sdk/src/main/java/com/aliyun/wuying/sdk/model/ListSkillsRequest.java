package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go manager/types.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class ListSkillsRequest {
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("skill_ids")
    @com.fasterxml.jackson.annotation.JsonAlias({"SkillIDs", "Skill_ids", "skillIds", "skillIDs"})
    public java.util.List<String> skillIds = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("supplier_type")
    @com.fasterxml.jackson.annotation.JsonAlias({"SupplierType", "Supplier_type", "supplierType"})
    public String supplierType = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("skill_channel")
    @com.fasterxml.jackson.annotation.JsonAlias({"SkillChannel", "Skill_channel", "skillChannel"})
    public String skillChannel = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("category_id")
    @com.fasterxml.jackson.annotation.JsonAlias({"CategoryId", "Category_id", "categoryId", "categoryID"})
    public String categoryId = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("filter")
    @com.fasterxml.jackson.annotation.JsonAlias({"Filter"})
    public String filter = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_DEFAULT)
    @com.fasterxml.jackson.annotation.JsonProperty("page_size")
    @com.fasterxml.jackson.annotation.JsonAlias({"PageSize", "Page_size", "pageSize"})
    public int pageSize = 0;
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_DEFAULT)
    @com.fasterxml.jackson.annotation.JsonProperty("page_number")
    @com.fasterxml.jackson.annotation.JsonAlias({"PageNumber", "Page_number", "pageNumber"})
    public int pageNumber = 0;
}
