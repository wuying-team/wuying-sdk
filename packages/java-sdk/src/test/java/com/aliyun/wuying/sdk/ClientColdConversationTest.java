package com.aliyun.wuying.sdk;
import static org.junit.jupiter.api.Assertions.*;
import static com.aliyun.wuying.sdk.internal.business.Values.*;
import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.manager.ConversationManager;
import com.aliyun.wuying.sdk.model.*;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
class ClientColdConversationTest {
 @TempDir Path temp;
 @Test void readsExistingNonPreloadedHistoryAndReusesTheBinding() throws Exception {
  try (ClientFakeIT.Peer peer=new ClientFakeIT.Peer()) {
   peer.conversation="cold";
   peer.row("conversation","cold",object("op","upsert","conversation_id","cold","conversation_role","primary","name","Existing cold history","agent_id","agent","created_at",1,"updated_at",1));
   SdkConfig config=SdkConfig.builder().appStreamEndpoint(peer.server.url("/").toString()).dataPath(temp.resolve("cold.db")).readyGroupLimit(1).build();
   ClientOptions options=ClientOptions.builder().loginToken("seed-secret").sessionId("s").endUserId("end-user").build();
   try(WuyingClient client=new WuyingClient(options,config,peer.environment()); CallContext ctx=CallContext.defaults()) {
    ConversationManager manager=client.buildConversationManager(ctx);
    ConversationRef ref=new ConversationRef();ref.runtimeId="runtime";ref.conversationId="cold";
    assertEquals(0,peer.historyReads.get());
    assertEquals("Existing cold history",ClientFakeIT.get(manager.getConversation(ref,ctx)).data.name);
    int reads=peer.historyReads.get();assertTrue(reads>0);
    assertEquals("Existing cold history",ClientFakeIT.get(manager.getConversation(ref,ctx)).data.name);
    assertEquals(reads,peer.historyReads.get());
   }
  }
 }
 @Test void sendsToExistingColdConversationWithoutAReadOrPrivateSync() throws Exception {
  try(ClientFakeIT.Peer peer=new ClientFakeIT.Peer()) {
   peer.conversation="cold";
   peer.row("conversation","cold",object("op","upsert","conversation_id","cold","conversation_role","primary","name","Existing","agent_id","agent","created_at",1,"updated_at",1));
   SdkConfig config=SdkConfig.builder().appStreamEndpoint(peer.server.url("/").toString()).dataPath(temp.resolve("send.db")).readyGroupLimit(1).build();
   ClientOptions options=ClientOptions.builder().loginToken("seed-secret").sessionId("s").endUserId("end-user").build();
   try(WuyingClient client=new WuyingClient(options,config,peer.environment()); CallContext ctx=CallContext.defaults()) {
    ConversationManager manager=client.buildConversationManager(ctx);SendRequest request=new SendRequest();request.runtimeId="runtime";request.conversationId="cold";request.text="Hello";
    assertEquals(0,peer.historyReads.get());
    assertNotNull(ClientFakeIT.get(manager.sendMessage(request,ctx)));assertTrue(peer.historyReads.get()>0);assertEquals(1,peer.sends.get());
   }
  }
 }
}
