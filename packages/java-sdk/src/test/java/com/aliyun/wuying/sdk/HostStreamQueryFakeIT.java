package com.aliyun.wuying.sdk;

import static com.aliyun.wuying.sdk.ClientFakeIT.get;
import static com.aliyun.wuying.sdk.internal.business.Values.*;
import static org.junit.jupiter.api.Assertions.*;
import com.aliyun.wuying.sdk.config.SdkConfig;
import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.aliyun.wuying.sdk.internal.transport.*;
import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;

class HostStreamQueryFakeIT {
    @TempDir Path temp;
    AgMessageClient client(ClientFakeIT.Peer peer, SqliteTransportStore store) {
        return HostTestFactory.create(AgMessageConfig.builder(peer.server.url("/").toString())
                .disableControlRelay(true).sdk(SdkConfig.builder().streamingEnabled(true).build()).build(),
                c -> new AgMessageClient.Credential("human", "secret"), store, peer.environment());
    }
    static JsonNode state(String group) {
        return object("groupId", group, "senderUserId", "machine", "streamId", "stream-id", "status", "closed",
                "minSeq", "1", "maxSeq", "2", "updatedAtMs", 1, "expiresAtMs", 10000);
    }

    @Test void explicitStateQueryRemembersClosedWatermarkWithoutDownloadingUnknownStream() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("stream-query.db"));
                CallContext ctx = CallContext.defaults(); AgMessageClient client = client(peer, store)) {
            peer.conversation = "streams";
            AtomicInteger histories = new AtomicInteger();
            peer.groupHandlers.put("stream_state", (socket, frame) ->
                    HostNodeParityFakeIT.reply(peer, socket, frame, state("agv_streams")));
            peer.groupHandlers.put("stream_history", (socket, frame) -> {
                histories.incrementAndGet();
                assertEquals("1", text(frame.path("request"), "afterSeq"));
                com.fasterxml.jackson.databind.node.ObjectNode result = (com.fasterxml.jackson.databind.node.ObjectNode)state("agv_streams");
                result.set("records", object("records", Collections.singletonList(HostNodeParityFakeIT.packet(2, "end"))).get("records"));
                result.put("nextAfterSeq", "2").put("more", false);
                HostNodeParityFakeIT.reply(peer, socket, frame, result);
            });
            get(client.connect(ctx)); get(client.waitReady(ctx)); get(client.syncGroup("agv_streams", ctx));
            List<Map<String, Object>> events = new CopyOnWriteArrayList<>();
            CountDownLatch closed = new CountDownLatch(1);
            client.subscribeStreamEvents(event -> { events.add(event); if ("lifecycle".equals(event.get("type"))) closed.countDown(); });
            assertEquals("closed", get(client.streamState("agv_streams", "machine", "stream-id", ctx)).get("status"));
            assertEquals(0, histories.get());
            peer.sendGroup(peer.groupSocket, HostNodeParityFakeIT.packet(1, "start"));
            assertTrue(closed.await(5, TimeUnit.SECONDS));
            assertEquals(1, histories.get()); assertEquals(3, events.size());
            assertEquals(Boolean.FALSE, ((Map<?, ?>)events.get(0).get("packet")).get("replayed"));
            assertEquals(Boolean.TRUE, ((Map<?, ?>)events.get(1).get("packet")).get("replayed"));
            assertEquals("2", ((Map<?, ?>)events.get(1).get("packet")).get("seq"));
            assertEquals("closed", events.get(2).get("status"));
            assertNull(peer.failure.get());
        }
    }

    @Test void typedHistoryReturnsBoundStateAndReplayPacketsWhileLegacyFramesRemainAvailable() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("typed-history.db"));
                CallContext ctx = CallContext.defaults(); AgMessageClient client = client(peer, store)) {
            peer.conversation = "streams";
            AtomicInteger histories = new AtomicInteger();
            peer.groupHandlers.put("stream_history", (socket, frame) -> {
                histories.incrementAndGet();
                com.fasterxml.jackson.databind.node.ObjectNode result = (com.fasterxml.jackson.databind.node.ObjectNode)state("agv_streams");
                result.set("records", object("records", Arrays.asList(
                        HostNodeParityFakeIT.packet(1, "start"), HostNodeParityFakeIT.packet(2, "end"))).get("records"));
                result.put("nextAfterSeq", "2").put("more", false);
                HostNodeParityFakeIT.reply(peer, socket, frame, result);
            });
            get(client.connect(ctx)); get(client.waitReady(ctx));
            com.aliyun.wuying.sdk.model.StreamHistoryPage page = get(client.readStreamHistoryPage(
                    "agv_streams", "machine", "stream-id", "0", 500, ctx));
            assertEquals("agv_streams", page.state.groupId); assertEquals("closed", page.state.status);
            assertEquals("2", page.state.maxSeq); assertEquals("2", page.nextAfterSeq);
            assertFalse(page.more); assertEquals(2, page.records.size());
            assertEquals("1", page.records.get(0).seq); assertEquals("start", page.records.get(0).phase);
            assertEquals(Long.valueOf(123), page.records.get(0).issuedAtMs);
            assertTrue(page.records.get(0).replayed); assertTrue(page.records.get(1).replayed);
            assertEquals("opaque-scalar", ((Map<?, ?>)page.records.get(0).data).get("value"));
            Map<String, Object> legacy = get(client.streamHistory("agv_streams", "machine", "stream-id", "0", 500, ctx));
            assertEquals("closed", legacy.get("status"));
            Map<?, ?> raw = (Map<?, ?>)((List<?>)legacy.get("records")).get(0);
            assertEquals("delivery", raw.get("t")); assertNull(raw.get("seq")); assertTrue(raw.containsKey("stream"));
            assertEquals(2, histories.get()); assertNull(peer.failure.get());
        }
    }

    @Test void streamQueryScopeAndStateValidationRunBeforeObservation() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("stream-scope.db"));
                CallContext ctx = CallContext.defaults(); AgMessageClient client = client(peer, store)) {
            peer.conversation = "streams";
            get(client.connect(ctx)); get(client.waitReady(ctx)); get(client.syncGroup("agv_streams", ctx));
            peer.groupHandlers.put("stream_state", (socket, frame) ->
                    HostNodeParityFakeIT.reply(peer, socket, frame, state("agv_foreign")));
            BusinessException wrongScope = BusinessService.unwrap(assertThrows(ExecutionException.class,
                    () -> get(client.streamState("agv_streams", "machine", "stream-id", ctx))));
            assertEquals("CONFLICT", wrongScope.getCode());
            peer.groupHandlers.put("stream_list", (socket, frame) ->
                    HostNodeParityFakeIT.reply(peer, socket, frame,
                            object("streams", Collections.singletonList(state("agv_foreign")), "nextCursor", "")));
            assertEquals("CONFLICT", BusinessService.unwrap(assertThrows(ExecutionException.class,
                    () -> get(client.streamList("agv_streams", null, 10, ctx)))).getCode());
            peer.groupHandlers.put("stream_state", (socket, frame) -> {
                com.fasterxml.jackson.databind.node.ObjectNode bad = (com.fasterxml.jackson.databind.node.ObjectNode)state("agv_streams");
                bad.put("minSeq", "3");
                HostNodeParityFakeIT.reply(peer, socket, frame, bad);
            });
            assertEquals("INVALID_ARGUMENT", BusinessService.unwrap(assertThrows(ExecutionException.class,
                    () -> get(client.streamState("agv_streams", "machine", "stream-id", ctx)))).getCode());
            assertNull(peer.failure.get());
        }
    }
}
