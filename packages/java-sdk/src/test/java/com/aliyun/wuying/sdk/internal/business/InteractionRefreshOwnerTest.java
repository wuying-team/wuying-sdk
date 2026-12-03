package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;
import static org.junit.jupiter.api.Assertions.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.Test;
import java.util.*;

class InteractionRefreshOwnerTest {
    private Projector.Entry row(String source,String op,String root,String owner,String turn,String agent){
        return new Projector.Entry(InteractionsTest.row("8",source,"turn",object("op",op,"conversation_id",owner,"root_conversation_id",root,"turn_id",turn,"agent_id",agent,"status","active")));
    }
    @Test void onlyTheExactOriginalStoreTurnSuppliesTheHydrationAgent(){
        Set<String> agents=NodeViews.originalInteractionAgents(Collections.singletonList(row("store","upsert","root","child","turn","agent")),"child","turn","root");assertEquals(Collections.singleton("agent"),agents);
    }
    @Test void foreignDeletedUnknownSourceAndWrongOwnerTurnNeverSupplyAnAgent(){
        for(Projector.Entry row:Arrays.asList(row("store","upsert","foreign-root","child","turn","agent"),row("store","delete","root","child","turn","agent"),row("agent","upsert","root","child","turn","agent"),row("store","upsert","root","foreign-owner","turn","agent"),row("store","upsert","root","child","foreign-turn","agent")))assertTrue(NodeViews.originalInteractionAgents(Collections.singletonList(row),"child","turn","root").isEmpty());
    }
    @Test void multipleOriginalAgentsRemainAmbiguousForTheCaller(){
        assertEquals(2,NodeViews.originalInteractionAgents(Arrays.asList(row("store","upsert","root","child","turn","agent"),row("store","upsert","root","child","turn","other-agent")),"child","turn","root").size());
    }
}
