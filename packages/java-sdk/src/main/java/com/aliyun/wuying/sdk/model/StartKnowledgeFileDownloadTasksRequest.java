package com.aliyun.wuying.sdk.model;
// Public Node DTO binding from wuying-sdk-nodejs/src/model/knowledge.ts at 4d52a1af8010507a829f3817c0b43c37fdd97a6e.
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public class StartKnowledgeFileDownloadTasksRequest {
    @com.fasterxml.jackson.annotation.JsonProperty("knowledgeSpaceId")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonAlias({"knowledgeSpaceID"})
    public String knowledgeSpaceId;
    @com.fasterxml.jackson.annotation.JsonProperty("taskIds")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    @com.fasterxml.jackson.annotation.JsonAlias({"taskIDs"})
    public java.util.List<String> taskIds;
    @com.fasterxml.jackson.annotation.JsonProperty("uuid")
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public String uuid;
}
