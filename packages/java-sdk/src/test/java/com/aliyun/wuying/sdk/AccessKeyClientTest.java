package com.aliyun.wuying.sdk;

import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.*;
import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.internal.http.*;
import com.aliyun.wuying.sdk.model.*;
import mockwebserver3.*;
import okhttp3.Protocol;
import okhttp3.tls.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import java.net.URLDecoder;
import java.nio.file.*;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import static org.junit.jupiter.api.Assertions.*;

class AccessKeyClientTest {
    @TempDir Path directory;
    private MockWebServer server;
    private HandshakeCertificates trust;
    @BeforeEach void start() throws Exception {
        HeldCertificate certificate=new HeldCertificate.Builder().addSubjectAlternativeName("localhost").build();
        trust=new HandshakeCertificates.Builder().addTrustedCertificate(certificate.certificate()).build();
        server=new MockWebServer();server.setProtocols(Collections.singletonList(Protocol.HTTP_1_1));
        server.useHttps(new HandshakeCertificates.Builder().heldCertificate(certificate).build().sslSocketFactory());server.start();
    }
    @AfterEach void stop(){server.close();}
    private ClientEnvironment environment(){return new ClientEnvironment(){@Override public HttpRpc http(SdkConfig c,Lifetime life){return HttpTestFactory.trusted(trust,life);}};}
    private SdkConfig config(){return SdkConfig.builder().appStreamEndpoint(server.url("/").toString()).salesEndpoint(server.url("/").toString()).dataPath(directory.resolve("user.db")).build();}
    private WuyingClient admin(){return new WuyingClient(ClientOptions.builder().accessKey("fixture-ak","fixture-sk").build(),config(),environment());}
    private void reply(String value){server.enqueue(new MockResponse.Builder().body(value).build());}
    private static <T>T get(CompletionStage<T> stage)throws Exception{return stage.toCompletableFuture().get(5,TimeUnit.SECONDS);}
    private static BusinessException failure(CompletionStage<?> stage){return BusinessService.unwrap(assertThrows(ExecutionException.class,()->stage.toCompletableFuture().get(5,TimeUnit.SECONDS)));}
    private static Map<String,String> params(RecordedRequest request)throws Exception{
        Map<String,String> out=new LinkedHashMap<>();for(String row:request.getBody().utf8().split("&")){String[] p=row.split("=",2);out.put(URLDecoder.decode(p[0],"UTF-8"),URLDecoder.decode(p[1],"UTF-8"));}return out;
    }
    private static CreateDesktopsRequest request(){CreateDesktopsRequest r=new CreateDesktopsRequest();r.regionId="cn-shanghai";r.officeSiteId="office";r.bundleId="bundle";r.endUserIds=Collections.singletonList("alice");r.autoPay=false;return r;}
    @Test void unifiedCreateWaitAuthCodeAndIndependentUserLifetime()throws Exception{
        try(WuyingClient admin=admin();CallContext context=CallContext.withTimeout(Duration.ofSeconds(4))){
            assertFalse(Files.exists(directory.resolve("user.db")));assertEquals(0,server.getRequestCount());
            reply("{\"DesktopId\":[\"ecd-a\"],\"RequestId\":\"create-r\"}");
            reply("{\"Desktops\":[{\"DesktopId\":\"ecd-a\",\"DesktopStatus\":\"Creating\"}]}");
            reply("{\"Desktops\":[{\"DesktopId\":\"ecd-a\",\"DesktopStatus\":\"Running\"}]}");
            DesktopCreateOptions options=new DesktopCreateOptions();options.wait=true;options.pollIntervalMillis=10;
            CreateDesktopsResponse created=get(admin.create(request(),options,context));assertTrue(created.ready);assertEquals(Collections.singletonList("ecd-a"),created.desktopIds);
            reply("{\"AuthModel\":{\"AuthCode\":\"one-use\"},\"RequestId\":\"auth-r\"}");
            GetAuthCodeParams auth=new GetAuthCodeParams();auth.endUserId="alice";
            String code=get(admin.getAuthCode(auth,context)).authCode;
            for(int i=0;i<4;i++){
                Map<String,String> p=params(server.takeRequest());String signature=p.remove("Signature");assertEquals(HttpRpc.sign(p,"fixture-sk"),signature);assertEquals("fixture-ak",p.get("AccessKeyId"));assertFalse(p.containsKey("LoginToken"));
                if(i==0){assertEquals("EndUserId.1",p.containsKey("EndUserId.1")?"EndUserId.1":"missing");assertEquals("false",p.get("AutoPay"));}
                if(i==3)assertEquals("LoginToken",p.get("TokenType"));
            }
            reply("{\"StsTokenModel\":{\"SessionId\":\"s\",\"EndUserId\":\"alice\",\"LoginToken\":\"login\"}}");reply("{\"LoginToken\":\"renewed\"}");
            reply("{\"TokenInfo\":{\"Token\":\"im\",\"ImUserId\":\"alice\",\"ImApiEndpoint\":\"https://im.invalid\",\"ImWssEndpoint\":\"wss://im.invalid\"}}");
            try(WuyingClient user=new WuyingClient(ClientOptions.builder().authCode(code).build(),config(),environment())){
                assertEquals("alice",get(user.getIMCredentials(context)).imUserId);admin.close();assertNotNull(user.buildAgentManager(context));
            }
        }
    }
    @Test void modesAndInvalidOptionsFailBeforeIO()throws Exception{
        assertThrows(BusinessException.class,()->ClientOptions.builder().accessKey("a","s").authCode("user").build());
        assertThrows(BusinessException.class,()->ClientOptions.builder().accessKey("a"," ").build());
        try(WuyingClient admin=admin();CallContext context=CallContext.defaults()){
            assertEquals("UNSUPPORTED",assertThrows(BusinessException.class,()->admin.buildConversationManager(context)).getCode());
            DesktopCreateOptions options=new DesktopCreateOptions();options.pollIntervalMillis=0;
            assertEquals("INVALID_ARGUMENT",failure(admin.create(request(),options,context)).getCode());assertEquals(0,server.getRequestCount());
            assertEquals("UNSUPPORTED",failure(admin.getIMCredentials(context)).getCode());
        }
    }
    @Test void failedResourcesAndTimeoutNeverBecomeReady()throws Exception{
        try(WuyingClient admin=admin();CallContext context=CallContext.defaults()){
            WaitDesktopsRequest r=new WaitDesktopsRequest();r.regionId="cn-shanghai";r.desktopIds=Collections.singletonList("ecd-a");r.pollIntervalMillis=10;
            reply("{\"Desktops\":[{\"DesktopId\":\"ecd-a\",\"DesktopStatus\":\"Error\"}]}");
            assertEquals("BUSINESS_REJECTED",failure(admin.wait(r,context)).getCode());
            reply("{\"Desktops\":[]}");
            try(CallContext shortWait=CallContext.withTimeout(Duration.ofMillis(80))){assertEquals("TIMEOUT",failure(admin.wait(r,shortWait)).getCode());}
            admin.close();assertEquals("CLIENT_CLOSED",failure(admin.wait(r,context)).getCode());
        }
    }
    @Test void deniedCreateMakesOneRequestAndDoesNotEchoSecrets()throws Exception{
        try(WuyingClient admin=admin();CallContext context=CallContext.defaults()){
            reply("{\"Code\":\"Denied\",\"Message\":\"fixture-sk one-use\"}");
            BusinessException error=failure(admin.create(request(),context));assertEquals("confirmed",error.getOutcome());assertFalse(error.toString().contains("fixture-sk"));assertEquals(1,server.getRequestCount());
        }
    }
    @Test void eventsWakeOtherWaitersAndLongWaitsDoNotOccupyQueryWorkers()throws Exception{
        java.util.concurrent.atomic.AtomicInteger reads=new java.util.concurrent.atomic.AtomicInteger();
        CountDownLatch first=new CountDownLatch(1);
        CountDownLatch pendingReads=new CountDownLatch(4);
        server.setDispatcher(new Dispatcher(){@Override public MockResponse dispatch(RecordedRequest request){
            try {String id=params(request).get("DesktopId.1");int n=reads.incrementAndGet();first.countDown();if(id.startsWith("pending-"))pendingReads.countDown();String status="a".equals(id)&&n>1||"ready".equals(id)?"Running":"Creating";
                return new MockResponse.Builder().body("{\"Desktops\":[{\"DesktopId\":\""+id+"\",\"DesktopStatus\":\""+status+"\"}]}").build();
            }catch(Exception e){return new MockResponse.Builder().code(500).build();}
        }});
        try(WuyingClient admin=admin();CallContext context=CallContext.withTimeout(Duration.ofSeconds(3))){
            WaitDesktopsRequest a=new WaitDesktopsRequest();a.regionId="cn-shanghai";a.desktopIds=Collections.singletonList("a");a.pollIntervalMillis=60000;
            CompletionStage<WaitDesktopsResponse> initial=admin.wait(a,context);assertTrue(first.await(1,TimeUnit.SECONDS));
            assertTrue(get(admin.wait(a,context)).ready);assertTrue(get(initial).ready);
            List<CallContext> waits=new ArrayList<>();
            try {
                for(int i=0;i<4;i++) {CallContext pending=CallContext.withTimeout(Duration.ofSeconds(3));waits.add(pending);WaitDesktopsRequest r=new WaitDesktopsRequest();r.regionId="cn-shanghai";r.desktopIds=Collections.singletonList("pending-"+i);r.pollIntervalMillis=60000;admin.wait(r,pending);}
                assertTrue(pendingReads.await(1,TimeUnit.SECONDS));
                WaitDesktopsRequest ready=new WaitDesktopsRequest();ready.regionId="cn-shanghai";ready.desktopIds=Collections.singletonList("ready");assertTrue(get(admin.wait(ready,context)).ready);
            }finally{for(CallContext wait:waits)wait.close();}
        }
    }
    @Test void oneResponseIsAtomicAndOrderOnlyAndGatewayTimeoutKeepTheirMeaning()throws Exception{
        try(WuyingClient admin=admin();CallContext context=CallContext.withTimeout(Duration.ofSeconds(3))){
            reply("{\"Desktops\":[{\"DesktopId\":\"a\",\"DesktopStatus\":\"Running\"},{\"DesktopId\":\"b\",\"DesktopStatus\":\"Creating\"}]}");
            reply("{\"Desktops\":[{\"DesktopId\":\"b\",\"DesktopStatus\":\"Running\"},{\"DesktopId\":\"a\",\"DesktopStatus\":\"Error\"}]}");
            WaitDesktopsRequest r=new WaitDesktopsRequest();r.regionId="cn-shanghai";r.desktopIds=Arrays.asList("a","b");r.pollIntervalMillis=10;
            assertEquals("BUSINESS_REJECTED",failure(admin.wait(r,context)).getCode());
            reply("{\"OrderId\":\"order\",\"RequestId\":\"r\"}");CreateDesktopsResponse order=get(admin.create(request(),context));assertEquals("order",order.orderId);assertTrue(order.desktopIds.isEmpty());
            server.enqueue(new MockResponse.Builder().code(504).body("{\"Code\":\"GatewayTimeout\"}").build());
            assertEquals("unknown",failure(admin.create(request(),context)).getOutcome());assertEquals(4,server.getRequestCount());
        }
    }
}
