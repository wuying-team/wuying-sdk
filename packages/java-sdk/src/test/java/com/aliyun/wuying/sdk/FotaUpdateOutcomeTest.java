package com.aliyun.wuying.sdk;

import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.*;
import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.internal.http.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.manager.RuntimeManager;
import com.aliyun.wuying.sdk.model.*;
import java.net.URLDecoder;
import java.nio.file.Path;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import mockwebserver3.*;
import okhttp3.Protocol;
import okhttp3.tls.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import static org.junit.jupiter.api.Assertions.*;

/** Real public RuntimeManager with trusted localhost TLS, no desktop upgrade or IM. */
class FotaUpdateOutcomeTest {
    static final String TOKEN="SYNTHETIC_FOTA_PRIVATE_TOKEN", SESSION="SYNTHETIC_FOTA_PRIVATE_SESSION";
    @TempDir Path temp;
    MockWebServer server;
    HandshakeCertificates trust;
    final AtomicInteger databases=new AtomicInteger();

    @BeforeEach void open()throws Exception {
        HeldCertificate cert=new HeldCertificate.Builder().addSubjectAlternativeName("localhost").build();
        trust=new HandshakeCertificates.Builder().addTrustedCertificate(cert.certificate()).build();
        server=new MockWebServer();server.setProtocols(Collections.singletonList(Protocol.HTTP_1_1));
        server.useHttps(new HandshakeCertificates.Builder().heldCertificate(cert).build().sslSocketFactory());server.start();
    }
    @AfterEach void stop(){server.close();}
    WuyingClient client(){return client(Logger.quiet());}
    WuyingClient client(Logger logger){
        SdkConfig config=SdkConfig.builder().appStreamEndpoint(server.url("/").toString())
                .skillEndpoint(server.url("/").toString()).salesEndpoint(server.url("/").toString())
                .maxRetries(5).timeout(Duration.ofSeconds(5)).logger(logger)
                .dataPath(temp.resolve("fota-"+databases.incrementAndGet()+".db")).build();
        return new WuyingClient(ClientOptions.builder().loginToken(TOKEN).sessionId(SESSION)
                .endUserId("fixture-user").build(),config,new ClientEnvironment(){
                    @Override public HttpRpc http(SdkConfig c,Lifetime life){return HttpTestFactory.trusted(trust,life);}
                });
    }
    ApproveFotaUpdateRequest request(){
        ApproveFotaUpdateRequest r=new ApproveFotaUpdateRequest();r.resourceId="ecd-original-fixture";
        r.appVersion="original-offered-local-version";r.regionId="cn-hangzhou";
        r.uuid="52fb1cd5-834f-4ad8-96a1-caa27a9efb2e";r.targetStatus="original-target-status";return r;
    }
    void reply(int status,String body){server.enqueue(new MockResponse.Builder().code(status).body(body).build());}
    BusinessException failure(CompletionStage<?> operation)throws Exception{
        return BusinessService.unwrap(assertThrows(ExecutionException.class,()->operation.toCompletableFuture().get(8,TimeUnit.SECONDS)));
    }
    Map<String,String> take()throws Exception{
        RecordedRequest r=server.takeRequest(2,TimeUnit.SECONDS);assertNotNull(r);
        Map<String,String> values=new LinkedHashMap<>();
        for(String row:r.getBody().utf8().split("&")){String[] kv=row.split("=",2);
            values.put(URLDecoder.decode(kv[0],"UTF-8"),kv.length==2?URLDecoder.decode(kv[1],"UTF-8"):"");}
        return values;
    }
    void unknown(BusinessException error){
        assertEquals("unknown",error.getOutcome());assertTrue(error.getTaskIds().isEmpty());
        String metadata=error.toString()+error.getRemoteCode()+error.getRequestId()+error.getTraceId();
        assertFalse(metadata.contains(TOKEN));assertFalse(metadata.contains(SESSION));assertFalse(metadata.contains("PRIVATE_BODY"));
    }
    @Test void successfulVoidCallKeepsExactParametersAndOneAttempt()throws Exception{
        reply(200,"{\"RequestId\":\"fota-success\"}");
        try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){
            assertNull(c.buildRuntimeManager(ctx).approveFotaUpdate(request(),ctx).toCompletableFuture().get(8,TimeUnit.SECONDS));
            Map<String,String> p=take();assertEquals("ApproveFotaUpdate",p.get("Action"));assertEquals("2020-10-02",p.get("Version"));
            assertEquals("ecd-original-fixture",p.get("DesktopId"));assertEquals(request().appVersion,p.get("AppVersion"));
            assertEquals(request().uuid,p.get("clientUuid"));assertEquals(request().targetStatus,p.get("TargetStatus"));
            assertEquals("cn-hangzhou",p.get("RegionId"));assertEquals(TOKEN,p.get("LoginToken"));assertEquals(1,server.getRequestCount());
            // The acknowledgement identifier is opaque private protocol data;
            // metadata filtering must not invent a success-ID format contract.
            reply(200,"{\"RequestId\":\"原始-opaque-请求\"}");
            assertNull(c.buildRuntimeManager(ctx).approveFotaUpdate(request(),ctx).toCompletableFuture().get(8,TimeUnit.SECONDS));
            assertEquals(2,server.getRequestCount());take();
        }
    }
    @Test void dispatchedServerFailuresAreUnknownWithOneHTTPAttempt()throws Exception{
        for(int status:new int[]{500,502,503,504}){
            int before=server.getRequestCount();reply(status,"{\"Code\":\"InternalError\",\"RequestId\":\"fota-error\",\"Message\":\"PRIVATE_BODY\"}");
            try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){
                BusinessException e=failure(c.buildRuntimeManager(ctx).approveFotaUpdate(request(),ctx));unknown(e);
                assertEquals(Integer.valueOf(status),e.getHttpStatus());assertEquals("InternalError",e.getRemoteCode());
                assertEquals("fota-error",e.getRequestId());assertEquals(before+1,server.getRequestCount());take();
            }
        }
    }
    @Test void dispatchedTimeoutAndThrottleResponsesAreUnknownWithoutReplay()throws Exception{
        for(int status:new int[]{408,429}){
            int before=server.getRequestCount();reply(status,"{\"Code\":\"RequestTimeout\",\"RequestId\":\"fota-error\"}");
            try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){
                unknown(failure(c.buildRuntimeManager(ctx).approveFotaUpdate(request(),ctx)));assertEquals(before+1,server.getRequestCount());take();
            }
        }
    }
    @Test void onlyExplicitStructured4xxRejectionsAreConfirmed()throws Exception{
        for(String code:Arrays.asList("InvalidParameter","MissingParameter","Forbidden","Unauthorized","NOT_LOGIN")){
            int before=server.getRequestCount();reply(400,"{\"Code\":\""+code+"\",\"RequestId\":\"fota-rejected\",\"Message\":\"PRIVATE_BODY\"}");
            try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){
                BusinessException e=failure(c.buildRuntimeManager(ctx).approveFotaUpdate(request(),ctx));assertEquals("confirmed",e.getOutcome());
                assertEquals("BUSINESS_REJECTED",e.getCode());assertEquals(code,e.getRemoteCode());assertEquals("fota-rejected",e.getRequestId());
                assertFalse(e.toString().contains("PRIVATE_BODY"));assertEquals(before+1,server.getRequestCount());take();
            }
        }
    }
    @Test void ambiguous4xxAndMissingRequestIdentityRemainUnknown()throws Exception{
        for(String body:Arrays.asList("{\"Code\":\"FutureUnknownCode\",\"RequestId\":\"fota-error\"}","{\"Code\":\"InvalidParameter\"}","{\"RequestId\":\"fota-error\"}","PRIVATE_BODY","null")){
            int before=server.getRequestCount();reply(400,body);
            try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){
                unknown(failure(c.buildRuntimeManager(ctx).approveFotaUpdate(request(),ctx)));assertEquals(before+1,server.getRequestCount());take();
            }
        }
    }
    @Test void malformedOrIncompleteSuccessfulBodiesAreUnknown()throws Exception{
        for(String body:Arrays.asList("PRIVATE_BODY","null","[]","{}","{\"RequestId\":\"\"}","{\"RequestId\":42}",
                "{\"RequestId\":\"fota\",\"Success\":\"false\"}","{\"RequestId\":\"fota\",\"Code\":200}","{\"RequestId\":{\"unexpected\":\"PRIVATE_BODY\"}}",
                "{\"RequestId\":\""+String.join("",Collections.nCopies(513,"x"))+"\"}")){
            int before=server.getRequestCount();reply(200,body);
            try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){
                unknown(failure(c.buildRuntimeManager(ctx).approveFotaUpdate(request(),ctx)));assertEquals(before+1,server.getRequestCount());take();
            }
        }
    }
    @Test void logicalErrorAtHTTP200IsUnknownNotConfirmed()throws Exception{
        reply(200,"{\"Success\":false,\"Code\":\"InvalidParameter\",\"RequestId\":\"fota-logical-error\"}");
        try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){
            unknown(failure(c.buildRuntimeManager(ctx).approveFotaUpdate(request(),ctx)));assertEquals(1,server.getRequestCount());
        }
    }
    @Test void redirectsAreUnknownAndNotFollowed()throws Exception{
        for(int status:new int[]{302,307}){
            int before=server.getRequestCount();server.enqueue(new MockResponse.Builder().code(status).addHeader("Location",server.url("/must-not-follow")).body("{}").build());
            try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){
                unknown(failure(c.buildRuntimeManager(ctx).approveFotaUpdate(request(),ctx)));assertEquals(before+1,server.getRequestCount());take();
            }
        }
    }
    @Test void droppedResponseIsUnknownWithOneOriginalRequest()throws Exception{
        server.enqueue(new MockResponse.Builder().onResponseStart(new SocketEffect.CloseSocket()).build());
        try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){
            unknown(failure(c.buildRuntimeManager(ctx).approveFotaUpdate(request(),ctx)));assertEquals(1,server.getRequestCount());take();
        }
    }
    @Test void actualDispatchedDeadlineIsUnknown()throws Exception{
        server.enqueue(new MockResponse.Builder().headersDelay(3,TimeUnit.SECONDS).body("{\"RequestId\":\"fota-late\"}").build());
        try(WuyingClient c=client();CallContext ctx=CallContext.withTimeout(Duration.ofSeconds(1))){
            CompletionStage<?> operation=c.buildRuntimeManager(ctx).approveFotaUpdate(request(),ctx);assertNotNull(server.takeRequest(2,TimeUnit.SECONDS));
            unknown(failure(operation));assertEquals(1,server.getRequestCount());
        }
    }
    @Test void cancellationAfterDispatchIsUnknown()throws Exception{
        server.enqueue(new MockResponse.Builder().headersDelay(2,TimeUnit.SECONDS).body("{\"RequestId\":\"fota-late\"}").build());
        try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){
            CompletionStage<?> operation=c.buildRuntimeManager(ctx).approveFotaUpdate(request(),ctx);assertNotNull(server.takeRequest(2,TimeUnit.SECONDS));ctx.cancel();
            unknown(failure(operation));assertEquals(1,server.getRequestCount());
        }
    }
    @Test void clientClosureAfterDispatchIsUnknown()throws Exception{
        server.enqueue(new MockResponse.Builder().headersDelay(2,TimeUnit.SECONDS).body("{\"RequestId\":\"fota-late\"}").build());
        WuyingClient c=client();try(CallContext ctx=CallContext.defaults()){
            CompletionStage<?> operation=c.buildRuntimeManager(ctx).approveFotaUpdate(request(),ctx);assertNotNull(server.takeRequest(2,TimeUnit.SECONDS));c.close();
            unknown(failure(operation));assertEquals(1,server.getRequestCount());
        }finally{c.close();}
    }
    @Test void invalidPreCancelledAndClosedCallsAreNotStartedZeroHTTP()throws Exception{
        try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){
            RuntimeManager m=c.buildRuntimeManager(ctx);ApproveFotaUpdateRequest bad=request();bad.resourceId="";
            assertEquals("not_started",failure(m.approveFotaUpdate(bad,ctx)).getOutcome());bad=request();bad.appVersion="";
            assertEquals("not_started",failure(m.approveFotaUpdate(bad,ctx)).getOutcome());ctx.cancel();
            assertEquals("not_started",failure(m.approveFotaUpdate(request(),ctx)).getOutcome());c.close();
            assertEquals("not_started",failure(m.approveFotaUpdate(request(),CallContext.defaults())).getOutcome());assertEquals(0,server.getRequestCount());
        }
    }
    @Test void remoteMetadataCannotEchoCredentialsOrURLBody()throws Exception{
        for(int status:new int[]{400,503}){
            int before=server.getRequestCount();reply(status,"{\"Code\":\""+TOKEN+"\",\"RequestId\":\""+SESSION+"\",\"Message\":\"https://private.invalid/PRIVATE_BODY\"}");
            try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){
                BusinessException e=failure(c.buildRuntimeManager(ctx).approveFotaUpdate(request(),ctx));unknown(e);
                assertNull(e.getRemoteCode());assertNull(e.getRequestId());assertEquals(before+1,server.getRequestCount());take();
            }
        }
    }
    @Test void credentialEchoRequestIdCannotProveKnown4xxRejection()throws Exception{
        reply(400,"{\"Code\":\"InvalidParameter\",\"RequestId\":\""+TOKEN+"\"}");
        try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){
            BusinessException e=failure(c.buildRuntimeManager(ctx).approveFotaUpdate(request(),ctx));unknown(e);assertNull(e.getRequestId());assertEquals(1,server.getRequestCount());
        }
    }
    @Test void requestMetadataPreservesUnicodeAndAppliesUTF8PrivacyBudget()throws Exception{
        for(String id:Arrays.asList("原始-请求",String.join("",Collections.nCopies(170,"界")))){
            Map<String,String> body=new LinkedHashMap<>();body.put("Code","InvalidParameter");body.put("RequestId",id);reply(400,Json.tree(body).toString());
            try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){
                BusinessException e=failure(c.buildRuntimeManager(ctx).approveFotaUpdate(request(),ctx));assertEquals("confirmed",e.getOutcome());assertEquals(id,e.getRequestId());take();
            }
        }
        for(String id:Arrays.asList(String.join("",Collections.nCopies(171,"界")),"line\ncontrol","https://private.invalid/PRIVATE_BODY")){
            int before=server.getRequestCount();Map<String,String> body=new LinkedHashMap<>();body.put("Code","InvalidParameter");body.put("RequestId",id);reply(400,Json.tree(body).toString());
            try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){
                BusinessException e=failure(c.buildRuntimeManager(ctx).approveFotaUpdate(request(),ctx));unknown(e);assertNull(e.getRequestId());assertEquals(before+1,server.getRequestCount());take();
            }
        }
    }
    @Test void contradictoryOrMalformedRejectionBodyDoesNotConfirm4xx()throws Exception{
        for(String success:Arrays.asList("true","\"false\"","null")){
            int before=server.getRequestCount();reply(400,"{\"Code\":\"InvalidParameter\",\"RequestId\":\"fota-rejected\",\"Success\":"+success+"}");
            try(WuyingClient c=client();CallContext ctx=CallContext.defaults()){
                unknown(failure(c.buildRuntimeManager(ctx).approveFotaUpdate(request(),ctx)));assertEquals(before+1,server.getRequestCount());take();
            }
        }
    }
}
