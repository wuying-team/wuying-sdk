package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/desktop.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class DesktopList {
    @com.fasterxml.jackson.annotation.JsonProperty("desktops")
    @com.fasterxml.jackson.annotation.JsonAlias({"Desktops"})
    public java.util.List<Desktop> desktops = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("next_token")
    @com.fasterxml.jackson.annotation.JsonAlias({"NextToken", "Next_token", "nextToken"})
    public String nextToken = "";
}
