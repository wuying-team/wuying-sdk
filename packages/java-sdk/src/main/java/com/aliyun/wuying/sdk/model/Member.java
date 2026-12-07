package com.aliyun.wuying.sdk.model;

// DTO fields from frozen Go model/business.go at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
// Regenerate using scripts/generate-models.go; business behavior lives in managers.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class Member {
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("configuration")
    @com.fasterxml.jackson.annotation.JsonAlias({"Configuration"})
    public MemberConfiguration configuration;
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonProperty("capabilities")
    @com.fasterxml.jackson.annotation.JsonAlias({"Capabilities"})
    public MemberCapabilities capabilities;
    @com.fasterxml.jackson.annotation.JsonProperty("memberId")
    @com.fasterxml.jackson.annotation.JsonAlias({"MemberID", "MemberId", "memberID"})
    public String memberId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("actor")
    @com.fasterxml.jackson.annotation.JsonAlias({"Actor"})
    public Actor actor;
    @com.fasterxml.jackson.annotation.JsonProperty("displayName")
    @com.fasterxml.jackson.annotation.JsonAlias({"DisplayName"})
    public String displayName = "";
    @com.fasterxml.jackson.annotation.JsonProperty("role")
    @com.fasterxml.jackson.annotation.JsonAlias({"Role"})
    public String role = "";
    @com.fasterxml.jackson.annotation.JsonProperty("status")
    @com.fasterxml.jackson.annotation.JsonAlias({"Status"})
    public String status = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("modelId")
    @com.fasterxml.jackson.annotation.JsonAlias({"ModelID", "ModelId", "modelID"})
    public String modelId = "";
    @com.fasterxml.jackson.annotation.JsonProperty("revision")
    @com.fasterxml.jackson.annotation.JsonAlias({"Revision"})
    public String revision = "";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_EMPTY)
    @com.fasterxml.jackson.annotation.JsonProperty("writeVersion")
    @com.fasterxml.jackson.annotation.JsonAlias({"WriteVersion"})
    public String writeVersion = "";
}
