package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;
import static org.junit.jupiter.api.Assertions.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.*;
import java.util.*;

class InteractionAgentAliasTest {
    private JsonNode turn(String owner,String root,String agent,String key) {
        com.fasterxml.jackson.databind.node.ObjectNode row=(com.fasterxml.jackson.databind.node.ObjectNode)InteractionsTest.row(key,"store","turn",object("op","upsert","conversation_id",owner,"root_conversation_id",root,"turn_id","turn","agent_id",agent,"status","active"));row.put("RootConversationID",root);return row;
    }
    private JsonNode member(String root,String agent,String state) {
        return InteractionsTest.row("6","store","conversation_member",object("op","upsert","conversation_id",root,"member_id","member-"+agent,"agent_identity_id",agent,"status",state));
    }
    private List<JsonNode> base(String alias) {
        return new ArrayList<>(Arrays.asList(
            InteractionsTest.frame("1",object("requestId","card","options",Collections.singletonList("deny"))),
            InteractionsTest.row("2","store","permission",object("op","upsert","conversation_id","child","root_conversation_id","root","turn_id","turn","permission_id","card","kind","permission","agent_id",alias,"lifecycle_status","pending")),
            turn("child","root","agent","3")));
    }
    private Interactions.Native project(List<JsonNode> rows,JsonNode catalog) { return Interactions.project("runtime",Projector.project("runtime",rows).entries,catalog).get(0); }
    private JsonNode catalog(){return Json.tree(Collections.singletonList(object("id","agent","type","genericws")));}
    @Test void exactCatalogAndOriginalUniqueTurnResolveOnlyTheNativeAdapterAlias(){
        Interactions.Native n=project(base("genericws"),catalog());assertEquals("agent",n.value.agentId);assertEquals("pending",n.value.state);assertFalse(n.value.writeVersion.isEmpty());assertEquals("deny",n.replies.get("deny"));
    }
    @TestFactory List<DynamicTest> insufficientOrConflictingOwnerFactsNeverCreateWriteAuthority(){
        List<DynamicTest> tests=new ArrayList<>();
        for(String mode:Arrays.asList("permission-foreign-root","permission-kind-conflict","permission-missing-turn","unknown-alias","no-catalog","no-turn","multiple-turn-agents","foreign-owner","foreign-root","foreign-member","other-root-member","removed-member","suspended-member","registered-other-agent","ambiguous-catalog"))tests.add(DynamicTest.dynamicTest(mode,()->{
            List<JsonNode> rows=base(mode.equals("unknown-alias")?"unknown-adapter":"genericws");JsonNode catalog=catalog();
            if (mode.startsWith("permission-")) {
                com.fasterxml.jackson.databind.node.ObjectNode row=(com.fasterxml.jackson.databind.node.ObjectNode)rows.get(1).deepCopy();
                com.fasterxml.jackson.databind.node.ObjectNode p=(com.fasterxml.jackson.databind.node.ObjectNode)Json.parse(row.path("Payload").asText().getBytes(java.nio.charset.StandardCharsets.UTF_8));
                if(mode.equals("permission-foreign-root"))p.put("root_conversation_id","foreign-root");
                if(mode.equals("permission-kind-conflict"))p.put("kind","question");
                if(mode.equals("permission-missing-turn"))p.remove("turn_id");
                row.put("Payload",p.toString());rows.set(1,row);
            }
            switch(mode){
                case "no-catalog":catalog=Json.array();break;
                case "no-turn":rows.remove(2);break;
                case "multiple-turn-agents":rows.add(turn("child","root","other-agent","4"));break;
                case "foreign-owner":rows.set(2,turn("foreign","root","agent","3"));break;
                case "foreign-root":rows.set(2,turn("child","foreign-root","agent","3"));break;
                case "foreign-member":rows.add(member("foreign-root","agent","active"));break;
                case "other-root-member":rows.add(member("root","other-agent","active"));break;
                case "removed-member":rows.add(member("root","agent","removed"));break;
                case "suspended-member":rows.add(member("root","agent","suspended"));break;
                case "registered-other-agent":catalog=Json.tree(Arrays.asList(object("id","agent","type","genericws"),object("id","genericws","type","another-provider")));break;
                case "ambiguous-catalog":catalog=Json.tree(Arrays.asList(object("id","agent","type","genericws"),object("id","agent","type","other-provider")));break;
                default:break;
            }
            Interactions.Native n=project(rows,catalog);assertEquals("unknown",n.value.state);assertTrue(n.value.writeVersion.isEmpty());
        }));
        return tests;
    }
}
