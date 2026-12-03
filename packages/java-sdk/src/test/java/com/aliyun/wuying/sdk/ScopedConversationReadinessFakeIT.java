package com.aliyun.wuying.sdk;

import static org.junit.jupiter.api.Assertions.*;
import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.internal.store.MessageState;
import com.aliyun.wuying.sdk.internal.transport.Messaging;
import com.aliyun.wuying.sdk.manager.ConversationManager;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.lang.reflect.*;
import java.math.BigInteger;
import java.nio.file.Path;
import java.time.Duration;
import java.util.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

/** Real public query + TLS group/control pipeline; synthetic owner fault injection only. */
class ScopedConversationReadinessFakeIT {
    @TempDir Path temp;
    static Object field(Object instance, String name) throws Exception {
        Field f=instance.getClass().getDeclaredField(name);f.setAccessible(true);return f.get(instance);
    }
    static Object method(Object instance,String name,Class<?>[] types,Object... args)throws Exception{
        Method m=instance.getClass().getDeclaredMethod(name,types);m.setAccessible(true);return m.invoke(instance,args);
    }
    final class Fixture implements AutoCloseable {
        final ClientFakeIT.Peer peer=new ClientFakeIT.Peer();
        final CallContext ctx=CallContext.withTimeout(Duration.ofSeconds(15));
        final WuyingClient client;
        final ConversationManager manager;
        final ConversationRef ref=new ConversationRef();
        final Messaging messages;
        Fixture(boolean scoped)throws Exception{
            peer.conversation="selected";
            peer.row("conversation","selected",object("op","upsert","conversation_id","selected","conversation_role","primary","conversation_kind","standard","name","Selected","agent_id","agent","created_at",1,"updated_at",1));
            SdkConfig cfg=SdkConfig.builder().readinessMode(scoped?"scoped":"legacy")
                    .appStreamEndpoint(peer.server.url("/").toString()).dataPath(temp.resolve(UUID.randomUUID()+".db")).build();
            client=new WuyingClient(ClientOptions.builder().loginToken("synthetic-only").sessionId("synthetic-session").endUserId("end-user").build(),cfg,peer.environment());
            manager=client.buildConversationManager(ctx);ref.runtimeId="runtime";ref.conversationId="selected";
            Snapshot<Conversation> first=ClientFakeIT.get(manager.getConversation(ref,ctx));assertEquals("Selected",first.data.name);
            messages=(Messaging)field(field(client,"service"),"messaging");
            assertTrue(messages.groupConnected());assertTrue(messages.ready());assertEquals("ready",first.projection.phase);
        }
        Snapshot<Conversation> read()throws Exception{return ClientFakeIT.get(manager.getConversation(ref,ctx));}
        boolean selected(long generation)throws Exception{return (Boolean)method(messages,"conversationReady",new Class<?>[]{String.class,String.class,long.class},"machine","selected",generation);}
        void update(String id,java.util.function.Consumer<ObjectNode> change){
            MessageState state=messages.state();state.db.transaction(null,tx->{ObjectNode row=(ObjectNode)tx.get(state.scope,"group/"+id).deepCopy();change.accept(row);tx.put(state.scope,"group/"+id,row);return null;});
        }
        void unrelatedFailure()throws Exception{
            ObjectNode old=(ObjectNode)peer.metadata().deepCopy();old.put("groupId","agv_unrelated").put("conversationId","unrelated").put("controllerUserId","other-controller");
            method(messages,"cache",new Class<?>[]{CallContext.class,JsonNode.class,long.class},ctx,old,messages.groupConnectionGeneration());
            messages.state().status("agv_unrelated",MessageState.seq(old.get("membershipGeneration")),()->true,"failed",BigInteger.ZERO,"SYNTHETIC_FAILURE");
            @SuppressWarnings("unchecked") Set<String> priorities=(Set<String>)field(messages,"priorities");priorities.add("agv_unrelated");
            method(messages,"markReady",new Class<?>[]{long.class},messages.groupConnectionGeneration());
            assertFalse(messages.ready());assertTrue(messages.groupConnected());assertEquals("degraded",messages.linkState(false));
        }
        @Override public void close()throws Exception{client.close();ctx.close();peer.close();assertNull(peer.failure.get());assertEquals(0,peer.sends.get());}
    }
    @Test void selectedReadyGroupIsNotPoisonedByOtherFailedPriorityGroup()throws Exception{
        try(Fixture f=new Fixture(true)){
            f.unrelatedFailure();Snapshot<Conversation> selected=f.read();
            assertEquals("Selected",selected.data.name);assertEquals("ready",selected.projection.phase);
            assertEquals("conversation",selected.projection.readinessDomain);assertEquals(Boolean.TRUE,selected.projection.controlReady);
            assertEquals("partial",selected.projection.coverage); // no invented account-wide completeness
        }
    }
    @Test void legacyAggregateReadinessRemainsStale()throws Exception{
        try(Fixture f=new Fixture(false)){f.unrelatedFailure();assertEquals("stale",f.read().projection.phase);}
    }
    @Test void originalFailedUnappliedOrColdUpdatedGroupCannotSupplyReadiness()throws Exception{
        try(Fixture f=new Fixture(true)){
            long gen=f.messages.groupConnectionGeneration();assertTrue(f.selected(gen));
            f.update("agv_selected",g->g.put("state","failed"));assertFalse(f.selected(gen));
            f.update("agv_selected",g->g.put("state","ready").put("receivedSeq","2").put("appliedSeq","1"));assertFalse(f.selected(gen));
            f.update("agv_selected",g->g.put("receivedSeq","1").put("appliedSeq","1").put("persistedSeq","2"));assertFalse(f.selected(gen));
            f.update("agv_selected",g->g.put("persistedSeq","1"));
            @SuppressWarnings("unchecked") Set<String> cold=(Set<String>)field(f.messages,"coldUpdates");cold.add("agv_selected");assertFalse(f.selected(gen));
            cold.clear();assertTrue(f.selected(gen));
            f.update("agv_selected",g->g.put("appliedSeq","2"));assertFalse(f.selected(gen));
            f.update("agv_selected",g->g.put("appliedSeq","1").put("membershipGeneration","9007199254740992"));assertFalse(f.selected(gen));
        }
    }
    @Test void wrongOrAmbiguousMembershipCannotSupplyReadiness()throws Exception{
        try(Fixture f=new Fixture(true)){
            long gen=f.messages.groupConnectionGeneration();assertTrue(f.selected(gen));
            assertFalse((Boolean)method(f.messages,"conversationReady",new Class<?>[]{String.class,String.class,long.class},"wrong-controller","selected",gen));
            ObjectNode duplicate=(ObjectNode)f.peer.metadata().deepCopy();duplicate.put("groupId","agv_duplicate");
            method(f.messages,"cache",new Class<?>[]{CallContext.class,JsonNode.class,long.class},f.ctx,duplicate,gen);assertFalse(f.selected(gen));
            f.messages.state().revoke(f.ctx,"agv_duplicate",MessageState.seq(duplicate.get("membershipGeneration")),()->true);
            assertTrue(f.selected(gen)); // an old revoked membership cannot poison the one live binding
        }
    }
    @Test void oldConnectionVerificationCannotBeReusedAndFreshSyncRepairsIt()throws Exception{
        try(Fixture f=new Fixture(true)){
            long gen=f.messages.groupConnectionGeneration();assertTrue(f.selected(gen));assertFalse(f.selected(gen+1));
            @SuppressWarnings("unchecked") Map<String,Long> verified=(Map<String,Long>)field(f.messages,"verifiedGroupConnections");verified.put("agv_selected",gen-1);
            assertFalse(f.selected(gen));int reads=f.peer.historyReads.get();
            assertEquals("ready",f.read().projection.phase);assertTrue(f.peer.historyReads.get()>reads);assertTrue(f.selected(gen));
        }
    }
    @Test void disconnectedGroupLinkCannotPromotePersistentReadyData()throws Exception{
        try(Fixture f=new Fixture(true)){
            long gen=f.messages.groupConnectionGeneration();assertTrue(f.selected(gen));
            // Close the actual group transport, retaining the separate live control connection.
            ((AutoCloseable)field(f.messages,"groupLink")).close();assertFalse(f.messages.groupConnected());assertFalse(f.selected(gen));
            Snapshot<Conversation> cached=f.read();assertEquals("stale",cached.projection.phase);assertEquals(Boolean.TRUE,cached.projection.controlReady);
        }
    }
}
