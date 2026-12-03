package com.aliyun.wuying.sdk;

import static org.junit.jupiter.api.Assertions.*;
import static com.aliyun.wuying.sdk.internal.business.Values.*;
import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.manager.AgentManager;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import java.lang.reflect.*;
import java.nio.file.Path;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

/** Local TLS transport + real SDK timers/Target lifecycle; never a cloud test. */
class RuntimeSessionLeaseFakeIT {
    @TempDir Path temp;
    static Object field(Object owner,String name)throws Exception{Field f=owner.getClass().getDeclaredField(name);f.setAccessible(true);return f.get(owner);}
    static Object invoke(Object owner,String name,Class<?>[]types,Object...args)throws Exception{Method m=owner.getClass().getDeclaredMethod(name,types);m.setAccessible(true);return m.invoke(owner,args);}
    interface Condition {boolean test()throws Exception;}
    static void until(Condition condition,long millis)throws Exception{long end=System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(millis);while(!condition.test()){assertTrue(System.nanoTime()<end,"bounded observation did not converge");Thread.sleep(10);}}
    final class Fixture implements AutoCloseable {
        final ClientFakeIT.Peer peer=new ClientFakeIT.Peer();
        final WuyingClient client;
        final BusinessService service;
        final AgentManager agents;
        final AgentRef ref=new AgentRef();
        final ModelCatalogQuery query=new ModelCatalogQuery();
        Fixture(Logger logger)throws Exception{
            peer.rpcHandlers.put("gateway.listAgentModels",p->object("models",Collections.singletonList(object("id","synthetic/model","name","Synthetic","default",true))));
            SdkConfig cfg=SdkConfig.builder().appStreamEndpoint(peer.server.url("/").toString()).dataPath(temp.resolve(UUID.randomUUID()+".db")).readinessMode("scoped").logger(logger).build();
            client=new WuyingClient(ClientOptions.builder().loginToken("PRIVATE_LOGIN_SENTINEL").sessionId("PRIVATE_SESSION_SENTINEL").endUserId("end-user").build(),cfg,peer.environment());
            service=(BusinessService)field(client,"service");
            try(CallContext ctx=CallContext.withTimeout(Duration.ofSeconds(15))){agents=client.buildAgentManager(ctx);ref.runtimeId="runtime";ref.agentId="agent";ClientFakeIT.get(agents.listAgents(ref,ctx));}
            query.runtimeId="runtime";query.agentId="agent";query.consistency="refresh";
        }
        BusinessService.Target target(){return service.knownTarget("runtime");}
        void tick()throws Exception{invoke(service,"heartbeat",new Class<?>[]{});}
        void ping(BusinessService.Target target)throws Exception{invoke(service,"pingRuntime",new Class<?>[]{BusinessService.Target.class},target);}
        void refresh()throws Exception{try(CallContext ctx=CallContext.withTimeout(Duration.ofSeconds(10))){assertEquals("synthetic/model",ClientFakeIT.get(agents.getAgentModelCatalog(query,ctx)).data.models.get(0).modelId);}}
        @Override public void close()throws Exception{client.close();peer.close();assertNull(peer.failure.get());assertEquals(0,peer.sends.get());}
    }
    @Test void actualTimerKeepsOriginalRuntimeSessionAliveAcrossTheGateway45SecondLease()throws Exception{
        try(Fixture f=new Fixture(Logger.quiet())){
            AtomicLong last=new AtomicLong(System.nanoTime());AtomicInteger rejected=new AtomicInteger();String session=f.target().session;
            f.peer.controlHandler=(socket,frame)->{
                JsonNode data=frame.path("data");String op=text(data,"op");
                if (!text(data,"sessionId").equals(session)) return false;
                long now=System.nanoTime();
                if(!op.equals("open")&&now-last.get()>TimeUnit.SECONDS.toNanos(45)){
                    rejected.incrementAndGet();f.peer.controlResponse(socket,frame,null,"REMOTE_ERROR");return true;
                }
                last.set(now);return false;
            };
            // No public business operation runs while the real SDK's 15s timer renews the lease.
            Thread.sleep(46000);
            f.refresh();assertEquals(0,rejected.get());assertTrue(f.peer.runtimePings.get()>=2);
            for(JsonNode request:f.peer.relayRequests)if(text(request.path("data"),"op").equals("ping")){
                assertEquals(session,text(request.path("data"),"sessionId"));assertEquals(0,request.path("data").path("payload").size());
            }
        }
    }
    @Test void actualHeartbeatTicksAreSingleFlightAndNoBusinessWriteIsIssued()throws Exception{
        try(Fixture f=new Fixture(Logger.quiet())){
            CountDownLatch entered=new CountDownLatch(1);AtomicReference<JsonNode> pending=new AtomicReference<>();
            f.peer.controlHandler=(socket,frame)->{if(!text(frame.path("data"),"op").equals("ping"))return false;pending.set(frame.deepCopy());entered.countDown();return true;};
            int before=f.peer.relayRequests.size();f.tick();assertTrue(entered.await(3,TimeUnit.SECONDS));f.tick();Thread.sleep(50);
            assertEquals(before+1,f.peer.relayRequests.size());f.peer.controlResponse(f.peer.relaySocket,pending.get(),object("alive",true),null);
            until(()->((Map<?,?>)field(f.service,"pendingHeartbeats")).isEmpty(),3000);
            assertEquals(0,f.peer.sends.get());
        }
    }
    @Test void onlyConfirmedRemoteRejectionRetiresExactOriginalTarget()throws Exception{
        try(Fixture f=new Fixture(Logger.quiet())){
            BusinessService.Target original=f.target();
            f.peer.controlHandler=(socket,frame)->{if(!text(frame.path("data"),"op").equals("ping"))return false;f.peer.controlResponse(socket,frame,null,"REMOTE_ERROR");return true;};
            f.ping(original);assertNull(f.target());assertEquals(0,f.peer.sends.get());
            f.peer.controlHandler=null;f.refresh();assertNotNull(f.target());assertNotSame(original,f.target());
            assertEquals(1,f.peer.relayRequests.stream().filter(r->text(r.path("data"),"op").equals("rpc")&&text(r.path("data").path("payload"),"method").equals("gateway.listAgentModels")).count());
        }
    }
    @Test void uncertainWaitDoesNotRetireOriginalOwnerOrReplay()throws Exception{
        try(Fixture f=new Fixture(Logger.quiet())){
            BusinessService.Target original=f.target();
            f.peer.controlHandler=(socket,frame)->{if(!text(frame.path("data"),"op").equals("ping"))return false;f.peer.controlResponse(socket,frame,null,"REQUEST_IN_PROGRESS");return true;};
            int before=f.peer.relayRequests.size();f.ping(original);assertSame(original,f.target());assertEquals(before+1,f.peer.relayRequests.size());
        }
    }
    @Test void oldInFlightPingCannotRetireReplacementOrCrossConnectionGeneration()throws Exception{
        try(Fixture f=new Fixture(Logger.quiet())){
            BusinessService.Target original=f.target();CountDownLatch entered=new CountDownLatch(1);AtomicReference<JsonNode> pending=new AtomicReference<>();
            f.peer.controlHandler=(socket,frame)->{if(!text(frame.path("data"),"op").equals("ping"))return false;pending.set(frame.deepCopy());entered.countDown();return true;};
            CompletableFuture<Void> ping=CompletableFuture.runAsync(()->{try{f.ping(original);}catch(Exception e){throw new CompletionException(e);}});
            assertTrue(entered.await(3,TimeUnit.SECONDS));
            @SuppressWarnings("unchecked") Map<String,BusinessService.Target> targets=(Map<String,BusinessService.Target>)field(f.service,"targets");assertTrue(targets.remove("runtime",original));
            f.refresh();BusinessService.Target replacement=f.target();assertNotSame(original,replacement);
            f.peer.controlResponse(f.peer.relaySocket,pending.get(),null,"REMOTE_ERROR");ping.get(3,TimeUnit.SECONDS);assertSame(replacement,f.target());
            // An old target cannot send even a new read after its owner identity changed.
            int before=f.peer.relayRequests.size();f.ping(original);assertEquals(before,f.peer.relayRequests.size());
        }
    }
    @Test void reconnectedControlGenerationCannotReuseOrPingTheOldTarget()throws Exception{
        try(Fixture f=new Fixture(Logger.quiet())){
            BusinessService.Target original=f.target();int hellos=f.peer.relayHellos.get();assertTrue(f.peer.relaySocket.close(1001,"synthetic-reconnect"));
            until(()->f.peer.relayHellos.get()>hellos,10000);
            until(()->f.service.messaging(CallContext.defaults()).controlGeneration()!=0
                    &&f.service.messaging(CallContext.defaults()).controlGeneration()!=original.controlGeneration,10000);
            int before=f.peer.relayRequests.size();f.ping(original);f.tick();Thread.sleep(30);assertEquals(before,f.peer.relayRequests.size());
            f.refresh();assertNotSame(original,f.target());assertNotEquals(original.controlGeneration,f.target().controlGeneration);
        }
    }
    @Test void generationChangeBetweenTargetCheckAndAdmissionCannotDispatchOldSession()throws Exception{
        try(Fixture f=new Fixture(Logger.quiet())){
            BusinessService.Target original=f.target();assertTrue(f.service.current(original));
            int hellos=f.peer.relayHellos.get();assertTrue(f.peer.relaySocket.close(1001,"synthetic-admission-race"));
            until(()->f.peer.relayHellos.get()>hellos,10000);
            try(CallContext ctx=CallContext.withTimeout(Duration.ofSeconds(5))){
                com.aliyun.wuying.sdk.internal.transport.Messaging messages=f.service.messaging(ctx);
                until(()->messages.controlGeneration()!=0&&messages.controlGeneration()!=original.controlGeneration,10000);
                int before=f.peer.relayRequests.size();
                // Exact lower-boundary interleaving after pingRuntime's earlier Target check.
                BusinessException failure=assertThrows(BusinessException.class,()->messages.relayRequest(ctx,original.machine,
                        object("protocol","gateway.cascade.relay.v1","sessionId",original.session,"op","ping","payload",object()),
                        UUID.randomUUID().toString(),original.controlGeneration));
                assertEquals("CONNECTION_LOST",failure.getCode());assertEquals("not_started",failure.getOutcome());
                assertEquals(before,f.peer.relayRequests.size());assertEquals(0,f.peer.sends.get());
            }
        }
    }
    @Test void closeStopsHeartbeatAndDiagnosticsAreBoundedAndLoggerIsolated()throws Exception{
        List<Map<?,?>> logs=new ArrayList<>();Logger logger=new Logger(){public void info(String m,Object...v){}public void debug(String m,Object...v){}public void error(String m,Object...v){}public void warn(String m,Object...v){assertEquals("mindcenter.runtime_heartbeat",m);logs.add((Map<?,?>)v[0]);throw new IllegalStateException("PRIVATE_ERROR_BODY_SENTINEL");}};
        try(Fixture f=new Fixture(logger)){
            BusinessService.Target original=f.target();
            for(int n=0;n<130;n++)invoke(f.service,"heartbeatDiagnostic",new Class<?>[]{BusinessService.Target.class,String.class,String.class,String.class},original,"PRIVATE_REMOTE_BODY_SENTINEL","retain","");
            assertEquals(120,logs.size());assertFalse(logs.toString().contains("PRIVATE_"));assertFalse(logs.toString().contains(original.session));
            f.client.close();int before=f.peer.relayRequests.size();f.tick();f.ping(original);Thread.sleep(30);assertEquals(before,f.peer.relayRequests.size());
            assertTrue(((ExecutorService)field(f.service,"runtimeHeartbeats")).isShutdown());
        }
    }
}
