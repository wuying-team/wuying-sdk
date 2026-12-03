package com.aliyun.wuying.sdk.internal.transport;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.Test;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import static com.aliyun.wuying.sdk.internal.business.Values.*;
import static org.junit.jupiter.api.Assertions.*;
class StreamReceiverTest {
    static JsonNode group(int generation) { return object("groupId","agv_group","visible",true,"membershipGeneration",generation); }
    static JsonNode packet(int seq,String phase) { return object("t","delivery","groupId","agv_group","messageId","message-"+seq,"clientMessageId","client-"+seq,"senderUserId","machine","deliveryClass","transient","seq",null,"stream",object("id","stream","phase",phase,"seq",String.valueOf(seq),"issuedAtMs",1),"data",object("type","opaque","text","data")); }
    static JsonNode page(String status,List<JsonNode> records,String next,boolean more) { return object("groupId","agv_group","senderUserId","machine","streamId","stream","status",status,"minSeq","1","maxSeq","3","records",records,"nextAfterSeq",next,"more",more); }
    @Test void gapReplayOrdersDeduplicatesAndKeepsDataOpaque() throws Exception {
        List<String> delivered = new CopyOnWriteArrayList<>(); List<Boolean> replayed = new CopyOnWriteArrayList<>(); List<String> errors = new CopyOnWriteArrayList<>(); CountDownLatch complete = new CountDownLatch(3);
        try (StreamReceiver receiver = new StreamReceiver(id -> group(1),id -> true,() -> 1,(ctx,g,s,id,after,max) -> { assertEquals("0",after); return page("active",Arrays.asList(packet(1,"start"),packet(2,"delta")),"2",false); },(g,p) -> { if (p.has("stream")) { delivered.add(text(p.path("stream"),"seq")); replayed.add(p.path("replayed").asBoolean()); complete.countDown(); } },e -> errors.add(e.getCode()))) {
            receiver.receive(group(1),packet(3,"end")); assertTrue(complete.await(5,TimeUnit.SECONDS)); receiver.receive(group(1),packet(3,"end")); assertEquals(Arrays.asList("1","2","3"),delivered); assertEquals(Arrays.asList(true,true,false),replayed); assertTrue(errors.isEmpty());
        }
    }
    @Test void conflictingPacketIsReportedAndNeverDeliveredTwice() throws Exception {
        CountDownLatch first = new CountDownLatch(1); List<String> errors = new CopyOnWriteArrayList<>(); AtomicInteger count = new AtomicInteger();
        try (StreamReceiver receiver = new StreamReceiver(id -> group(1),id -> true,() -> 1,(c,g,s,i,a,m) -> { throw new AssertionError(); },(g,p) -> { count.incrementAndGet(); first.countDown(); },e -> errors.add(e.getCode()))) {
            receiver.receive(group(1),packet(1,"start")); assertTrue(first.await(5,TimeUnit.SECONDS)); com.fasterxml.jackson.databind.node.ObjectNode changed = (com.fasterxml.jackson.databind.node.ObjectNode)packet(1,"start"); changed.put("messageId","forged"); receiver.receive(group(1),changed); assertEquals(1,count.get()); assertEquals(Collections.singletonList("MESSAGE_CONFLICT"),errors);
        }
    }
    @Test void truncatedFloorDrainsAnAlreadyBufferedEndWithoutDuplicateReplay() throws Exception {
        CountDownLatch closed = new CountDownLatch(1);
        List<String> events = new CopyOnWriteArrayList<>(), errors = new CopyOnWriteArrayList<>();
        List<Boolean> replayed = new CopyOnWriteArrayList<>();
        AtomicInteger reads = new AtomicInteger();
        try (StreamReceiver receiver = new StreamReceiver(id -> group(1),id -> true,() -> 1,
                (c,g,s,i,a,m) -> {
                    reads.incrementAndGet();
                    return object("status","truncated","minSeq","3","maxSeq","3",
                            "records",Collections.singletonList(packet(3,"end")),"nextAfterSeq","3","more",false);
                }, (g,p) -> {
                    events.add(p.has("type") ? text(p,"status") : text(p.path("stream"),"seq"));
                    if (p.has("stream")) replayed.add(p.path("replayed").asBoolean());
                    if (text(p,"status").equals("closed")) closed.countDown();
                }, e -> errors.add(e.getCode()))) {
            receiver.receive(group(1),packet(3,"end"));
            assertTrue(closed.await(5,TimeUnit.SECONDS));
            assertEquals(Arrays.asList("truncated","3","closed"),events);
            assertEquals(Collections.singletonList(false),replayed);
            assertEquals(1,reads.get()); assertTrue(errors.isEmpty());
        }
    }
    @Test void replayPagesKeepScopeCursorAndAscendingValidationWhileAllowingClosedAndGappedRecords() {
        assertDoesNotThrow(() -> StreamReceiver.validatePage(page("closed",Collections.singletonList(packet(1,"start")),"1",false),"agv_group","machine","stream","0",500));
        assertDoesNotThrow(() -> StreamReceiver.validatePage(page("active",Collections.singletonList(packet(2,"delta")),"2",false),"agv_group","machine","stream","0",500));
        assertThrows(BusinessException.class,() -> StreamReceiver.validatePage(page("active",Arrays.asList(packet(2,"delta"),packet(1,"start")),"1",false),"agv_group","machine","stream","0",500));
        assertThrows(BusinessException.class,() -> StreamReceiver.validatePage(page("active",Collections.singletonList(packet(1,"start")),"2",false),"agv_group","machine","stream","0",500));
        assertThrows(BusinessException.class,() -> StreamReceiver.validatePage(page("active",Collections.emptyList(),"0",true),"agv_group","machine","stream","0",500));
        assertThrows(BusinessException.class,() -> StreamReceiver.validatePage(page("active",Collections.emptyList(),"0",false),"agv_foreign","machine","stream","0",500));
    }
    @Test void closedLifecycleWaitsForContinuousPacketsFromAClosedHistoryPage() throws Exception {
        CountDownLatch end = new CountDownLatch(1); List<JsonNode> delivered = new CopyOnWriteArrayList<>();
        try (StreamReceiver receiver = new StreamReceiver(id -> group(1),id -> true,() -> 1,(c,g,s,i,a,m) -> page("closed",Arrays.asList(packet(1,"start"),packet(2,"delta")),"2",false),(g,p) -> { delivered.add(p); if (p.has("type")) end.countDown(); },e -> { fail(e.getCode()); })) {
            receiver.receive(group(1),packet(3,"end")); assertTrue(end.await(5,TimeUnit.SECONDS)); assertEquals(4,delivered.size()); assertEquals("lifecycle",text(delivered.get(3),"type")); assertEquals("closed",text(delivered.get(3),"status")); assertFalse(delivered.get(3).has("stream"));
        }
    }
    @Test void closingHistoryWithAnOpenGapStallsWithinFiveAttemptsAndRecoversOnReconnect() throws Exception {
        CountDownLatch stalled = new CountDownLatch(1), closed = new CountDownLatch(1);
        AtomicInteger reads = new AtomicInteger(); AtomicBoolean recover = new AtomicBoolean();
        List<String> statuses = new CopyOnWriteArrayList<>();
        try (StreamReceiver receiver = new StreamReceiver(id -> group(1),id -> true,() -> 1,
                (c,g,s,i,a,m) -> {
                    reads.incrementAndGet();
                    return recover.get() ? page("closed",Arrays.asList(packet(1,"start"),packet(2,"delta")),"2",false)
                            : page("closing",Collections.emptyList(),"0",false);
                }, (g,p) -> { if (p.has("type")) { statuses.add(text(p,"status")); closed.countDown(); } },
                e -> { assertEquals("INTERNAL",e.getCode()); stalled.countDown(); })) {
            receiver.receive(group(1),packet(3,"end"));
            assertTrue(stalled.await(5,TimeUnit.SECONDS)); assertEquals(5,reads.get()); assertTrue(statuses.isEmpty());
            recover.set(true); receiver.reconnect();
            assertTrue(closed.await(5,TimeUnit.SECONDS)); assertEquals(Collections.singletonList("closed"),statuses);
        }
    }
    @Test void observedClosedWatermarkWaitsForTheFirstPushThenRepairsTheMissingTail() throws Exception {
        CountDownLatch closed = new CountDownLatch(1); AtomicInteger reads = new AtomicInteger();
        List<String> events = new CopyOnWriteArrayList<>();
        try (StreamReceiver receiver = new StreamReceiver(id -> group(1),id -> true,() -> 1,
                (c,g,s,i,a,m) -> { reads.incrementAndGet(); assertEquals("1",a); return page("closed",Arrays.asList(packet(2,"delta"),packet(3,"end")),"3",false); },
                (g,p) -> { events.add(p.has("type") ? text(p,"status") : text(p.path("stream"),"seq")); if (p.has("type")) closed.countDown(); }, e -> fail(e.getCode()))) {
            receiver.observe(page("closed",Collections.emptyList(),"0",false));
            receiver.reconnect(); assertEquals(0,reads.get()); assertTrue(events.isEmpty());
            receiver.receive(group(1),packet(1,"start")); assertTrue(closed.await(5,TimeUnit.SECONDS));
            assertEquals(Arrays.asList("1","2","3","closed"),events); assertEquals(1,reads.get());
        }
    }
    @Test void largeUnreceivedStreamDirectoriesCannotEvictAnActiveReceiver() throws Exception {
        CountDownLatch first = new CountDownLatch(1), second = new CountDownLatch(2);
        List<String> events = new CopyOnWriteArrayList<>();
        try (StreamReceiver receiver = new StreamReceiver(id -> group(1),id -> true,() -> 1,
                (c,g,s,i,a,m) -> { fail("directory reads must not cause replay"); return null; },
                (g,p) -> { events.add(text(p.path("stream"),"seq")); first.countDown(); second.countDown(); }, e -> fail(e.getCode()))) {
            receiver.receive(group(1),packet(1,"start")); assertTrue(first.await(5,TimeUnit.SECONDS));
            for (int n=0;n<2048;n++) {
                com.fasterxml.jackson.databind.node.ObjectNode state = (com.fasterxml.jackson.databind.node.ObjectNode)page("closed",Collections.emptyList(),"0",false);
                state.put("streamId","foreign-"+n); receiver.observeKnown(state);
            }
            receiver.receive(group(1),packet(2,"delta")); assertTrue(second.await(5,TimeUnit.SECONDS));
            assertEquals(Arrays.asList("1","2"),events);
        }
    }
    @Test void membershipChangeFencesReplayBeforeCallbacks() throws Exception {
        CountDownLatch entered = new CountDownLatch(1), release = new CountDownLatch(1); AtomicInteger membership = new AtomicInteger(1), count = new AtomicInteger();
        try (StreamReceiver receiver = new StreamReceiver(id -> group(membership.get()),id -> true,() -> 1,(c,g,s,i,a,m) -> { entered.countDown(); try { assertTrue(release.await(5,TimeUnit.SECONDS)); } catch (InterruptedException e) { Thread.currentThread().interrupt(); } return page("active",Arrays.asList(packet(1,"start"),packet(2,"delta")),"2",false); },(g,p) -> count.incrementAndGet(),e -> { })) {
            receiver.receive(group(1),packet(3,"end")); assertTrue(entered.await(5,TimeUnit.SECONDS)); membership.set(2); release.countDown(); receiver.close(); assertEquals(0,count.get());
        }
    }
    @Test void reconnectRepairsMissingTailEvenWhenNoPacketIsBuffered() throws Exception {
        AtomicInteger generation = new AtomicInteger(1); CountDownLatch start = new CountDownLatch(1), complete = new CountDownLatch(3); List<String> received = new CopyOnWriteArrayList<>();
        try (StreamReceiver receiver = new StreamReceiver(id -> group(1),id -> true,() -> generation.get(),(c,g,s,i,a,m) -> { assertEquals("1",a); return page("active",Arrays.asList(packet(2,"delta"),packet(3,"end")),"3",false); },(g,p) -> { if (p.has("stream")) { received.add(text(p.path("stream"),"seq")); start.countDown(); complete.countDown(); } },e -> { fail(e.getCode()); })) {
            receiver.receive(group(1),packet(1,"start")); assertTrue(start.await(5,TimeUnit.SECONDS)); generation.set(2); receiver.reconnect(); assertTrue(complete.await(5,TimeUnit.SECONDS)); assertEquals(Arrays.asList("1","2","3"),received);
        }
    }
    @Test void sixtyFourPageBudgetYieldsWorkerAndContinuesFiniteCatchup() throws Exception {
        AtomicInteger pages = new AtomicInteger(); CountDownLatch received = new CountDownLatch(67);
        try (StreamReceiver receiver = new StreamReceiver(id -> group(1),id -> true,() -> 1,(c,g,s,i,a,m) -> { int seq = Integer.parseInt(a)+1; pages.incrementAndGet(); return object("status","active","minSeq","1","maxSeq","67","records",Collections.singletonList(packet(seq,seq==1 ? "start" : "delta")),"nextAfterSeq",String.valueOf(seq),"more",true); },(g,p) -> received.countDown(),e -> { fail(e.getCode()); })) {
            receiver.receive(group(1),packet(67,"end")); assertTrue(received.await(10,TimeUnit.SECONDS)); assertEquals(66,pages.get());
        }
    }

}
