package com.aliyun.wuying.sdk;

import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.*;
import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.internal.http.*;
import com.aliyun.wuying.sdk.manager.AgentManager;
import com.aliyun.wuying.sdk.model.*;
import java.net.URLDecoder;
import java.nio.file.Path;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import mockwebserver3.*;
import okhttp3.Protocol;
import okhttp3.tls.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import static org.junit.jupiter.api.Assertions.*;

/** Real public Client/AgentManager and normal trusted localhost TLS; no cloud or IM link. */
class KnowledgeDownloadOutcomeTest {
    static final String TOKEN="SYNTHETIC_PRIVATE_LOGIN_TOKEN", SESSION="SYNTHETIC_PRIVATE_SESSION";
    static final String UUID="bdc44d86-ef9b-42c5-a6dd-aefcbacba591";
    @TempDir Path temp;
    MockWebServer server;
    HandshakeCertificates trust;
    AtomicInteger databases=new AtomicInteger();
    @BeforeEach void open() throws Exception {
        HeldCertificate cert=new HeldCertificate.Builder().addSubjectAlternativeName("localhost").build();
        trust=new HandshakeCertificates.Builder().addTrustedCertificate(cert.certificate()).build();
        server=new MockWebServer();server.setProtocols(Collections.singletonList(Protocol.HTTP_1_1));
        server.useHttps(new HandshakeCertificates.Builder().heldCertificate(cert).build().sslSocketFactory());server.start();
    }
    @AfterEach void stop(){server.close();}
    WuyingClient client(){return client(Logger.quiet());}
    WuyingClient client(Logger logger){
        SdkConfig c=SdkConfig.builder().appStreamEndpoint(server.url("/").toString()).skillEndpoint(server.url("/").toString())
                .salesEndpoint(server.url("/").toString()).maxRetries(4).timeout(Duration.ofSeconds(5)).logger(logger)
                .dataPath(temp.resolve("state-"+databases.incrementAndGet()+".db")).build();
        return new WuyingClient(ClientOptions.builder().loginToken(TOKEN).sessionId(SESSION).endUserId("fixture-user").build(),c,
                new ClientEnvironment(){@Override public HttpRpc http(SdkConfig x,Lifetime life){return HttpTestFactory.trusted(trust,life);}});
    }
    DownloadKnowledgeFilesRequest request(int count){
        DownloadKnowledgeFilesRequest r=new DownloadKnowledgeFilesRequest();r.knowledgeSpaceId="ks-owned";r.uuid=UUID;
        for(int i=0;i<count;i++){DownloadFileRef f=new DownloadFileRef();f.fileId="file-"+i;f.fileName="owned.txt";r.files.add(f);}return r;
    }
    static BusinessException failure(CompletionStage<?> s)throws Exception{
        return BusinessService.unwrap(assertThrows(ExecutionException.class,()->s.toCompletableFuture().get(8,TimeUnit.SECONDS)));
    }
    void reply(int status,String json){server.enqueue(new MockResponse.Builder().code(status).body(json).build());}
    void init(String id){reply(200,"{\"Tasks\":[{\"TaskId\":\""+id+"\",\"FileName\":\"owned.txt\"}]}");}
    void start(String id){reply(200,"{\"TaskResults\":[{\"TaskId\":\""+id+"\",\"Url\":\"https://owned.invalid/download\"}]}");}
    Map<String,String> take()throws Exception{
        RecordedRequest r=server.takeRequest(2,TimeUnit.SECONDS);assertNotNull(r);Map<String,String> p=new LinkedHashMap<>();
        for(String entry:r.getBody().utf8().split("&")){String[] x=entry.split("=",2);p.put(URLDecoder.decode(x[0],"UTF-8"),x.length==2?URLDecoder.decode(x[1],"UTF-8"):"");}return p;
    }
    static void unknown(BusinessException e,String... ids){assertEquals("unknown",e.getOutcome());assertEquals(Arrays.asList(ids),e.getTaskIds());assertFalse(e.toString().contains(TOKEN));assertFalse(e.toString().contains("PRIVATE_BODY"));}
    @Test void successfulTwoFileCompositeKeepsOneOriginalUUIDAndExactTasks()throws Exception{
        init("task-0");start("task-0");init("task-1");start("task-1");
        try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){
            List<DownloadKnowledgeFileResult> rows=c.buildAgentManager(ctx).downloadKnowledgeFiles(request(2),ctx).toCompletableFuture().get(8,TimeUnit.SECONDS);
            assertEquals(2,rows.size());assertEquals("task-0",rows.get(0).taskId);assertEquals("file-1",rows.get(1).fileId);
            for(int i=0;i<4;i++){Map<String,String> p=take();assertEquals(i%2==0?"AnonymousInitKnowledgeFileDownloadTasks":"AnonymousStartKnowledgeFileDownloadTasks",p.get("Action"));assertEquals(UUID+"-"+(i/2),p.get("Uuid"));assertEquals(TOKEN,p.get("LoginToken"));}
            assertEquals(4,server.getRequestCount());
        }
    }
    @Test void dispatchedFirstInitFailuresAreUnknownAndNeverRetried()throws Exception{
        Object[][] cases={{503,"{\"Code\":\"InternalError\",\"Message\":\"PRIVATE_BODY\"}"},{400,"{\"Code\":\"FutureUnknownCode\"}"},{408,"{\"Code\":\"RequestTimeout\"}"},{429,"{\"Code\":\"Throttling\"}"},{302,""},{200,"not-json PRIVATE_BODY"},{200,"null"},{200,"{}"},{200,"{\"Tasks\":[]}"}};
        for(Object[] v:cases){int before=server.getRequestCount();reply((Integer)v[0],(String)v[1]);
            try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){unknown(failure(c.buildAgentManager(ctx).downloadKnowledgeFiles(request(1),ctx)));assertEquals(before+1,server.getRequestCount());take();}}
    }
    @Test void malformedDispatchedInitBodyIsUnknownWithoutTaskIdentity()throws Exception{
        reply(200,"not-json PRIVATE_BODY");
        try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){unknown(failure(c.buildAgentManager(ctx).downloadKnowledgeFiles(request(1),ctx)));assertEquals(1,server.getRequestCount());}
    }
    @Test void realDispatchedInitDeadlineIsUnknownWithoutRetry()throws Exception{
        server.enqueue(new MockResponse.Builder().headersDelay(3,TimeUnit.SECONDS).body("{}").build());
        try(WuyingClient c=client();CallContext ctx=CallContext.withTimeout(Duration.ofSeconds(1))){CompletionStage<?> op=c.buildAgentManager(ctx).downloadKnowledgeFiles(request(1),ctx);assertNotNull(server.takeRequest(2,TimeUnit.SECONDS));unknown(failure(op));assertEquals(1,server.getRequestCount());}
    }
    @Test void knownStructuredFirstInit4xxRemainConfirmedWithoutReplay()throws Exception{
        for(String code:Arrays.asList("InvalidParameter","MissingParameter","Forbidden","Unauthorized","NOT_LOGIN")){
            int before=server.getRequestCount();reply(400,"{\"Code\":\""+code+"\",\"Message\":\"PRIVATE_BODY\"}");
            try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){BusinessException e=failure(c.buildAgentManager(ctx).downloadKnowledgeFiles(request(1),ctx));assertEquals("confirmed",e.getOutcome());assertEquals("BUSINESS_REJECTED",e.getCode());assertTrue(e.getTaskIds().isEmpty());assertEquals(before+1,server.getRequestCount());take();}}
    }
    @Test void acceptedOriginalTaskSurvivesStartRejectServerOrDecodeFailures()throws Exception{
        Object[][] cases={{400,"{\"Code\":\"InvalidParameter\"}"},{503,"{\"Code\":\"InternalError\"}"},{200,"not-json PRIVATE_BODY"},{200,"{}"},{200,"{\"TaskResults\":[]}"}};
        for(Object[] v:cases){int before=server.getRequestCount();init("task-original");reply((Integer)v[0],(String)v[1]);
            try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){BusinessException e=failure(c.buildAgentManager(ctx).downloadKnowledgeFiles(request(1),ctx));unknown(e,"task-original");assertThrows(UnsupportedOperationException.class,()->e.getTaskIds().add("new"));assertEquals(before+2,server.getRequestCount());take();take();}}
    }
    @Test void priorFileAcceptedTaskSurvivesLaterInitRejection()throws Exception{
        init("task-first");start("task-first");reply(400,"{\"Code\":\"InvalidParameter\"}");
        try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){unknown(failure(c.buildAgentManager(ctx).downloadKnowledgeFiles(request(2),ctx)),"task-first");assertEquals(3,server.getRequestCount());assertEquals(UUID+"-0",take().get("Uuid"));assertEquals(UUID+"-0",take().get("Uuid"));assertEquals(UUID+"-1",take().get("Uuid"));}
    }
    @Test void localInvalidAndPreCancelledCallsStayNotStartedZeroHTTP()throws Exception{
        try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){
            AgentManager m=c.buildAgentManager(ctx);DownloadKnowledgeFilesRequest invalid=request(1);invalid.knowledgeSpaceId="";
            assertEquals("not_started",failure(m.downloadKnowledgeFiles(invalid,ctx)).getOutcome());
            ctx.cancel();assertEquals("not_started",failure(m.downloadKnowledgeFiles(request(1),ctx)).getOutcome());assertEquals(0,server.getRequestCount());
        }
    }
    @Test void cancellationAfterInitDispatchBeforeParsingIsUnknownWithoutInventedIDs()throws Exception{
        server.enqueue(new MockResponse.Builder().headersDelay(2,TimeUnit.SECONDS).body("{\"Tasks\":[{\"TaskId\":\"not-yet-known\"}]}").build());
        try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){
            CompletionStage<?> op=c.buildAgentManager(ctx).downloadKnowledgeFiles(request(1),ctx);assertNotNull(server.takeRequest(2,TimeUnit.SECONDS));ctx.cancel();unknown(failure(op));assertEquals(1,server.getRequestCount());
        }
    }
    @Test void closureAfterInitDispatchBeforeParsingIsUnknownWithoutInventedIDs()throws Exception{
        server.enqueue(new MockResponse.Builder().headersDelay(2,TimeUnit.SECONDS).body("{\"Tasks\":[{\"TaskId\":\"not-yet-known\"}]}").build());
        WuyingClient c=client();try(CallContext ctx=CallContext.defaults()){
            CompletionStage<?> op=c.buildAgentManager(ctx).downloadKnowledgeFiles(request(1),ctx);assertNotNull(server.takeRequest(2,TimeUnit.SECONDS));c.close();unknown(failure(op));assertEquals(1,server.getRequestCount());
        }finally{c.close();}
    }
    Logger atStart(Runnable action){return new Logger(){public void info(String s,Object...v){}public void warn(String s,Object...v){}public void error(String s,Object...v){}public void debug(String s,Object...v){if(s.equals("wuying.cloud.request")&&v.length==1&&v[0] instanceof Map&&"AnonymousStartKnowledgeFileDownloadTasks".equals(((Map<?,?>)v[0]).get("action")))action.run();}};}
    @Test void acceptedTaskSurvivesStartPredispatchCancellationZeroStartHTTP()throws Exception{
        init("task-known");try(CallContext ctx=CallContext.defaults();WuyingClient c=client(atStart(ctx::cancel))){unknown(failure(c.buildAgentManager(ctx).downloadKnowledgeFiles(request(1),ctx)),"task-known");assertEquals(1,server.getRequestCount());}
    }
    @Test void acceptedTaskSurvivesOriginalClientCloseBeforeStartHTTP()throws Exception{
        init("task-known");CountDownLatch entered=new CountDownLatch(1),release=new CountDownLatch(1);
        WuyingClient c=client(atStart(()->{entered.countDown();try{release.await(3,TimeUnit.SECONDS);}catch(InterruptedException ignored){Thread.currentThread().interrupt();}}));
        try(CallContext ctx=CallContext.defaults()){CompletionStage<?> op=c.buildAgentManager(ctx).downloadKnowledgeFiles(request(1),ctx);assertTrue(entered.await(2,TimeUnit.SECONDS));c.close();release.countDown();unknown(failure(op),"task-known");assertEquals(1,server.getRequestCount());}finally{release.countDown();c.close();}
    }
    @Test void uncertainErrorNeverCopiesCredentialsOrFreeFormBodyIntoMetadata()throws Exception{
        reply(503,"{\"Code\":\""+TOKEN+"\",\"RequestId\":\""+SESSION+"\",\"Message\":\"PRIVATE_BODY\"}");
        try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){BusinessException e=failure(c.buildAgentManager(ctx).downloadKnowledgeFiles(request(1),ctx));unknown(e);String projected=e.toString()+e.getRemoteCode()+e.getRequestId();assertFalse(projected.contains(TOKEN));assertFalse(projected.contains(SESSION));assertFalse(projected.contains("PRIVATE_BODY"));assertEquals(1,server.getRequestCount());}
    }
    @Test void taskIdentityCannotEchoCurrentCredentialsIntoRecoveryMetadata()throws Exception{
        for(String secret:Arrays.asList(TOKEN,SESSION)){
            int before=server.getRequestCount();init(secret);
            try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){
                BusinessException e=failure(c.buildAgentManager(ctx).downloadKnowledgeFiles(request(1),ctx));unknown(e);
                assertFalse(e.getTaskIds().toString().contains(secret));assertEquals(before+1,server.getRequestCount());take();
            }
        }
    }
    @Test void opaqueTaskIdentitiesRemainOriginalInCompositeRecoveryMetadata()throws Exception{
        for(String id:Arrays.asList("任务-opaque-α",String.join("",Collections.nCopies(513,"x")))){
            int before=server.getRequestCount();init(id);reply(400,"{\"Code\":\"InvalidParameter\"}");
            try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){
                BusinessException e=failure(c.buildAgentManager(ctx).downloadKnowledgeFiles(request(1),ctx));unknown(e,id);
                assertEquals(before+2,server.getRequestCount());take();assertEquals(id,take().get("TaskIds.1"));
            }
        }
    }
    @Test void ordinaryReadErrorAndExistingReadRetryBudgetRemainUnchanged()throws Exception{
        for(int i=0;i<4;i++)reply(503,"{\"Code\":\"InternalError\"}");
        try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){ListAgentKnowledgeSpacesRequest r=new ListAgentKnowledgeSpacesRequest();r.agentId="agi-local";r.agentType="AgenticComputer";BusinessException e=failure(c.buildAgentManager(ctx).listAgentKnowledgeSpaces(r,ctx));assertEquals("BUSINESS_REJECTED",e.getCode());assertEquals("confirmed",e.getOutcome());assertEquals(4,server.getRequestCount());}
    }
}
