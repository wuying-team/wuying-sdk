package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/web_workspace.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class MemberSnapshot {
    @com.fasterxml.jackson.annotation.JsonProperty("members")
    @com.fasterxml.jackson.annotation.JsonAlias({"Members"})
    public java.util.List<Member> members = new java.util.ArrayList<>();
    @com.fasterxml.jackson.annotation.JsonProperty("complete")
    @com.fasterxml.jackson.annotation.JsonAlias({"Complete"})
    public boolean complete = false;
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("knownTotal")
    @com.fasterxml.jackson.annotation.JsonAlias({"KnownTotal"})
    public Integer knownTotal;
}
