package com.aliyun.wuying.sdk;

import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.*;
import com.aliyun.wuying.sdk.internal.http.*;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import mockwebserver3.*;
import okhttp3.Protocol;
import okhttp3.tls.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import java.net.URLDecoder;
import java.nio.file.Path;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.stream.Stream;
import static org.junit.jupiter.api.Assertions.*;

/** Actual public skill mutations through normal localhost TLS with synthetic credentials. */
class SkillTaskGroupIntegrityFakeIT {
 @TempDir Path temp;
 final ObjectMapper json=new ObjectMapper();
 @TestFactory Stream<DynamicTest> malformedNonemptyGroupsCannotBecomePartialReceipts(){
  List<DynamicTest> tests=new ArrayList<>();
  for(String action:Arrays.asList("EntInstallSkills","EntUninstallSkills","SetSkillEnabled")){
   for(String bad:Arrays.asList("missing","null","number","boolean","object","array","empty","whitespace","null-row"))
    tests.add(DynamicTest.dynamicTest(action+" mixed "+bad,()->exercise(action,bad,false,false)));
   tests.add(DynamicTest.dynamicTest(action+" invalid first",()->exercise(action,"empty",true,false)));
  }
  return tests.stream();
 }
 @TestFactory Stream<DynamicTest> malformedContainersAfterWriteAreUnknown(){
  List<DynamicTest> tests=new ArrayList<>();
  for(String action:Arrays.asList("EntInstallSkills","EntUninstallSkills","SetSkillEnabled"))
   for(String shape:Arrays.asList("object","string","number","boolean"))
    tests.add(DynamicTest.dynamicTest(action+" container "+shape,()->exercise(action,"container-"+shape,false,false)));
  return tests.stream();
 }
 @TestFactory Stream<DynamicTest> missingAndNullTaskContainersKeepExistingNoop(){
  List<DynamicTest> tests=new ArrayList<>();
  for(String action:Arrays.asList("EntInstallSkills","EntUninstallSkills","SetSkillEnabled"))
   for(String shape:Arrays.asList("missing","null"))
    tests.add(DynamicTest.dynamicTest(action+" container "+shape,()->exercise(action,"container-"+shape,false,true)));
  return tests.stream();
 }
 @TestFactory Stream<DynamicTest> emptyGroupsWithIndependentSkippedFieldsRemainNoops(){
  List<DynamicTest> tests=new ArrayList<>();
  for(String action:Arrays.asList("EntInstallSkills","EntUninstallSkills","SetSkillEnabled"))
   for(boolean skipped:Arrays.asList(false,true))
    tests.add(DynamicTest.dynamicTest(action+" empty skipped="+skipped,()->exercise(action,skipped?"skipped":"empty",false,true)));
  return tests.stream();
 }
 Object invalid(String shape){
  if("string".equals(shape))return "not-a-task-group";
  if("number".equals(shape))return 7;
  if("boolean".equals(shape))return true;
  if("object".equals(shape))return Collections.singletonMap("opaque","value");
  if("array".equals(shape))return Collections.singletonList("value");
  if("whitespace".equals(shape))return " \t ";
  if("empty".equals(shape))return "";
  return null;
 }
 void exercise(String action,String shape,boolean badFirst,boolean noop)throws Exception{
  List<String> calls=new CopyOnWriteArrayList<>();
  HeldCertificate certificate=new HeldCertificate.Builder().addSubjectAlternativeName("localhost").build();
  HandshakeCertificates trust=new HandshakeCertificates.Builder().addTrustedCertificate(certificate.certificate()).build();
  MockWebServer server=new MockWebServer();server.setProtocols(Collections.singletonList(Protocol.HTTP_1_1));
  server.useHttps(new HandshakeCertificates.Builder().heldCertificate(certificate).build().sslSocketFactory());
  server.setDispatcher(new Dispatcher(){@Override public MockResponse dispatch(RecordedRequest request){try{
   Map<String,String> form=new HashMap<>();for(String part:request.getBody().utf8().split("&")){String[] pair=part.split("=",2);form.put(URLDecoder.decode(pair[0],"UTF-8"),URLDecoder.decode(pair[1],"UTF-8"));}
   String actual=form.get("Action");calls.add(actual);Map<String,Object> body=new LinkedHashMap<>();
   if(action.equals(actual)){
    List<Object> group=new ArrayList<>();
    if(!noop){
     Object known=action.equals("SetSkillEnabled")?"known-original-task":Collections.singletonMap("TaskId","known-original-task");
     Object bad;
     if(action.equals("SetSkillEnabled"))bad=invalid(shape);
     else if("missing".equals(shape))bad=Collections.emptyMap();
     else if("null-row".equals(shape))bad=null;
     else bad=Collections.singletonMap("TaskId",invalid(shape));
     group.add(badFirst?bad:known);group.add(badFirst?known:bad);
    }
    String key=action.equals("SetSkillEnabled")?"TaskIds":"OperationTasks";
    if(shape.startsWith("container-")){
     String container=shape.substring("container-".length());
     if(!container.equals("missing"))body.put(key,invalid(container));
    }else body.put(key,group);
    if("skipped".equals(shape))body.put("SkippedSkillIds",Collections.singletonList("already-installed-skill"));
   }else{
    // Baseline wrongly filters/coerces a malformed row then reads this valid subset.
    body.put("OperationTasks",Collections.singletonList(new LinkedHashMap<String,Object>(){{put("TaskId","known-original-task");put("OperationStatus","SUCCESS");}}));
   }
   return new MockResponse.Builder().body(json.writeValueAsString(body)).build();
  }catch(Exception ignored){return new MockResponse.Builder().code(500).body("{}").build();}}});
  server.start();String endpoint=server.url("/").toString();
  SdkConfig config=SdkConfig.builder().dataPath(temp.resolve(UUID.randomUUID()+".db")).appStreamEndpoint(endpoint).salesEndpoint(endpoint).skillEndpoint(endpoint).maxRetries(1).logger(Logger.quiet()).build();
  try(WuyingClient client=new WuyingClient(ClientOptions.builder().loginToken("SYNTHETIC_LOCAL_TOKEN").sessionId("SYNTHETIC_LOCAL_SESSION").endUserId("synthetic-user").loginRegionId("cn-hangzhou").build(),config,new ClientEnvironment(){@Override public HttpRpc http(SdkConfig c,Lifetime life){return HttpTestFactory.trusted(trust,life);}});
      CallContext ctx=CallContext.withTimeout(Duration.ofSeconds(3))){
   CompletionStage<List<OperationTask>> operation;
   if(action.equals("EntInstallSkills")){EntInstallSkillsRequest r=new EntInstallSkillsRequest();r.runtimeId="owned-runtime";r.skillIds.add("owned-skill");operation=client.buildSkillManager(ctx).entInstallSkills(r,ctx);}
   else if(action.equals("EntUninstallSkills")){EntUninstallSkillsRequest r=new EntUninstallSkillsRequest();r.runtimeId="owned-runtime";UninstallSkillInfo info=new UninstallSkillInfo();info.skillId="owned-skill";info.skillName="owned-name";r.skillInfos.add(info);operation=client.buildSkillManager(ctx).entUninstallSkills(r,ctx);}
   else {SetSkillEnabledRequest r=new SetSkillEnabledRequest();r.runtimeId="owned-runtime";r.skillNames.add("owned-name");r.enabled=true;operation=client.buildSkillManager(ctx).setSkillEnabled(r,ctx);}
   if(noop)assertTrue(operation.toCompletableFuture().get(5,TimeUnit.SECONDS).isEmpty());
   else {
    ExecutionException failure=assertThrows(ExecutionException.class,()->operation.toCompletableFuture().get(5,TimeUnit.SECONDS));
    assertTrue(failure.getCause() instanceof BusinessException);BusinessException error=(BusinessException)failure.getCause();
    assertEquals("PROTOCOL_ERROR",error.getCode());assertEquals("unknown",error.getOutcome());
    assertTrue(error.getTaskIds().isEmpty(),"no valid subset can represent the malformed complete group");
   }
   assertEquals(Collections.singletonList(action),calls,"one original mutation and no task read or replay");
  }finally{server.close();}
 }
}
