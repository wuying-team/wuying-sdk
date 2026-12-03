package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;
import static org.junit.jupiter.api.Assertions.*;
import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.Test;
import java.util.*;

class StoredInteractionStubTest {
    private JsonNode permission(String id,String kind,String state,String action) {
        return InteractionsTest.row("7","store","permission",object("op","upsert","conversation_id","child","root_conversation_id","root","turn_id","turn","permission_id",id,"kind",kind,"lifecycle_status",state,"action",action,"delivery_status","accepted","agent_id","agent"));
    }
    @Test void onlyOriginalStoreFactsBecomeNonActionableStubs() {
        for(String kind:Arrays.asList("permission","question")) {
            Interactions.Native n=InteractionsTest.project(permission("actual-id",kind,"pending","")).get(0);
            assertEquals("actual-id",n.id);assertEquals("actual-id",n.value.interactionId);assertEquals("root",n.value.conversationId);assertEquals("child",n.value.ownerConversationId);assertEquals("turn",n.value.turnId);assertEquals("pending",n.value.state);assertEquals("accepted",n.value.deliveryState);assertEquals("DETAIL_NOT_SYNCHRONIZED",n.value.unavailableReason);assertTrue(n.value.writeVersion.isEmpty());assertTrue(n.value.options.isEmpty());assertTrue(n.value.questions.isEmpty());assertTrue(n.replies.isEmpty());assertTrue(n.values.isEmpty());
        }
    }
    @Test void actualTerminalLifecycleIsPreservedWithoutInventedAnswers() {
        Interactions.Native n=InteractionsTest.project(permission("actual-id","question","resolved","replied")).get(0);assertEquals("resolved",n.value.state);assertEquals("replied",n.value.outcome);assertTrue(n.value.writeVersion.isEmpty());assertTrue(n.value.questions.isEmpty());
    }
    @Test void deletedUnknownKindAndIncompleteIdentityDoNotBecomeCards() {
        com.fasterxml.jackson.databind.node.ObjectNode deleted=(com.fasterxml.jackson.databind.node.ObjectNode)permission("deleted","question","pending","");com.fasterxml.jackson.databind.node.ObjectNode p=(com.fasterxml.jackson.databind.node.ObjectNode)com.aliyun.wuying.sdk.internal.protocol.Json.parse(deleted.path("Payload").asText().getBytes(java.nio.charset.StandardCharsets.UTF_8));p.put("op","delete");deleted.put("Payload",p.toString());assertTrue(InteractionsTest.project(deleted).isEmpty());assertTrue(InteractionsTest.project(permission("unknown","unknown","pending","")).isEmpty());
        JsonNode noTurn=InteractionsTest.row("8","store","permission",object("op","upsert","conversation_id","child","permission_id","actual-id","kind","question"));assertTrue(InteractionsTest.project(noTurn).isEmpty());
    }
    @Test void matchingDetailedFrameWinsWithoutDuplicateOrDowngrade() {
        JsonNode frame=InteractionsTest.frame("6",object("requestId","actual-id","options",Collections.singletonList("deny")));
        for(boolean reverse:Arrays.asList(false,true)) {
            JsonNode fact=permission("actual-id","permission","pending","");List<Interactions.Native> values=reverse?InteractionsTest.project(fact,frame):InteractionsTest.project(frame,fact);assertEquals(1,values.size());assertEquals(1,values.get(0).value.options.size());assertFalse(values.get(0).value.writeVersion.isEmpty());
        }
    }
}
