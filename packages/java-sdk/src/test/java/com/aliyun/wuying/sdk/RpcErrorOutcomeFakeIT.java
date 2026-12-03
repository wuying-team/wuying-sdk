package com.aliyun.wuying.sdk;

import static com.aliyun.wuying.sdk.ClientFakeIT.get;
import static com.aliyun.wuying.sdk.internal.business.Values.*;
import static org.junit.jupiter.api.Assertions.*;
import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.manager.ConversationManager;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.nio.file.Path;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.atomic.*;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Actual public Client/Manager over normal trusted localhost TLS/WSS; no cloud. */
class RpcErrorOutcomeFakeIT {
 @TempDir Path temp;
 WuyingClient client(ClientFakeIT.Peer peer,String name){return new WuyingClient(ClientOptions.builder().loginToken("synthetic-login").sessionId("synthetic-session").endUserId("synthetic-user").build(),SdkConfig.builder().appStreamEndpoint(peer.server.url("/").toString()).dataPath(temp.resolve(name+".db")).build(),peer.environment());}
 CreateRequest request(){CreateRequest r=new CreateRequest();r.runtimeId="runtime";r.mode="single";r.agentId="agent";r.name="Original";return r;}
 BusinessException rejected(ConversationManager manager,CreateRequest r,MutationOptions options,CallContext ctx)throws Exception{return BusinessService.unwrap(assertThrows(ExecutionException.class,()->get(manager.createConversation(r,options,ctx))));}
 @Test void internalTimeoutKeepsOriginalPendingAndRecoversOnlyOriginalRequest()throws Exception{ exercise(-32603,"timeout","TIMEOUT"); }
 @Test void internalErrorKeepsOriginalPendingAndRecoversOnlyOriginalRequest()throws Exception{ exercise(-32603,"internal_error","OUTCOME_UNKNOWN"); }
 @Test void serverTimeoutKeepsOriginalPendingAndRecoversOnlyOriginalRequest()throws Exception{ exercise(-32005,"","TIMEOUT"); }
 @Test void internalNumericCodeOverridesConflictingDetailConservatively()throws Exception{exercise(-32603,"conflict","OUTCOME_UNKNOWN");}
 @Test void explicitConflictRemainsConfirmed()throws Exception{known(-32000,"conflict","CONFLICT");}
 @Test void explicitInvalidParamRemainsConfirmed()throws Exception{known(-32602,"invalid_param","INVALID_ARGUMENT");}

 void known(int numeric,String remote,String expected)throws Exception {
  try(ClientFakeIT.Peer peer=new ClientFakeIT.Peer();WuyingClient c=client(peer,"known-"+expected);CallContext ctx=CallContext.defaults()){
   AtomicInteger writes=new AtomicInteger();peer.controlHandler=(socket,frame)->{JsonNode rpc=frame.path("data").path("payload");if(!text(rpc,"method").equals("gateway.newSession"))return false;writes.incrementAndGet();peer.controlResponse(socket,frame,object("jsonrpc","2.0","id",text(rpc,"id"),"result",null,"error",object("code",numeric,"message","timeout INTERNAL_ERROR must not change explicit rejection","data",object("code",remote))),null);return true;};
   MutationOptions options=new MutationOptions();options.mutationId="known-once";BusinessException e=rejected(c.buildConversationManager(ctx),request(),options,ctx);assertEquals(expected,e.getCode());assertEquals("confirmed",e.getOutcome());assertEquals(1,writes.get());assertNull(peer.failure.get());
  }
 }
 void exercise(int numeric,String remote,String expectedCode)throws Exception{
  try(ClientFakeIT.Peer peer=new ClientFakeIT.Peer();CallContext ctx=CallContext.defaults()){
   AtomicInteger writes=new AtomicInteger();AtomicReference<String> original=new AtomicReference<>(),conversation=new AtomicReference<>();
   peer.controlHandler=(socket,frame)->{JsonNode rpc=frame.path("data").path("payload");if(!text(rpc,"method").equals("gateway.newSession"))return false;writes.incrementAndGet();original.set(text(frame,"requestId"));conversation.set(text(rpc.path("params"),"conversationId"));ObjectNode error=object("code",numeric,"message","synthetic private details");if(!remote.isEmpty())error.set("data",object("code",remote));ObjectNode response=object("version",1,"type","response","requestId",original.get(),"deliveryId","delivery-"+original.get(),"groupId","relay-group","senderUserId","machine","status","completed","persisted",false,"data",object("jsonrpc","2.0","id",text(rpc,"id"),"result",null,"error",error));peer.rpcResults.put(original.get(),response.deepCopy());peer.sendRelay(socket,response);return true;};
   CommandReceiptRef receipt=new CommandReceiptRef();receipt.runtimeId="runtime";receipt.clientCommandId="original-mutation";MutationOptions options=new MutationOptions();options.mutationId=receipt.clientCommandId;
   try(WuyingClient c=client(peer,"state")){
    ConversationManager manager=c.buildConversationManager(ctx);BusinessException e=rejected(manager,request(),options,ctx);assertEquals(expectedCode,e.getCode());assertEquals("unknown",e.getOutcome());assertEquals(1,writes.get());assertNotNull(original.get());
    assertEquals("unknown",get(manager.getCommandReceipt(receipt,ctx)).data.state,"Completed internal error cannot finalize original pending mutation");assertEquals("unknown",rejected(manager,request(),options,ctx).getOutcome());assertEquals(1,writes.get());
   }
   // Original database and actual public Client are reopened; original error is read only.
   try(WuyingClient c=client(peer,"state")){
    ConversationManager manager=c.buildConversationManager(ctx);assertEquals("unknown",get(manager.getCommandReceipt(receipt,ctx)).data.state);assertEquals(1,writes.get());
    ObjectNode response=(ObjectNode)peer.rpcResults.get(original.get()).deepCopy();response.set("data",object("jsonrpc","2.0","id",original.get(),"result",object("conversation",object("id",conversation.get()),"members",Json.array())));peer.rpcResults.put(original.get(),response);
    assertEquals("succeeded",get(manager.getCommandReceipt(receipt,ctx)).data.state);assertEquals(conversation.get(),get(manager.createConversation(request(),options,ctx)).conversationId);assertEquals(1,writes.get());
   }
   assertNull(peer.failure.get());
  }
 }
}
