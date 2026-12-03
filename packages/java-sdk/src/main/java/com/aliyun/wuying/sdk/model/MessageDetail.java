package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class MessageDetail {
    @com.fasterxml.jackson.annotation.JsonProperty("message")
    @com.fasterxml.jackson.annotation.JsonAlias({"Message"})
    public Message message;
    @com.fasterxml.jackson.annotation.JsonProperty("items")
    @com.fasterxml.jackson.annotation.JsonAlias({"Items"})
    public java.util.List<Item> items = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("complete")
    @com.fasterxml.jackson.annotation.JsonAlias({"Complete"})
    public boolean complete = false;
    @com.fasterxml.jackson.annotation.JsonProperty("nextItemCursor")
    @com.fasterxml.jackson.annotation.JsonAlias({"NextItemCursor"})
    public String nextItemCursor;
}
