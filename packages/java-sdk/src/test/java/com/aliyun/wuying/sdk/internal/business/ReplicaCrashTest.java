package com.aliyun.wuying.sdk.internal.business;
import com.aliyun.wuying.sdk.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.internal.store.*;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import java.math.BigInteger;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.TimeUnit;
import static com.aliyun.wuying.sdk.internal.business.Values.*;
import static org.junit.jupiter.api.Assertions.*;
class ReplicaCrashTest {
    @TempDir Path temp;
    static JsonNode group() { return object("groupId","agv_group","conversationId","conversation","conversationIdIm","agc_group","controllerUserId","machine","membershipGeneration",1,"status","ready","joinedAfterSeq","0","persistedSeq","1"); }
    static JsonNode delivery() { JsonNode payload = object("op","upsert","conversation_id","conversation","conversation_role","primary","name","Recovered"); JsonNode row = object("ID","1","Source","store","DataType","conversation","EntityKey","conversation","Payload",new String(Json.bytes(payload),java.nio.charset.StandardCharsets.UTF_8),"RootConversationID","conversation","GroupID","agv_group"); return object("seq","1","groupId","agv_group","messageId","message","clientMessageId","client","senderUserId","machine","data",object("type",Replica.OUTBOX,"machineId","machine","rootConversationId","conversation","row",row)); }
    static Replica replica(Database db,MessageState state) { return new Replica(db,state,"runtime","install","machine",(g,r) -> g.equals("agv_group") && r.equals("conversation") && state.group(g).path("visible").asBoolean(),() -> true); }
    @Test void processCrashAfterInboxCommitReplaysWithoutLostApplication() throws Exception { crash("inbox"); }
    @Test void processCrashAfterBusinessCommitBeforeAppliedIsIdempotent() throws Exception { crash("business"); }
    private void crash(String point) throws Exception {
        Path db = temp.resolve(point+".db"); String executable = Paths.get(System.getProperty("java.home"),"bin",System.getProperty("os.name").toLowerCase(Locale.ROOT).contains("win") ? "java.exe" : "java").toString();
        Process process = new ProcessBuilder(executable,"-Dfile.encoding=UTF-8","-cp",System.getProperty("java.class.path"),Child.class.getName(),db.toString(),point).redirectErrorStream(true).redirectOutput(temp.resolve(point+".log").toFile()).start(); assertTrue(process.waitFor(15,TimeUnit.SECONDS)); assertEquals(23,process.exitValue());
        try (Database database = new Database(db)) { MessageState state = new MessageState(database,"account"); assertEquals("1",text(state.group("agv_group"),"receivedSeq")); assertEquals("0",text(state.group("agv_group"),"appliedSeq")); Replica replica = replica(database,state); JsonNode record = state.next("agv_group",BigInteger.ONE); assertNotNull(record); replica.receive(CallContext.defaults(),group(),record); state.applied(CallContext.defaults(),"agv_group",BigInteger.ONE,BigInteger.ONE,() -> true); assertEquals(1,replica.rows().size()); assertEquals("Recovered",Projector.project("runtime",replica.rows()).conversations.get(0).name); assertNull(state.next("agv_group",BigInteger.ONE)); }
    }
    public static final class Child {
        public static void main(String[] args) { Database db = new Database(Paths.get(args[0])); MessageState state = new MessageState(db,"account"); state.cache(CallContext.defaults(),group(),() -> true); state.accept(CallContext.defaults(),"agv_group",BigInteger.ONE,delivery(),() -> true); if (args[1].equals("business")) { replica(db,state).receive(CallContext.defaults(),group(),delivery()); } Runtime.getRuntime().halt(23); }
    }
    @Test void forgedSenderAndOldMembershipCannotWriteBusinessReplica() {
        try (Database db = new Database(temp.resolve("fence.db"))) { MessageState state = new MessageState(db,"account"); state.cache(CallContext.defaults(),group(),() -> true); Replica replica = replica(db,state); com.fasterxml.jackson.databind.node.ObjectNode forged = (com.fasterxml.jackson.databind.node.ObjectNode)delivery(); forged.put("senderUserId","attacker"); assertThrows(BusinessException.class,() -> replica.receive(CallContext.defaults(),group(),forged)); assertTrue(replica.rows().isEmpty()); state.revoke(CallContext.defaults(),"agv_group",BigInteger.ONE,() -> true); assertThrows(BusinessException.class,() -> replica.receive(CallContext.defaults(),group(),delivery())); }
    }
}
