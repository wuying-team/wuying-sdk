package com.aliyun.wuying.sdk.internal.store;

import com.aliyun.wuying.sdk.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.math.BigInteger;
import java.nio.file.Path;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import static org.junit.jupiter.api.Assertions.*;

class MessageStateTest {
    @TempDir Path dir;
    ObjectNode group(int gen) { return Json.object().put("groupId", "agv_a").put("conversationId", "root").put("status", "ready").put("membershipGeneration", gen).put("joinedAfterSeq", 0); }
    ObjectNode message(int seq) { ObjectNode m = Json.object().put("seq", String.valueOf(seq)).put("messageId", "m" + seq); m.set("data", Json.object().put("type", "test")); return m; }
    @Test void gapDoesNotAdvanceReceivedAndApplyNeedsContiguousCommittedInbox() {
        try (Database db = new Database(dir.resolve("state.db"))) {
            MessageState state = new MessageState(db, "a"); state.cache(null, group(1), () -> true);
            state.accept(null, "agv_a", BigInteger.ONE, message(2), () -> true); assertEquals("0", state.group("agv_a").path("receivedSeq").asText()); assertNull(state.next("agv_a", BigInteger.ONE));
            state.accept(null, "agv_a", BigInteger.ONE, message(1), () -> true); assertEquals("2", state.group("agv_a").path("receivedSeq").asText());
            assertThrows(BusinessException.class, () -> state.applied(null, "agv_a", BigInteger.ONE, BigInteger.valueOf(2), () -> true));
            state.applied(null, "agv_a", BigInteger.ONE, BigInteger.ONE, () -> true); assertEquals("2", state.next("agv_a", BigInteger.ONE).path("seq").asText());
            state.revoke(null, "agv_a", BigInteger.ONE, () -> true); assertThrows(BusinessException.class, () -> state.cache(null, group(1), () -> true));
            state.cache(null, group(2), () -> true); assertNull(state.next("agv_a", BigInteger.valueOf(2))); assertEquals("0", state.group("agv_a").path("appliedSeq").asText());
        }
    }
    @Test void streamPacketAllocationIsDurableAndUnknownPacketHoldsEndBarrier() {
        Path path = dir.resolve("stream.db"); ObjectNode start;
        try (Database db = new Database(path)) {
            MessageState s = new MessageState(db, "a"); s.cache(null, group(1), () -> true);
            start = s.allocateStream(CallContext.defaults(), "agv_a", "flow", "start", Json.object().put("type", "token"), "c1", () -> true);
            assertEquals("1", start.path("stream").path("seq").asText());
            assertThrows(BusinessException.class, () -> s.allocateStream(CallContext.defaults(), "agv_a", "flow", "end", Json.object().put("type", "token"), "c2", () -> true));
        }
        try (Database db = new Database(path)) {
            MessageState s = new MessageState(db, "a"); assertArrayEquals(Json.bytes(start), Json.bytes(db.get("a", "outbound/c1")));
            assertThrows(BusinessException.class, () -> s.allocateStream(CallContext.defaults(), "agv_a", "flow", "end", Json.object().put("type", "token"), "c2", () -> true));
            s.settleStream(CallContext.defaults(), start, true); ObjectNode end = s.allocateStream(CallContext.defaults(), "agv_a", "flow", "end", Json.object().put("type", "token"), "c2", () -> true);
            assertEquals("2", end.path("stream").path("seq").asText());
        }
    }    @Test void oldAcceptedReplyCannotRecreateRevokedReceiptOrSettleReusedId() {
        try(Database db=new Database(dir.resolve("receipt.db"))) { MessageState state=new MessageState(db,"a"); state.cache(null,group(1),() -> true); ObjectNode packet=Json.object().put("groupId","agv_a").put("clientMessageId","same").put("deliveryClass","durable"); packet.set("data",Json.object().put("type","opaque")); ObjectNode frozen=state.freezePublish(null,packet.deepCopy()); ObjectNode receipt=Json.object().put("groupId","agv_a").put("clientMessageId","same").put("deliveryClass","durable");
            state.revoke(null,"agv_a",BigInteger.ONE,() -> true); assertThrows(BusinessException.class,() -> state.confirmReceipt(null,frozen,receipt)); assertNull(db.get("a","outboundReceipt/same")); state.cache(null,group(2),() -> true); ObjectNode next=state.freezePublish(null,packet.deepCopy()); assertNotEquals(frozen.path("_outboxToken"),next.path("_outboxToken")); assertThrows(BusinessException.class,() -> state.confirmReceipt(null,frozen,receipt)); state.confirmReceipt(null,next,receipt); assertEquals(receipt,state.publishReceipt(null,next));
        }
    }
    @Test void persistedReceiptNeverDowngradesAndEarlySelfDeliverySkipsRemoteOrigin() {
        try(Database db=new Database(dir.resolve("origin.db"))) { MessageState state=new MessageState(db,"a"); state.cache(null,group(1),() -> true); ObjectNode packet=Json.object().put("groupId","agv_a").put("clientMessageId","own").put("deliveryClass","durable"); packet.set("data",Json.object().put("type","opaque")); ObjectNode frozen=state.freezePublish(null,packet); ObjectNode record=Json.object().put("groupId","agv_a").put("seq","1").put("messageId","server").put("clientMessageId","own").put("senderUserId","me"); record.set("data",packet.path("data")); state.accept(null,"agv_a",BigInteger.ONE,record,() -> true,"me"); assertTrue(state.localOrigin("agv_a",BigInteger.ONE)); ObjectNode persisted=Json.object().put("groupId","agv_a").put("clientMessageId","own").put("deliveryClass","durable").put("serverMessageId","server").put("seq","1").put("state","persisted").put("persisted",true); state.confirmReceipt(null,frozen,persisted,true,"me"); assertEquals("persisted",state.confirmReceipt(null,frozen,Json.object().put("state","accepted").put("persisted",false)).path("state").asText()); assertEquals("1",state.group("agv_a").path("receivedSeq").asText()); assertEquals("0",state.group("agv_a").path("appliedSeq").asText()); MessageState.PendingMessage pending=state.nextForApply("agv_a",BigInteger.ONE); state.revoke(null,"agv_a",BigInteger.ONE,() -> true); assertFalse(state.localOrigin("agv_a",BigInteger.ONE)); assertTrue(pending.localOrigin); assertThrows(BusinessException.class,() -> state.checkMembership(null,"agv_a",BigInteger.ONE,() -> true)); }
    }
    @Test void transientOutboundDoesNotClassifyDurableDeliveryAsOwn() { try(Database db=new Database(dir.resolve("class.db"))) { MessageState state=new MessageState(db,"a"); state.cache(null,group(1),() -> true); ObjectNode packet=Json.object().put("groupId","agv_a").put("clientMessageId","same").put("deliveryClass","transient"); packet.set("data",Json.object().put("type","opaque")); state.freezePublish(null,packet); ObjectNode record=Json.object().put("groupId","agv_a").put("seq","1").put("clientMessageId","same").put("senderUserId","me"); record.set("data",packet.path("data")); state.accept(null,"agv_a",BigInteger.ONE,record,() -> true,"me"); assertFalse(state.nextForApply("agv_a",BigInteger.ONE).localOrigin); } }

}
