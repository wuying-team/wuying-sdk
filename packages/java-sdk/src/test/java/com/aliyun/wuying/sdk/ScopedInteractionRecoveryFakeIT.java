package com.aliyun.wuying.sdk;

import static org.junit.jupiter.api.Assertions.*;
import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.internal.business.Projector;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

/** Real public manager, TLS relay/group, replica and original operation receipt. */
class ScopedInteractionRecoveryFakeIT {
    @TempDir Path temp;
    private final AtomicInteger refreshes = new AtomicInteger(), answers = new AtomicInteger();
    private ScopedConversationReadinessFakeIT.Fixture fixture(boolean scoped, String kind) throws Exception {
        return fixture(scoped, kind, "selected", "original-card");
    }
    private ScopedConversationReadinessFakeIT.Fixture fixture(boolean scoped, String kind, String owner, String id) throws Exception {
        return fixture(scoped, kind, owner, id, "agent");
    }
    private ScopedConversationReadinessFakeIT.Fixture fixture(boolean scoped, String kind, String owner, String id, String storedAgent) throws Exception {
        ScopedConversationReadinessFakeIT outer = new ScopedConversationReadinessFakeIT(); outer.temp=temp;
        ScopedConversationReadinessFakeIT.Fixture f = outer.new Fixture(scoped);
        f.peer.row("turn", "original-turn", object("op","upsert","conversation_id",owner,"root_conversation_id","selected","turn_id","original-turn","agent_id","agent","status","active"));f.peer.push();
        f.peer.row("permission", "original-card", object("op","upsert","conversation_id",owner,"root_conversation_id","selected","turn_id","original-turn","permission_id",id,"kind",kind,"agent_id",storedAgent,"lifecycle_status","pending","delivery_status","accepted"));f.peer.push();
        BusinessService service=(BusinessService)ScopedConversationReadinessFakeIT.field(f.client,"service");
        long end=System.nanoTime()+java.util.concurrent.TimeUnit.SECONDS.toNanos(5);
        while(System.nanoTime()<end){boolean present=false;for(Projector.Entry row:service.view(f.ctx,"runtime").entries)if(row.row.path("DataType").asText().equals("permission"))present=true;if(present)return f;Thread.sleep(5);}
        f.close();throw new AssertionError("original store permission did not reach actual replica");
    }
    private Page<Interaction> list(ScopedConversationReadinessFakeIT.Fixture f)throws Exception{
        InteractionQuery query=new InteractionQuery();query.runtimeId=f.ref.runtimeId;query.conversationId=f.ref.conversationId;query.state="pending";
        return ClientFakeIT.get(f.manager.listInteractions(query,f.ctx));
    }
    private QuestionRequest answer(ScopedConversationReadinessFakeIT.Fixture f,Interaction i){
        QuestionRequest request=new QuestionRequest();request.runtimeId=f.ref.runtimeId;request.conversationId=f.ref.conversationId;request.interactionId=i.interactionId;request.expectedVersion=i.writeVersion;
        request.answer=new QuestionRequest.AnswerValue();QuestionAnswer a=new QuestionAnswer();a.questionId="color";a.optionIds.add("red");request.answer.answers.add(a);return request;
    }
    private void questionDetails(ScopedConversationReadinessFakeIT.Fixture f,String owner,String turn){
        f.peer.rpcHandlers.put("gateway.listPendingInteractions",p->{refreshes.incrementAndGet();assertEquals("selected",text(p,"conversationId"));return Json.tree(Collections.singletonList(object("id","original-card","conversationId",owner,"turnId",turn,"interactionType","question","questions",Collections.singletonList(object("id","color","question","Color?","allowCustom",false,"options",Arrays.asList(object("id","red","value","Red"),object("id","blue","value","Blue")))))));});
    }
    @Test void originalStoreStubIsVisibleButCannotBeAnsweredBeforeDetails()throws Exception{
        try(ScopedConversationReadinessFakeIT.Fixture f=fixture(true,"question")){
            Page<Interaction> page=list(f);assertEquals(1,page.items.size());Interaction stub=page.items.get(0);
            assertEquals("original-card",stub.interactionId);assertEquals("original-turn",stub.turnId);assertEquals("selected",stub.ownerConversationId);
            assertEquals("pending",stub.state);assertEquals("DETAIL_NOT_SYNCHRONIZED",stub.unavailableReason);assertTrue(stub.questions.isEmpty());assertTrue(stub.options.isEmpty());assertTrue(stub.writeVersion.isEmpty());
            int before=f.peer.rpcCalls.get();BusinessException failure=BusinessService.unwrap(assertThrows(ExecutionException.class,()->ClientFakeIT.get(f.manager.respondQuestion(answer(f,stub),f.ctx))));assertEquals("INVALID_ARGUMENT",failure.getCode());assertEquals("not_started",failure.getOutcome());assertEquals(before,f.peer.rpcCalls.get());
            QuestionRequest forged=answer(f,stub);forged.expectedVersion="interaction:forged";BusinessException rejected=BusinessService.unwrap(assertThrows(ExecutionException.class,()->ClientFakeIT.get(f.manager.respondQuestion(forged,f.ctx))));assertEquals("CONFLICT",rejected.getCode());assertEquals(before,f.peer.rpcCalls.get());
        }
    }
    @Test void unrelatedFailedGroupCannotHideOriginalStoreStub()throws Exception{
        try(ScopedConversationReadinessFakeIT.Fixture f=fixture(true,"question")){
            f.unrelatedFailure();Page<Interaction> page=list(f);assertEquals("ready",page.projection.phase);assertEquals("conversation",page.projection.readinessDomain);assertEquals(Boolean.TRUE,page.projection.controlReady);assertEquals("partial",page.projection.coverage);assertEquals(1,page.items.size());
        }
    }
    @Test void originalRefreshProvidesRealDetailsAndOriginalQuestionReceiptWithoutReplay()throws Exception{
        try(ScopedConversationReadinessFakeIT.Fixture f=fixture(true,"question","selected","original-card","genericws")){
            f.peer.rpcHandlers.put("gateway.listAgents",p->Json.tree(Collections.singletonList(object("id","agent","type","genericws","enabled",true,"available",true,"routing",object("role","primary")))));
            f.unrelatedFailure();Interaction stub=list(f).items.get(0);questionDetails(f,"selected","original-turn");
            InteractionRefresh refreshed=ClientFakeIT.get(f.manager.refreshPendingInteractions(f.ref,f.ctx));assertEquals(1,refreshed.recovered);assertEquals(1,refreshes.get());
            Interaction ready=list(f).items.get(0);assertEquals(stub.interactionId,ready.interactionId);assertEquals(stub.turnId,ready.turnId);assertEquals("agent",ready.agentId);assertFalse(ready.writeVersion.isEmpty());assertEquals(1,ready.questions.size());assertEquals(2,ready.questions.get(0).options.size());assertEquals("color",ready.questions.get(0).questionId);assertEquals("Red",ready.questions.get(0).options.get(0).label);
            f.peer.rpcHandlers.put("gateway.respondInteraction",p->{answers.incrementAndGet();assertEquals("original-card",text(p,"questionId"));assertEquals("selected",text(p,"conversationId"));assertEquals("original-turn",text(p,"turnId"));assertEquals("agent",text(p,"agentId"));return object("interactionId","original-card","status","replied","outcome","replied");});
            MutationOptions options=new MutationOptions();options.mutationId="original-answer-once";QuestionRequest request=answer(f,ready);
            InteractionResponse applied=ClientFakeIT.get(f.manager.respondQuestion(request,options,f.ctx));assertEquals("applied",applied.state);assertEquals("replied",applied.outcome);assertEquals(1,answers.get());
            QuestionResponseRef ref=new QuestionResponseRef();ref.runtimeId=f.ref.runtimeId;ref.conversationId=f.ref.conversationId;ref.interactionId=ready.interactionId;ref.ownerConversationId=ready.ownerConversationId;ref.turnId=ready.turnId;ref.expectedVersion=ready.writeVersion;ref.clientCommandId=options.mutationId;
            Snapshot<CommandReceipt> receipt=ClientFakeIT.get(f.manager.getQuestionResponseReceipt(ref,f.ctx));assertEquals("succeeded",receipt.data.state);assertEquals("conversation",receipt.projection.readinessDomain);assertEquals("ready",receipt.projection.phase);
            assertEquals("applied",Json.tree(receipt.data.result).path("state").asText());assertEquals("replied",Json.tree(receipt.data.result).path("outcome").asText());assertEquals(1,answers.get());
        }
    }
    @Test void foreignOrMissingDetailsCannotCreateAnActionableVersion()throws Exception{
        try(ScopedConversationReadinessFakeIT.Fixture f=fixture(true,"question")){
            for(String[] wrong:Arrays.asList(new String[]{"foreign","original-turn"},new String[]{"selected","foreign-turn"})){
                questionDetails(f,wrong[0],wrong[1]);assertEquals(0,ClientFakeIT.get(f.manager.refreshPendingInteractions(f.ref,f.ctx)).recovered);Interaction stub=list(f).items.get(0);assertTrue(stub.writeVersion.isEmpty());assertTrue(stub.questions.isEmpty());assertEquals("original-card",stub.interactionId);
            }
        }
    }

    @Test void permissionOptionsAreActualRefreshDetailsAndOnlyOriginalDenyIsDispatched()throws Exception{
        try(ScopedConversationReadinessFakeIT.Fixture f=fixture(true,"permission")){
            assertTrue(list(f).items.get(0).options.isEmpty());
            f.peer.rpcHandlers.put("gateway.listPendingInteractions",p->Json.tree(Collections.singletonList(object("id","original-card","conversationId","selected","turnId","original-turn","interactionType","approval","options",Arrays.asList("allow-once","deny")))));
            assertEquals(1,ClientFakeIT.get(f.manager.refreshPendingInteractions(f.ref,f.ctx)).recovered);Interaction ready=list(f).items.get(0);assertEquals(2,ready.options.size());assertFalse(ready.writeVersion.isEmpty());
            f.peer.rpcHandlers.put("gateway.respondPermission",p->{answers.incrementAndGet();assertEquals("original-card",text(p,"permissionId"));assertEquals("selected",text(p,"conversationId"));assertEquals("original-turn",text(p,"turnId"));assertEquals("deny",text(p,"reply"));return object("interactionId","original-card","status","denied","outcome","denied","selectedOptionId","deny");});
            PermissionRequest request=new PermissionRequest();request.runtimeId=f.ref.runtimeId;request.conversationId=f.ref.conversationId;request.interactionId=ready.interactionId;request.expectedVersion=ready.writeVersion;request.optionId="deny";
            InteractionResponse result=ClientFakeIT.get(f.manager.respondPermission(request,f.ctx));assertEquals("applied",result.state);assertEquals("denied",result.outcome);assertEquals(1,answers.get());
        }
    }
    @Test void delegatedStoreOwnerAndStablePrefixedIdentitySurviveOriginalRefresh()throws Exception{
        try(ScopedConversationReadinessFakeIT.Fixture f=fixture(true,"question","child","ques_original-card")){
            Interaction stub=list(f).items.get(0);assertEquals("selected",stub.conversationId);assertEquals("child",stub.ownerConversationId);assertEquals("ques_original-card",stub.interactionId);
            f.peer.rpcHandlers.put("gateway.listPendingInteractions",p->{assertEquals("child",text(p,"conversationId"));return Json.tree(Collections.singletonList(object("id","original-card","conversationId","child","turnId","original-turn","interactionType","question","questions",Collections.singletonList(object("id","color","options",Collections.singletonList(object("id","red","value","Red")))))));});
            assertEquals(1,ClientFakeIT.get(f.manager.refreshPendingInteractions(f.ref,f.ctx)).recovered);Interaction ready=list(f).items.get(0);assertEquals(stub.interactionId,ready.interactionId);assertEquals("child",ready.ownerConversationId);assertFalse(ready.writeVersion.isEmpty());
            f.peer.rpcHandlers.put("gateway.respondInteraction",p->{answers.incrementAndGet();assertEquals("child",text(p,"conversationId"));assertEquals("ques_original-card",text(p,"questionId"));return object("interactionId","ques_original-card","status","replied","outcome","replied");});
            assertEquals("applied",ClientFakeIT.get(f.manager.respondQuestion(answer(f,ready),f.ctx)).state);assertEquals(1,answers.get());
        }
    }

    @Test void deletedOriginalTurnCannotHydrateAnActionableSameAgentFrame()throws Exception{
        try(ScopedConversationReadinessFakeIT.Fixture f=fixture(true,"question")){
            f.peer.row("turn","original-turn",object("op","delete","conversation_id","selected","root_conversation_id","selected","turn_id","original-turn","agent_id","agent","status","active"));f.peer.push();
            BusinessService service=(BusinessService)ScopedConversationReadinessFakeIT.field(f.client,"service");
            long end=System.nanoTime()+java.util.concurrent.TimeUnit.SECONDS.toNanos(5);boolean observed=false;
            while(System.nanoTime()<end){for(Projector.Entry row:service.view(f.ctx,"runtime").entries)if(row.row.path("DataType").asText().equals("turn")&&row.p.path("turn_id").asText().equals("original-turn")&&row.p.path("op").asText().equals("delete"))observed=true;if(observed)break;Thread.sleep(5);}
            assertTrue(observed,"test must see the actual deleted Turn fact in the real replica before asserting no authority");
            questionDetails(f,"selected","original-turn");assertEquals(0,ClientFakeIT.get(f.manager.refreshPendingInteractions(f.ref,f.ctx)).recovered);
            Interaction stub=list(f).items.get(0);assertTrue(stub.questions.isEmpty());assertTrue(stub.writeVersion.isEmpty());
            QuestionRequest forged=answer(f,stub);forged.expectedVersion="interaction:forged";BusinessException error=BusinessService.unwrap(assertThrows(ExecutionException.class,()->ClientFakeIT.get(f.manager.respondQuestion(forged,f.ctx))));assertEquals("CONFLICT",error.getCode());assertEquals(0,answers.get());
        }
    }

    @Test void cachedDetailsLoseWriteAuthorityWhenTheOriginalTurnIsDeleted()throws Exception{
        try(ScopedConversationReadinessFakeIT.Fixture f=fixture(true,"question")){
            questionDetails(f,"selected","original-turn");assertEquals(1,ClientFakeIT.get(f.manager.refreshPendingInteractions(f.ref,f.ctx)).recovered);Interaction ready=list(f).items.get(0);assertFalse(ready.writeVersion.isEmpty());QuestionRequest originalAnswer=answer(f,ready);
            f.peer.rpcHandlers.put("gateway.respondInteraction",p->{answers.incrementAndGet();return object("interactionId","original-card","status","replied","outcome","replied");});
            f.peer.row("turn","original-turn",object("op","delete","conversation_id","selected","root_conversation_id","selected","turn_id","original-turn","agent_id","agent","status","active"));f.peer.push();
            BusinessService service=(BusinessService)ScopedConversationReadinessFakeIT.field(f.client,"service");long end=System.nanoTime()+java.util.concurrent.TimeUnit.SECONDS.toNanos(5);boolean observed=false;
            while(System.nanoTime()<end){for(Projector.Entry row:service.view(f.ctx,"runtime").entries)if(row.row.path("DataType").asText().equals("turn")&&row.p.path("turn_id").asText().equals("original-turn")&&row.p.path("op").asText().equals("delete"))observed=true;if(observed)break;Thread.sleep(5);}
            assertTrue(observed,"actual original deleted Turn must be present before checking cached authority");Interaction after=list(f).items.get(0);BusinessException rejected=null;
            try{ClientFakeIT.get(f.manager.respondQuestion(originalAnswer,f.ctx));}catch(ExecutionException failure){rejected=BusinessService.unwrap(failure);}
            final BusinessException result=rejected;
            assertAll(()->assertTrue(after.writeVersion.isEmpty(),"cached frame retained authority after original Turn deletion"),()->assertNotNull(result,"old-version answer must be rejected"),()->assertEquals(0,answers.get(),"deleted Turn must not dispatch original answer"));
            assertEquals("CONFLICT",result.getCode());
        }
    }
    @Test void legacyProjectionKeepsItsAggregatePhase()throws Exception{
        try(ScopedConversationReadinessFakeIT.Fixture f=fixture(false,"question")){f.unrelatedFailure();assertEquals("stale",list(f).projection.phase);}
    }
}
