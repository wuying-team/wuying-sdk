package com.aliyun.wuying.sdk;

import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.*;
import com.aliyun.wuying.sdk.internal.http.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.manager.SkillManager;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.node.ObjectNode;
import mockwebserver3.*;
import okhttp3.Protocol;
import okhttp3.tls.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import static org.junit.jupiter.api.Assertions.*;
import static com.aliyun.wuying.sdk.internal.business.Values.*;

/** Real public client and normal localhost TLS; synthetic tuples, never live service evidence. */
class SkillTaskReadCompatibilityFakeIT {
 @TempDir Path temp;
 MockWebServer server;WuyingClient client;HandshakeCertificates trust;
 List<Map<String,String>> received=new CopyOnWriteArrayList<>();List<Map<String,String>> headers=new CopyOnWriteArrayList<>();
 String mutationCode,readCode="Missing.TaskIds",singleShape="normal",terminal="SUCCESS";int readStatus=400;
 List<String> accepted=Arrays.asList("original-task-b","original-task-a");BusinessException observed;boolean serverAccepted;boolean holdBatch;String batchShape;final CountDownLatch batchSeen=new CountDownLatch(1),releaseBatch=new CountDownLatch(1);
 @BeforeEach void before()throws Exception{
  HeldCertificate cert=new HeldCertificate.Builder().addSubjectAlternativeName("localhost").build();trust=new HandshakeCertificates.Builder().addTrustedCertificate(cert.certificate()).build();server=new MockWebServer();server.setProtocols(Collections.singletonList(Protocol.HTTP_1_1));server.useHttps(new HandshakeCertificates.Builder().heldCertificate(cert).build().sslSocketFactory());
  server.setDispatcher(new Dispatcher(){@Override public MockResponse dispatch(RecordedRequest request){try{
   Map<String,String> p=new LinkedHashMap<>();for(String part:request.getBody().utf8().split("&")){String[] pair=part.split("=",2);p.put(URLDecoder.decode(pair[0],"UTF-8"),URLDecoder.decode(pair[1],"UTF-8"));}received.add(p);
   Map<String,String> h=new LinkedHashMap<>();for(String key:Arrays.asList("Accept","Content-Type","User-Agent","X-Trace-Id"))h.put(key,request.getHeaders().get(key));headers.add(h);
   String action=p.get("Action");Object result;
   if("EntInstallSkills".equals(action)){
    if(mutationCode!=null)return rejected(400,mutationCode,"original-write-rejected");
    serverAccepted=true;List<Object> tasks=new ArrayList<>();for(String id:accepted)tasks.add(object("TaskId",id,"SkillId","skill-owned"));result=object("RequestId","original-accepted-write","OperationTasks",tasks);
   }else if("BatchGetOperationTask".equals(action)){
    batchSeen.countDown();if(holdBatch)releaseBatch.await(10,TimeUnit.SECONDS);
    if("null-task".equals(batchShape))return new MockResponse.Builder().body("{\"OperationTasks\":[null]}").build();
    if("null-status".equals(batchShape))return new MockResponse.Builder().body(new String(Json.bytes(object("OperationTasks",Collections.singletonList(object("TaskId",accepted.get(0),"OperationStatus",null)))),StandardCharsets.UTF_8)).build();
    return rejected(readStatus,readCode,"original-read-rejected");
   }
   else if("GetOperationTask".equals(action)){
    if("missing".equals(singleShape))result=object("RequestId","single-read-empty");
    else result=object("RequestId","single-read-original","OperationTask",object("TaskId","foreign".equals(singleShape)?"foreign-task":p.get("TaskId"),"SkillId","skill-owned","OperationType","INSTALL","OperationStatus",terminal,"SkillName","owned-skill","ErrorMsg","FAILED".equals(terminal)?"synthetic native failure":""));
   }else return rejected(400,"UnexpectedAction","unexpected");
   return new MockResponse.Builder().body(new String(Json.bytes(result),StandardCharsets.UTF_8)).build();
  }catch(Exception e){return rejected(500,"FixtureFailure","fixture");}}});server.start();
  String endpoint=server.url("/").toString();SdkConfig config=SdkConfig.builder().dataPath(temp.resolve("owner.db")).appStreamEndpoint(endpoint).salesEndpoint(endpoint).skillEndpoint(endpoint).maxRetries(1).logger(Logger.quiet()).build();
  client=new WuyingClient(ClientOptions.builder().loginToken("SYNTHETIC_PRIVATE_TOKEN").sessionId("SYNTHETIC_PRIVATE_SESSION").endUserId("synthetic-user").loginRegionId("cn-hangzhou").build(),config,new ClientEnvironment(){@Override public HttpRpc http(SdkConfig c,Lifetime life){return HttpTestFactory.trusted(trust,life);}});
 }
 static MockResponse rejected(int status,String code,String request){return new MockResponse.Builder().code(status).body(new String(Json.bytes(object("Code",code,"RequestId",request,"Message","Synthetic upstream body deliberately not preserved")),StandardCharsets.UTF_8)).build();}
 @AfterEach void after(TestInfo info)throws Exception{
  try{
   List<Object> safe=new ArrayList<>();for(int i=0;i<received.size();i++){
    Map<String,String> p=received.get(i);Map<String,Object> form=new LinkedHashMap<>();
    for(Map.Entry<String,String> e:p.entrySet())if(Arrays.asList("LoginToken","SessionId","ClientId","SignatureNonce","Timestamp").contains(e.getKey()))form.put(e.getKey()+"Present",e.getValue()!=null&&!e.getValue().isEmpty());else if(Arrays.asList("Action","Version","Format","SignatureMethod","SignatureVersion","IdentityId","AgentProvider","AgentPlatform","SubAgentProvider","SkillIds.1","TaskIds.1","TaskIds.2","TaskId","LoginRegionId").contains(e.getKey()))form.put(e.getKey(),e.getValue());
    safe.add(object("form",form,"headers",headers.get(i)));
   }
   ObjectNode report=object("syntheticOnly",true,"live",false,"serverMutationAcceptanceObserved",serverAccepted,"serverAcceptedOriginalTaskIds",serverAccepted?accepted:Collections.emptyList(),"wire",safe);
   if(observed!=null){report.put("publicCode",observed.getCode());report.put("publicOutcome",observed.getOutcome());report.put("remoteCode",observed.getRemoteCode());report.put("httpStatus",observed.getHttpStatus());report.put("requestId",observed.getRequestId());try{report.put("taskIdsGetterAvailable",BusinessException.class.getMethod("getTaskIds")!=null);}catch(NoSuchMethodException e){report.put("taskIdsGetterAvailable",false);}}
   Path out=Paths.get(System.getProperty("skill.wire.output","target/skill-wire"));Files.createDirectories(out);Files.write(out.resolve(info.getTestMethod().get().getName()+".json"),Json.bytes(report));
  }finally{releaseBatch.countDown();client.close();server.close();}
 }
 List<OperationTask> install()throws Exception{
  EntInstallSkillsRequest request=new EntInstallSkillsRequest();request.runtimeId="owned-runtime";request.skillIds.add("skill-owned");request.agentProvider="AgenticComputer";request.agentPlatform="ENTERPRISE_AGENTIC_COMPUTER";request.subAgentProvider="MindAgent";
  try(CallContext ctx=CallContext.withTimeout(Duration.ofSeconds(5)).traceId("synthetic-original-skill-request")){
   try{return client.buildSkillManager(ctx).entInstallSkills(request,ctx).toCompletableFuture().get();}catch(ExecutionException e){if(e.getCause() instanceof BusinessException)observed=(BusinessException)e.getCause();throw e;}
  }
 }
 BusinessException fails()throws Exception{ExecutionException e=assertThrows(ExecutionException.class,()->install());assertTrue(e.getCause() instanceof BusinessException);return (BusinessException)e.getCause();}
 @SuppressWarnings("unchecked") static List<String> taskIds(BusinessException e)throws Exception{return (List<String>)BusinessException.class.getMethod("getTaskIds").invoke(e);}
 long calls(String action){return received.stream().filter(p->action.equals(p.get("Action"))).count();}
 void originalWriteOnce(){assertEquals(1,calls("EntInstallSkills"));}
 @Test void deployedMissingTaskIdsReadsOnlyExactOriginalTasks()throws Exception{
  List<OperationTask> tasks=install();assertEquals(accepted,Arrays.asList(tasks.get(0).taskId,tasks.get(1).taskId));assertEquals(1,calls("BatchGetOperationTask"));assertEquals(2,calls("GetOperationTask"));originalWriteOnce();
  for(Map<String,String> p:received){assertTrue("SYNTHETIC_PRIVATE_TOKEN".equals(p.get("LoginToken")),"credential owner preserved");assertTrue("SYNTHETIC_PRIVATE_SESSION".equals(p.get("SessionId")),"credential owner preserved");if("GetOperationTask".equals(p.get("Action")))assertTrue(accepted.contains(p.get("TaskId")));}
 }
 @Test void originalMutationRejectionNeverFallsBackOrClaimsAcceptance()throws Exception{
  mutationCode="InvalidParameter.SkillIds";BusinessException e=fails();assertEquals("confirmed",e.getOutcome());assertEquals(mutationCode,e.getRemoteCode());assertTrue(taskIds(e).isEmpty());assertEquals(0,calls("BatchGetOperationTask"));assertEquals(0,calls("GetOperationTask"));originalWriteOnce();
 }
 @Test void mutationMissingTaskIdsIsNotTheReadCompatibilityTrigger()throws Exception{
  mutationCode="Missing.TaskIds";BusinessException e=fails();assertEquals("confirmed",e.getOutcome());assertTrue(taskIds(e).isEmpty());assertEquals(0,calls("GetOperationTask"));originalWriteOnce();
 }
 @Test void acceptedThenUnrelatedBatchRejectionRetainsOriginalTaskIdsAndUnknownEffect()throws Exception{
  readCode="Forbidden.SkillTask";BusinessException e=fails();originalWriteOnce();assertEquals(1,calls("BatchGetOperationTask"));assertEquals(0,calls("GetOperationTask"));assertEquals("unknown",e.getOutcome());assertEquals(readCode,e.getRemoteCode());assertEquals(Integer.valueOf(400),e.getHttpStatus());assertEquals("original-read-rejected",e.getRequestId());assertEquals(accepted,taskIds(e));
 }
 @Test void missingCodeOnForbiddenStatusCannotTriggerFallback()throws Exception{
  readStatus=403;BusinessException e=fails();assertEquals("unknown",e.getOutcome());assertEquals(accepted,taskIds(e));assertEquals(0,calls("GetOperationTask"));originalWriteOnce();
 }
 @Test void missingCodeOnServerStatusCannotTriggerFallback()throws Exception{
  readStatus=500;BusinessException e=fails();assertEquals("unknown",e.getOutcome());assertEquals(accepted,taskIds(e));assertEquals(0,calls("GetOperationTask"));assertEquals(1,calls("BatchGetOperationTask"));originalWriteOnce();
 }
 @Test void acceptedThenCredentialRejectionStopsWithoutChangingOrLeakingTuple()throws Exception{
  readStatus=401;readCode="Invalid.LoginToken";BusinessException e=fails();assertEquals("unknown",e.getOutcome());assertEquals(accepted,taskIds(e));assertEquals(readCode,e.getRemoteCode());assertEquals(0,calls("GetOperationTask"));originalWriteOnce();assertFalse(e.toString().contains("SYNTHETIC_PRIVATE"));
  for(Map<String,String> p:received){assertTrue("SYNTHETIC_PRIVATE_TOKEN".equals(p.get("LoginToken")),"original credential owner unchanged");assertTrue("SYNTHETIC_PRIVATE_SESSION".equals(p.get("SessionId")),"original credential owner unchanged");}
 }
 @Test void failedOriginalTaskRemainsFailedTerminalReceipt()throws Exception{
  terminal="FAILED";List<OperationTask> tasks=install();assertEquals("FAILED",tasks.get(0).operationStatus);assertEquals("synthetic native failure",tasks.get(0).errorMsg);assertEquals(accepted,Arrays.asList(tasks.get(0).taskId,tasks.get(1).taskId));originalWriteOnce();
 }
 @Test void foreignSingleTaskIdentityCannotResolveOriginalWrite()throws Exception{
  singleShape="foreign";BusinessException e=fails();assertEquals("unknown",e.getOutcome());assertEquals(accepted,taskIds(e));assertEquals(1,calls("GetOperationTask"));originalWriteOnce();
 }
 @Test void missingSingleTaskCannotBecomeEmptySuccess()throws Exception{
  singleShape="missing";BusinessException e=fails();assertEquals("unknown",e.getOutcome());assertEquals(accepted,taskIds(e));assertEquals(1,calls("GetOperationTask"));originalWriteOnce();
 }
 @Test void duplicateAcceptedTaskIdsNeverDispatchAlternativeRead()throws Exception{
  accepted=Arrays.asList("same-task","same-task");BusinessException e=fails();assertEquals("unknown",e.getOutcome());assertEquals(0,calls("BatchGetOperationTask"));assertEquals(0,calls("GetOperationTask"));originalWriteOnce();
 }
 @Test void originalInvalidInputHasNoCloudDispatch()throws Exception{
  try(CallContext ctx=CallContext.defaults()){
   EntInstallSkillsRequest invalid=new EntInstallSkillsRequest();ExecutionException e=assertThrows(ExecutionException.class,()->client.buildSkillManager(ctx).entInstallSkills(invalid,ctx).toCompletableFuture().get());assertTrue(e.getCause() instanceof BusinessException);BusinessException failure=(BusinessException)e.getCause();assertEquals("not_started",failure.getOutcome());assertTrue(taskIds(failure).isEmpty());assertTrue(received.isEmpty());
  }
 }
 @Test void originalTaskErrorMetadataIsDefensiveImmutableAndOldConstructorsStayEmpty()throws Exception{
  for(BusinessException e:Arrays.asList(new BusinessException("CODE","unknown"),new BusinessException("CODE","unknown",false,"trace"),new BusinessException("CODE","unknown",false,"trace",400,"Remote","request")))assertTrue(taskIds(e).isEmpty());
  java.lang.reflect.Constructor<BusinessException> c=BusinessException.class.getConstructor(String.class,String.class,boolean.class,String.class,Integer.class,String.class,String.class,List.class);
  List<String> original=new ArrayList<>(accepted);BusinessException e=c.newInstance("CODE","unknown",false,"trace",400,"Remote","request",original);original.clear();assertEquals(accepted,taskIds(e));assertThrows(UnsupportedOperationException.class,()->taskIds(e).clear());assertFalse(e.toString().contains("original-task"));
 }
 @Test void acceptedNullTaskStatusRemainsUnknownWithOriginalIds()throws Exception{
  batchShape="null-status";BusinessException e=fails();assertTrue(serverAccepted);originalWriteOnce();assertEquals("unknown",e.getOutcome());assertEquals("PROTOCOL_ERROR",e.getCode());assertEquals(accepted,taskIds(e));
 }
 @Test void acceptedNullTaskRemainsUnknownWithOriginalIds()throws Exception{
  batchShape="null-task";BusinessException e=fails();assertTrue(serverAccepted);originalWriteOnce();assertEquals("unknown",e.getOutcome());assertEquals("PROTOCOL_ERROR",e.getCode());assertEquals(accepted,taskIds(e));
 }
 CompletionStage<List<OperationTask>> startWithContext(CallContext ctx){
  holdBatch=true;EntInstallSkillsRequest request=new EntInstallSkillsRequest();request.runtimeId="owned-runtime";request.skillIds.add("skill-owned");return client.buildSkillManager(ctx).entInstallSkills(request,ctx);
 }
 BusinessException completedFailure(CompletionStage<List<OperationTask>> stage)throws Exception{
  ExecutionException failure=assertThrows(ExecutionException.class,()->stage.toCompletableFuture().get(7,TimeUnit.SECONDS));assertTrue(failure.getCause() instanceof BusinessException);observed=(BusinessException)failure.getCause();return observed;
 }
 @Test void publicDeadlineAfterBatchEntryRetainsOriginalAcceptedIds()throws Exception{
  try(CallContext ctx=CallContext.withTimeout(Duration.ofSeconds(3)).traceId("deadline-original")){
   CompletionStage<List<OperationTask>> stage=startWithContext(ctx);assertTrue(batchSeen.await(2,TimeUnit.SECONDS),"original accepted task observation must have started");BusinessException e=completedFailure(stage);assertEquals("TIMEOUT",e.getCode());assertEquals("unknown",e.getOutcome());assertEquals("deadline-original",e.getTraceId());assertEquals(accepted,taskIds(e));originalWriteOnce();
  }finally{releaseBatch.countDown();}
 }
 @Test void publicCancellationAfterBatchEntryRetainsOriginalAcceptedIds()throws Exception{
  try(CallContext ctx=CallContext.withTimeout(Duration.ofSeconds(5)).traceId("cancel-original")){
   CompletionStage<List<OperationTask>> stage=startWithContext(ctx);assertTrue(batchSeen.await(2,TimeUnit.SECONDS));ctx.cancel();BusinessException e=completedFailure(stage);assertEquals("CANCELLED",e.getCode());assertEquals("unknown",e.getOutcome());assertEquals("cancel-original",e.getTraceId());assertEquals(accepted,taskIds(e));originalWriteOnce();
  }finally{releaseBatch.countDown();}
 }
 @Test void publicClientCloseAfterBatchEntryRetainsOriginalAcceptedIds()throws Exception{
  try(CallContext ctx=CallContext.withTimeout(Duration.ofSeconds(5)).traceId("close-original")){
   CompletionStage<List<OperationTask>> stage=startWithContext(ctx);assertTrue(batchSeen.await(2,TimeUnit.SECONDS));client.close();BusinessException e=completedFailure(stage);assertEquals("CLIENT_CLOSED",e.getCode());assertEquals("unknown",e.getOutcome());assertEquals("close-original",e.getTraceId());assertEquals(accepted,taskIds(e));originalWriteOnce();
  }finally{releaseBatch.countDown();}
 }

}
