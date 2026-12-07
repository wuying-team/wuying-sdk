package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class Page<T> {
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public Projection projection;
    @com.fasterxml.jackson.annotation.JsonProperty("items")
    @com.fasterxml.jackson.annotation.JsonAlias({"Items", "Items"})
    public java.util.List<T> items = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("nextCursor")
    @com.fasterxml.jackson.annotation.JsonAlias({"NextCursor", "NextCursor"})
    public String nextCursor;
}
