package com.aliyun.wuying.sdk.internal.business;
import static com.aliyun.wuying.sdk.internal.business.Values.*;
import static org.junit.jupiter.api.Assertions.*;
import com.aliyun.wuying.sdk.*;
import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.*;
import com.aliyun.wuying.sdk.internal.http.*;
import com.aliyun.wuying.sdk.internal.protocol.*;
import com.aliyun.wuying.sdk.internal.store.*;
import com.aliyun.wuying.sdk.internal.transport.*;
import com.aliyun.wuying.sdk.manager.ConversationManager;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.*;
import java.net.Socket;
import java.lang.reflect.*;
import java.math.BigInteger;
import java.nio.file.Path;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
/** Actual Messaging.inbound -> StreamReceiver -> installed business Handler -> public API.
 * Reflection supplies synthetic already-authenticated transport state, never business rows.
 * No network: no link starts, HTTP interceptor and dialer refuse all I/O. */
class ExecutionActivityStreamIngressTest {
 @TempDir Path temp;
 static Object get(Object o,String key)throws Exception{Field f=o.getClass().getDeclaredField(key);f.setAccessible(true);return f.get(o);}
 static void set(Object o,String key,Object value)throws Exception{Field f=o.getClass().getDeclaredField(key);f.setAccessible(true);f.set(o,value);}
 static Object invoke(Object o,String key,Class<?>[] types,Object...values)throws Exception{Method m=o.getClass().getDeclaredMethod(key,types);m.setAccessible(true);return m.invoke(o,values);}
 static <T> T await(CompletionStage<T> future)throws Exception{return future.toCompletableFuture().get(3,TimeUnit.SECONDS);}
 final class Fixture implements AutoCloseable {
  final CallContext ctx=CallContext.withTimeout(Duration.ofSeconds(15));final WuyingClient client;final BusinessService service;final Messaging messaging;final MessageState state;final ConversationManager manager;final ConversationRef ref=new ConversationRef();final Object receiver;final Messaging.Handler handler;final List<BusinessException> errors=new CopyOnWriteArrayList<>();
  @SuppressWarnings("unchecked") Fixture()throws Exception{
   SdkConfig config=SdkConfig.builder().streamingEnabled(true).readinessMode("scoped").dataPath(temp.resolve(UUID.randomUUID()+".db")).build();
   Constructor<WuyingClient> cc=WuyingClient.class.getDeclaredConstructor(ClientOptions.class,SdkConfig.class,ClientEnvironment.class);cc.setAccessible(true);client=cc.newInstance(ClientOptions.builder().loginToken("synthetic").sessionId("synthetic").endUserId("synthetic").build(),config,new ClientEnvironment(){public HttpRpc http(SdkConfig c,Lifetime l){return OfflineHttpFactory.create(l);}public FrameLink.Dialer dialer(){return (u,m,c)->{throw new AssertionError("Unexpected socket in offline fixture");};}});
   service=(BusinessService)get(client,"service");manager=client.buildConversationManager(ctx);ref.runtimeId="runtime";ref.conversationId="root";
   Class<?> type=Class.forName(BusinessService.class.getName()+"$1");Constructor<?> ctor=type.getDeclaredConstructor(BusinessService.class);ctor.setAccessible(true);handler=(Messaging.Handler)ctor.newInstance(service);
   messaging=new Messaging(config,c->{throw new AssertionError("Unexpected auth transport");},service.database,service.life,handler,(u,m,c)->{throw new AssertionError("Unexpected socket");});
   state=new MessageState(service.database,"synthetic-account");set(messaging,"state",state);set(service,"messaging",messaging);
   FrameLink group=link(false),relay=link(true);set(messaging,"groupLink",group);set(messaging,"relayLink",relay);set(messaging,"relayGeneration",1L);set(messaging,"relayEpoch","synthetic-epoch");set(messaging,"ready",true);set(messaging,"everVerified",true);set(messaging,"discoveryComplete",true);set(messaging,"groupStatus","ready");
   BusinessService.Target target=new BusinessService.Target("runtime","machine","123","Synthetic","installation","session",Json.array(),1L);((Map<String,BusinessService.Target>)get(service,"targets")).put("runtime",target);set(service,"directory",Collections.singletonMap("runtime",target));set(service,"directoryAt",System.nanoTime());
   ObjectNode meta=object("groupId","agv_root","conversationId","root","conversationIdIm","agc_root","controllerUserId","machine","membershipGeneration",1,"status","ready","joinedAfterSeq","0","persistedSeq","0");state.cache(ctx,meta,()->true);state.status("agv_root",BigInteger.ONE,()->true,"ready",BigInteger.ZERO,"");((Set<String>)get(messaging,"verifiedGroups")).add("agv_root");((Set<String>)get(messaging,"activeGroups")).add("agv_root");((Map<String,Long>)get(messaging,"verifiedGroupConnections")).put("agv_root",1L);
   Class<?> receiverClass=Class.forName("com.aliyun.wuying.sdk.internal.transport.StreamReceiver");Constructor<?> rc=receiverClass.getDeclaredConstructors()[0];rc.setAccessible(true);Class<?> historyType=Class.forName(receiverClass.getName()+"$History");Object history=Proxy.newProxyInstance(historyType.getClassLoader(),new Class<?>[]{historyType},(p,m,a)->{throw new AssertionError("No stream replay expected");});
   receiver=rc.newInstance((Function<String,JsonNode>)state::group,(Predicate<String>)((Set<String>)get(messaging,"activeGroups"))::contains,(LongSupplier)messaging::groupConnectionGeneration,history,(BiConsumer<JsonNode,JsonNode>)(g,p)->handler.transientMessage(ctx,g,p),(Consumer<BusinessException>)errors::add);set(messaging,"streams",receiver);
  }
  FrameLink link(boolean relay)throws Exception{
   FrameLink link=new FrameLink(relay,c->{throw new AssertionError("No auth");},service.life,t->Json.object(),new FrameLink.Listener(){public void connected(long g,JsonNode w){}public void frame(long g,JsonNode f){}public void disconnected(long g){}},(u,m,c)->{throw new AssertionError("No dial");});
   Constructor<SocketConnection> socketConstructor=SocketConnection.class.getDeclaredConstructor(Socket.class,int.class);socketConstructor.setAccessible(true);Socket socket=new Socket(){public InputStream getInputStream(){return new ByteArrayInputStream(new byte[0]);}public OutputStream getOutputStream(){return new ByteArrayOutputStream();}};SocketConnection connection=socketConstructor.newInstance(socket,1048576);
   Class<?> connectionType=Class.forName(FrameLink.class.getName()+"$Connection");Constructor<?> c=connectionType.getDeclaredConstructor(FrameLink.class,long.class,SocketConnection.class);c.setAccessible(true);Object active=c.newInstance(link,1L,connection);set(active,"handshaken",true);set(link,"active",active);return link;
  }
  ObjectNode row(long sequence,String status)throws Exception{JsonNode cases=ToolActivityFixtures.read("execution-activity-tool-snapshots.json").path("cases");ObjectNode frame=cases.get(1).path("frames").get(0).deepCopy();frame.put("sequence",Long.toString(sequence));if(status==null)((ObjectNode)frame.path("body").path("content")).remove("status");else ((ObjectNode)frame.path("body").path("content")).put("status",status);return (ObjectNode)NodeParityTest.row("hub","hub_frame",Long.toString(sequence),frame);}
  void stream(ObjectNode row,long seq)throws Exception{ObjectNode packet=object("t","delivery","groupId","agv_root","deliveryClass","transient","seq",null,"messageId","transient-"+seq,"clientMessageId","transient-client-"+seq,"senderUserId","machine","stream",object("id","execution-stream","phase",seq==1?"start":"delta","seq",Long.toString(seq),"issuedAtMs",System.currentTimeMillis()),"data",object("type",Replica.OUTBOX,"machineId","machine","rootConversationId","root","row",row));AgMessageCodec.decode(Json.bytes(packet),false);invoke(messaging,"inbound",new Class<?>[]{long.class,JsonNode.class},1L,packet);}
  Page<ExecutionActivity> list()throws Exception{return await(manager.listExecutionActivity(ref,ctx));}
  public void close(){client.close();ctx.close();}
 }
 @Test void actualPublicSubscribersAndListReceiveExplicitRunningToolFromStream()throws Exception{
  try(Fixture f=new Fixture()){
   CountDownLatch empty=new CountDownLatch(1),running=new CountDownLatch(1);Subscription sub=f.manager.subscribeExecutionActivity(f.ref,new SubscriptionListener<List<ExecutionActivity>>(){public void onSnapshot(Snapshot<List<ExecutionActivity>> s){if(s.data.isEmpty())empty.countDown();for(ExecutionActivity a:s.data)if(a.kind.equals("tool")&&a.state.equals("running"))running.countDown();}public void onError(BusinessException e){f.errors.add(e);}},f.ctx);
   try{assertTrue(empty.await(2,TimeUnit.SECONDS));f.stream(f.row(1,"running"),1);assertTrue(running.await(2,TimeUnit.SECONDS),"real Messaging stream never reached public ExecutionActivity");assertEquals(1,f.list().items.size());assertEquals("functions.exec_command:0",f.list().items.get(0).toolCallId);assertTrue(f.errors.isEmpty());}finally{sub.unsubscribe();}
  }
 }
 @Test void twoOriginalObserversUnsubscribeIndependentlyAndLatestTerminalWinsWithoutPersistence()throws Exception{
  try(Fixture f=new Fixture()){
   List<String> a=new CopyOnWriteArrayList<>(),b=new CopyOnWriteArrayList<>();CountDownLatch running=new CountDownLatch(2),completed=new CountDownLatch(1);
   Function<List<String>,SubscriptionListener<List<ExecutionActivity>>> observer=events->new SubscriptionListener<List<ExecutionActivity>>(){public void onSnapshot(Snapshot<List<ExecutionActivity>> snapshot){for(ExecutionActivity item:snapshot.data){if(!item.kind.equals("tool"))continue;events.add(item.state);if(item.state.equals("running"))running.countDown();if(events==b&&item.state.equals("completed"))completed.countDown();}}public void onError(BusinessException error){f.errors.add(error);}};
   Subscription sa=f.manager.subscribeExecutionActivity(f.ref,observer.apply(a),f.ctx),sb=f.manager.subscribeExecutionActivity(f.ref,observer.apply(b),f.ctx);
   try{Map<String,JsonNode> before=f.service.database.scan(f.state.scope,"");f.stream(f.row(1,"running"),1);assertTrue(running.await(2,TimeUnit.SECONDS));assertEquals("running",f.list().items.get(0).state);sa.unsubscribe();int aCount=a.size();f.stream(f.row(2,"succeeded"),2);assertTrue(completed.await(2,TimeUnit.SECONDS));assertEquals(aCount,a.size());ExecutionActivity current=f.list().items.get(0);assertEquals("completed",current.state);assertEquals("2",current.revision);assertEquals(2,current.frameCount);assertEquals(before,f.service.database.scan(f.state.scope,""));assertTrue(f.service.database.scan("unused","").isEmpty());assertTrue(f.errors.isEmpty());}finally{sa.unsubscribe();sb.unsubscribe();}
  }
 }
 @Test void forgedSenderRootMemberAndControlGenerationCannotEnterOrSurviveThePublicView()throws Exception{
  for(String invalid:Arrays.asList("sender","root","member","control","private","turn"))try(Fixture f=new Fixture()){
   ObjectNode row=f.row(1,"running");ObjectNode packet=object("senderUserId","machine","data",object("type",Replica.OUTBOX,"machineId","machine","rootConversationId","root","row",row));JsonNode group=f.state.group("agv_root");
   if(invalid.equals("sender"))packet.put("senderUserId","foreign");if(invalid.equals("root"))((ObjectNode)packet.path("data")).put("rootConversationId","foreign");if(invalid.equals("member"))((ObjectNode)group).put("membershipGeneration",2);if(invalid.equals("private")){ObjectNode payload=(ObjectNode)Projector.payload(row);payload.put("visibility","private");row.put("Payload",new String(Json.bytes(payload),java.nio.charset.StandardCharsets.UTF_8));}if(invalid.equals("turn"))row.put("TurnID","foreign");if(invalid.equals("control"))set(f.messaging,"relayGeneration",2L);
   ((ObjectNode)packet.path("data")).set("row",row);Replica replica=(Replica)invoke(f.service,"replica",new Class<?>[]{BusinessService.Target.class,boolean.class},((Map<?,?>)get(f.service,"targets")).get("runtime"),true);assertFalse(replica.preview(group,packet),invalid);
  }
  try(Fixture f=new Fixture()){
   Replica replica=(Replica)invoke(f.service,"replica",new Class<?>[]{BusinessService.Target.class,boolean.class},f.service.knownTarget("runtime"),true);ObjectNode packet=object("senderUserId","machine","data",object("type",Replica.OUTBOX,"machineId","machine","rootConversationId","root","row",f.row(1,"running")));assertTrue(replica.preview(f.state.group("agv_root"),packet));assertEquals(1,f.list().items.size());f.state.revoke(f.ctx,"agv_root",BigInteger.ONE,()->true);assertTrue(replica.rows().isEmpty());
  }
 }
 @Test void previousControlAndInstallationCannotKeepProvisionalFactsInCurrentReplica()throws Exception{
  for(String change:Arrays.asList("control","installation"))try(Fixture f=new Fixture()){
   BusinessService.Target target=f.service.knownTarget("runtime");Replica replica=(Replica)invoke(f.service,"replica",new Class<?>[]{BusinessService.Target.class,boolean.class},target,true);assertTrue(replica.preview(f.state.group("agv_root"),object("senderUserId","machine","data",object("type",Replica.OUTBOX,"machineId","machine","rootConversationId","root","row",f.row(1,"running")))));assertEquals(1,f.list().items.size());
   if(change.equals("control")){set(f.messaging,"relayGeneration",2L);assertTrue(replica.rows().isEmpty());}
   else{BusinessService.Target replacement=new BusinessService.Target("runtime","machine","123","Synthetic","new-installation","new-session",Json.array(),1L);@SuppressWarnings("unchecked") Map<String,BusinessService.Target> targets=(Map<String,BusinessService.Target>)get(f.service,"targets");targets.put("runtime",replacement);assertThrows(BusinessException.class,replica::rows);assertTrue(f.list().items.isEmpty());}
  }
 }
 @Test void malformedOrUnknownStateIsNeverInventedAsRunningAndDurableRowRetiresTheMatchingPreview()throws Exception{
  try(Fixture f=new Fixture()){
   ObjectNode missing=f.row(1,null);f.stream(missing,1);Thread.sleep(80);assertTrue(f.list().items.isEmpty());
   ObjectNode valid=f.row(2,"running");f.stream(valid,2);Thread.sleep(80);assertEquals("running",f.list().items.get(0).state);
   ObjectNode terminal=f.row(2,"succeeded");f.handler.durable(f.ctx,f.state.group("agv_root"),object("senderUserId","machine","data",object("type",Replica.OUTBOX,"machineId","machine","rootConversationId","root","row",terminal)));ExecutionActivity result=f.list().items.get(0);assertEquals("completed",result.state);assertEquals(1,result.frameCount);assertTrue(f.service.database.scan(((Replica)invoke(f.service,"replica",new Class<?>[]{BusinessService.Target.class,boolean.class},f.service.knownTarget("runtime"),true)).scope(),"row/").size()==1);
  }
 }
 @Test void replicaPreviewBudgetAndExpiryAreBoundedWithoutWritingArchiveOrAdvancingCursors()throws Exception{
  try(Fixture f=new Fixture()){
   Replica replica=(Replica)invoke(f.service,"replica",new Class<?>[]{BusinessService.Target.class,boolean.class},f.service.knownTarget("runtime"),true);Map<String,JsonNode> before=f.service.database.scan(f.state.scope,"");
   for(int i=1;i<=300;i++){ObjectNode row=f.row(i,"running"),frame=(ObjectNode)Projector.payload(row);((ObjectNode)frame.path("body").path("content")).put("toolCallId","synthetic-tool-"+i).put("tool_call_id","synthetic-tool-"+i);row.put("Payload",new String(Json.bytes(frame),java.nio.charset.StandardCharsets.UTF_8));assertTrue(replica.preview(f.state.group("agv_root"),object("senderUserId","machine","data",object("type",Replica.OUTBOX,"machineId","machine","rootConversationId","root","row",row))));}
   assertEquals(256,replica.rows().size());assertTrue(f.service.database.scan(replica.scope(),"").isEmpty());assertEquals(before,f.service.database.scan(f.state.scope,""));
   for(Object preview:((Map<?,?>)get(replica,"previews")).values())set(preview,"at",System.nanoTime()-121000000000L);assertTrue(replica.rows().isEmpty());
  }
 }

}
