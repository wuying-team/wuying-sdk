package com.aliyun.wuying.sdk.manager;

import static org.junit.jupiter.api.Assertions.*;
import static com.aliyun.wuying.sdk.internal.business.Values.object;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.math.BigInteger;
import java.util.*;
import org.junit.jupiter.api.Test;

class CloudFileAttachmentTest {
 @Test void rejectsMalformedAuthoritativeRepliesWithoutNumericCoercion() {
  AttachCloudFileRequest request=new AttachCloudFileRequest();
  request.conversationId="conversation";
  request.clientCommandId="55b829f2-6eb8-4c6f-a137-c149de99434d";
  ObjectNode valid=object("schemaVersion",1,"conversationId",request.conversationId,"operationId",request.clientCommandId,
    "state","ready","attachmentId","formal","fileName","a.txt","mimeType","text/plain","sizeBytes",10);
  assertEquals("10",AttachmentManager.decodeCloudFileAttachment(valid,request).size);
  List<JsonNode> malformed=Arrays.asList(
    valid.deepCopy().put("schemaVersion","1"),valid.deepCopy().put("schemaVersion",1.5),
    valid.deepCopy().put("schemaVersion",new BigInteger("4294967297")),
    valid.deepCopy().put("conversationId",123),valid.deepCopy().put("operationId",123),
    valid.deepCopy().put("attachmentId",123),valid.deepCopy().put("fileName",123),valid.deepCopy().put("mimeType",123),
    valid.deepCopy().put("state","not_found"),valid.deepCopy().put("sizeBytes",new BigInteger("18446744073709551617")),
    valid.deepCopy().put("sizeBytes","10"),valid.deepCopy().put("sizeBytes",1.5),valid.deepCopy().putNull("kind"));
  for(JsonNode reply:malformed) {
    BusinessException failure=assertThrows(BusinessException.class,()->AttachmentManager.decodeCloudFileAttachment(reply,request),reply.toString());
    assertEquals("PROTOCOL_ERROR",failure.getCode());assertEquals("unknown",failure.getOutcome());
  }
 }
}
