package com.aliyun.wuying.sdk.internal.business;
import static com.aliyun.wuying.sdk.internal.business.Values.*;
import static org.junit.jupiter.api.Assertions.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.ExecutionActivity;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.*;
import java.util.stream.Stream;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.TestFactory;
class ExecutionActivityToolSnapshotTest {
 @TestFactory Stream<DynamicTest> generatedSharedSnapshots() throws Exception {
  JsonNode fixture=ToolActivityFixtures.read("execution-activity-tool-snapshots.json");
  List<DynamicTest> tests=new ArrayList<>();
  for(JsonNode test:fixture.path("cases"))tests.add(DynamicTest.dynamicTest(text(test,"name"),()->{
   String before=test.path("frames").toString();List<JsonNode> rows=new ArrayList<>();
   for(JsonNode frame:test.path("frames")){ObjectNode row=(ObjectNode)NodeParityTest.row("hub","hub_frame",text(frame,"sequence"),frame);row.put("TurnID","run");rows.add(row);}
   List<ExecutionActivity> tools=new ArrayList<>();for(ExecutionActivity a:Projector.project("runtime",rows).activities)if(a.kind.equals("tool"))tools.add(a);
   JsonNode e=test.path("expected");assertEquals(e.path("toolCount").asInt(),tools.size());
   if(!tools.isEmpty()){ExecutionActivity a=tools.get(0);assertEquals("root",a.conversationId);assertEquals("run",a.turnId);assertEquals("functions.exec_command:0",a.toolCallId);assertEquals(e.has("expectedName")?text(e,"expectedName"):"exec_command",a.name);assertEquals(text(e,"state"),a.state);assertEquals(e.path("textPresent").asBoolean(),a.text!=null&&!a.text.trim().isEmpty());assertEquals(e.path("resultPresent").asBoolean(),a.result!=null&&!a.result.trim().isEmpty());if(e.has("frameCount"))assertEquals(e.path("frameCount").asInt(),a.frameCount);if(e.has("textJSON"))assertEquals(e.get("textJSON"),Json.parse(a.text.getBytes(java.nio.charset.StandardCharsets.UTF_8)));}
   assertEquals(before,test.path("frames").toString());
  }));return tests.stream();
 }
}
