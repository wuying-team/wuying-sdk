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
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.*;
import static org.junit.jupiter.api.Assertions.*;

class DesktopOperationsTest {
    @TempDir Path directory;
    private MockWebServer server;
    private HandshakeCertificates trust;
    @BeforeEach void start()throws Exception{
        HeldCertificate cert=new HeldCertificate.Builder().addSubjectAlternativeName("localhost").build();
        trust=new HandshakeCertificates.Builder().addTrustedCertificate(cert.certificate()).build();
        server=new MockWebServer();server.setProtocols(Collections.singletonList(Protocol.HTTP_1_1));
        server.useHttps(new HandshakeCertificates.Builder().heldCertificate(cert).build().sslSocketFactory());server.start();
    }
    @AfterEach void stop(){server.close();}
    private WuyingClient client(boolean admin){
        ClientOptions options=admin?ClientOptions.builder().accessKey("fixture-ak","fixture-sk").build():ClientOptions.builder().loginToken("fixture-login").sessionId("fixture-session").endUserId("user").loginRegionId("login-region").build();
        SdkConfig config=SdkConfig.builder().salesEndpoint(server.url("/").toString()).dataPath(directory.resolve("user.db")).build();
        return new WuyingClient(options,config,new ClientEnvironment(){@Override public HttpRpc http(SdkConfig c,Lifetime life){return HttpTestFactory.trusted(trust,life);}});
    }
    private static DesktopOperationRequest request(){DesktopOperationRequest r=new DesktopOperationRequest();r.regionId="cn-hangzhou";r.desktopIds=Arrays.asList("a","b");return r;}
    private void reply(String json){server.enqueue(new MockResponse.Builder().body(json).build());}
    private static <T>T get(CompletionStage<T> value)throws Exception{return value.toCompletableFuture().get(5,TimeUnit.SECONDS);}
    private static BusinessException failure(CompletionStage<?> stage){return BusinessService.unwrap(assertThrows(ExecutionException.class,()->stage.toCompletableFuture().get(5,TimeUnit.SECONDS)));}
    private static Map<String,String> params(RecordedRequest request)throws Exception{
        Map<String,String> result=new LinkedHashMap<>();for(String row:request.getBody().utf8().split("&")){String[] p=row.split("=",2);result.put(URLDecoder.decode(p[0],"UTF-8"),URLDecoder.decode(p[1],"UTF-8"));}return result;
    }
    @Test void twoModesUseTheirProtocolAndKeepPartialResetResults()throws Exception{
        for(boolean admin:new boolean[]{false,true})try(WuyingClient client=client(admin);CallContext ctx=CallContext.defaults()){
            int before=server.getRequestCount();
            reply("{\"RequestId\":\"start-r\"}");DesktopOperationRequest r=request();if(!admin)r.clientToken="request-1";get(client.start(r,ctx));
            reply("{\"RequestId\":\"stop-r\"}");r=request();r.osUpdate=false;if(admin)r.stoppedMode="KeepCharging";get(client.stop(r,ctx));
            reply("{\"RequestId\":\"reboot-r\"}");get(client.reboot(request(),ctx));
            reply("{\"RequestId\":\"reset-r\",\"RebuildResults\":[{\"DesktopId\":\"a\",\"Code\":\"Success\"},{\"DesktopId\":\"b\",\"Code\":\"IncorrectDesktopStatus\",\"Message\":\"private body\"}]}");
            r=request();r.imageId="image";r.operateType="replace";DesktopOperationResponse reset=get(client.reset(r,ctx));
            assertTrue(reset.results.get(0).accepted);assertFalse(reset.results.get(1).accepted);
            if(admin){reply("{\"RequestId\":\"delete-r\"}");get(client.delete(request(),ctx));}else assertEquals("UNSUPPORTED",failure(client.delete(request(),ctx)).getCode());
            int count=admin?5:4;assertEquals(before+count,server.getRequestCount());
            Set<String> tokens=new HashSet<>();
            for(int i=0;i<count;i++){
                Map<String,String> p=params(server.takeRequest());assertEquals(admin?"2020-09-30":"2020-10-02",p.get("Version"));
                assertEquals("cn-hangzhou",p.get("RegionId"));assertEquals("a",p.get("DesktopId.1"));assertEquals("b",p.get("DesktopId.2"));assertFalse(p.containsKey("LoginRegionId"));
                if(admin){String signature=p.remove("Signature");assertEquals(HttpRpc.sign(p,"fixture-sk"),signature);assertEquals("fixture-ak",p.get("AccessKeyId"));assertFalse(p.containsKey("LoginToken"));}
                else{assertEquals("fixture-login",p.get("LoginToken"));assertEquals("fixture-session",p.get("SessionId"));assertEquals("sdk-client",p.get("ClientId"));assertFalse(p.containsKey("AccessKeyId"));assertFalse(p.containsKey("Signature"));
                    assertTrue(tokens.add(p.get("ClientToken")));if(i==0)assertEquals("request-1",p.get("ClientToken"));else assertNotNull(UUID.fromString(p.get("ClientToken")));}
                if(i==1)assertEquals("false",p.get("OsUpdate"));
            }
        }
    }
    @Test void invalidOptionsNeverWriteAndServerFailuresRemainUnknown()throws Exception{
        for(boolean admin:new boolean[]{false,true})try(WuyingClient client=client(admin);CallContext ctx=CallContext.defaults()){
            int before=server.getRequestCount();DesktopOperationRequest r=request();r.desktopIds=Collections.emptyList();assertEquals("INVALID_ARGUMENT",failure(client.start(r,ctx)).getCode());
            r=request();r.desktopIds=Arrays.asList("a","a");assertEquals("INVALID_ARGUMENT",failure(client.start(r,ctx)).getCode());
            if(!admin)assertEquals("INVALID_ARGUMENT",failure(client.reset(request(),ctx)).getCode());
            r=request();if(admin)r.clientToken="unsupported";else r.stoppedMode="KeepCharging";
            assertEquals("INVALID_ARGUMENT",failure(client.stop(r,ctx)).getCode());assertEquals(before,server.getRequestCount());
            server.enqueue(new MockResponse.Builder().code(504).body("{\"Code\":\"Timeout\",\"Message\":\"fixture-login fixture-sk\"}").build());
            BusinessException error=failure(client.start(request(),ctx));assertEquals("unknown",error.getOutcome());assertFalse(error.toString().contains("fixture-"));assertEquals(before+1,server.getRequestCount());
            client.close();assertEquals("CLIENT_CLOSED",failure(client.start(request(),ctx)).getCode());
        }
    }
    @Test void resetReceiptCannotDropOrDuplicateTargets()throws Exception{
        for(boolean admin:new boolean[]{false,true})try(WuyingClient client=client(admin);CallContext ctx=CallContext.defaults()){
            reply("{\"RequestId\":\"r\",\"RebuildResults\":[{\"DesktopId\":\"a\",\"Code\":\"Success\"}]}");
            DesktopOperationRequest r=request();r.imageId="image";assertEquals("PROTOCOL_ERROR",failure(client.reset(r,ctx)).getCode());
        }
    }
    @Test void onlyAdministratorResetCanOmitTheImage()throws Exception{
        for(boolean admin:new boolean[]{false,true})try(WuyingClient client=client(admin);CallContext ctx=CallContext.defaults()){
            int before=server.getRequestCount();
            for(String image:Arrays.asList("","   ")){
                DesktopOperationRequest r=request();r.imageId=image;
                assertEquals("INVALID_ARGUMENT",failure(client.reset(r,ctx)).getCode());
            }
            if(admin){
                reply("{\"RequestId\":\"r\",\"RebuildResults\":[{\"DesktopId\":\"a\",\"Code\":\"Success\"},{\"DesktopId\":\"b\",\"Code\":\"Success\"}]}");
                assertTrue(get(client.reset(request(),ctx)).results.get(0).accepted);
                assertEquals(before+1,server.getRequestCount());
                Map<String,String> p=params(server.takeRequest());
                assertEquals("RebuildDesktops",p.get("Action"));assertFalse(p.containsKey("ImageId"));assertFalse(p.containsKey("OperateType"));
            }else{
                assertEquals("INVALID_ARGUMENT",failure(client.reset(request(),ctx)).getCode());assertEquals(before,server.getRequestCount());
            }
        }
    }
    @Test void inFlightWritesCancelWithoutClaimingTheyWereUndone()throws Exception{
        for(boolean admin:new boolean[]{false,true})for(boolean close:new boolean[]{false,true}){
            try(WuyingClient client=client(admin);CallContext ctx=CallContext.defaults()){
                server.enqueue(new MockResponse.Builder().headersDelay(1,TimeUnit.SECONDS).body("{\"RequestId\":\"late\"}").build());
                CompletionStage<DesktopOperationResponse> pending=client.start(request(),ctx);
                assertNotNull(server.takeRequest(5,TimeUnit.SECONDS));
                if(close)client.close();else ctx.cancel();
                BusinessException error=failure(pending);
                assertEquals("unknown",error.getOutcome());
                assertEquals(close?"CLIENT_CLOSED":"CANCELLED",error.getCode());
            }
        }
    }
    @Test void resetRecognizesOnlyTheTwoExplicitNativeSuccessLiterals()throws Exception{
        for(boolean admin:new boolean[]{false,true})for(String code:Arrays.asList("Success","success"))try(WuyingClient client=client(admin);CallContext ctx=CallContext.defaults()){
            int before=server.getRequestCount();
            reply("{\"RequestId\":\"reset-original\",\"RebuildResults\":[{\"DesktopId\":\"a\",\"Code\":\""+code+"\"},{\"DesktopId\":\"b\",\"Code\":\""+code+"\"}]}");
            DesktopOperationRequest r=request();r.imageId="image";DesktopOperationResponse response=get(client.reset(r,ctx));
            assertTrue(response.results.get(0).accepted,"both explicitly supported native code values are accepted");assertTrue(response.results.get(1).accepted);assertEquals(code,response.results.get(0).code);assertEquals("reset-original",response.requestId);assertEquals(before+1,server.getRequestCount());
            Map<String,String> wire=params(server.takeRequest());assertEquals("RebuildDesktops",wire.get("Action"));assertEquals("a",wire.get("DesktopId.1"));assertEquals("b",wire.get("DesktopId.2"));
        }
    }
    @Test void resetKeepsUnknownCaseAndPartialPerDesktopRejections()throws Exception{
        for(boolean admin:new boolean[]{false,true})for(String code:Arrays.asList("SUCCESS","sUcCeSs","200","Unknown","IncorrectDesktopStatus"))try(WuyingClient client=client(admin);CallContext ctx=CallContext.defaults()){
            reply("{\"RequestId\":\"partial-original\",\"RebuildResults\":[{\"DesktopId\":\"a\",\"Code\":\"success\"},{\"DesktopId\":\"b\",\"Code\":\""+code+"\"}]}");
            DesktopOperationRequest r=request();r.imageId="image";DesktopOperationResponse response=get(client.reset(r,ctx));assertTrue(response.results.get(0).accepted);assertFalse(response.results.get(1).accepted);assertEquals(code,response.results.get(1).code);assertEquals("b",response.results.get(1).desktopId);
        }
    }
    @Test void resetMissingNullEmptyAndWhitespaceCodeRemainUnknownProtocolFailures()throws Exception{
        for(boolean admin:new boolean[]{false,true})for(String member:Arrays.asList(""," ,\"Code\":null",",\"Code\":\"\"",",\"Code\":\"   \""))try(WuyingClient client=client(admin);CallContext ctx=CallContext.defaults()){
            reply("{\"RequestId\":\"invalid-code\",\"RebuildResults\":[{\"DesktopId\":\"a\",\"Code\":\"success\"},{\"DesktopId\":\"b\""+member+"}]}");
            DesktopOperationRequest r=request();r.imageId="image";BusinessException error=failure(client.reset(r,ctx));assertEquals("PROTOCOL_ERROR",error.getCode());assertEquals("unknown",error.getOutcome());
        }
    }

}
