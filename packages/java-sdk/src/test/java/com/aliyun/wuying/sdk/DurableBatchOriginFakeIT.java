package com.aliyun.wuying.sdk;

import static com.aliyun.wuying.sdk.ClientFakeIT.get;
import static com.aliyun.wuying.sdk.internal.protocol.JsonValues.*;

import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.aliyun.wuying.sdk.internal.transport.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.nio.file.Path;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;

class DurableBatchOriginFakeIT {
    @TempDir Path temp;
    private static final String CONVERSATION = String.join("", Collections.nCopies(64, "a"));
    private static final String GROUP = "agv_" + CONVERSATION;
    private static final Map<String, Object> DATA = Collections.singletonMap("type", "own-event");

    private AgMessageClient client(ClientFakeIT.Peer peer, SqliteTransportStore store) {
        return HostTestFactory.create(
                AgMessageConfig.builder(peer.server.url("/").toString())
                        .role(AgMessageConfig.Role.MACHINE)
                        .disableControlRelay(true)
                        .build(),
                c -> new AgMessageClient.Credential("human", "secret"),
                store,
                peer.environment());
    }

    private static JsonNode record(int seq, String id, String sender, Object data) {
        return object(
                "seq",
                String.valueOf(seq),
                "messageId",
                "server-" + seq,
                "clientMessageId",
                id,
                "senderUserId",
                sender,
                "data",
                data);
    }

    private static void applied(AgMessageClient client, CallContext ctx, String seq)
            throws Exception {
        HostFakeIT.waitFor(
                () -> {
                    try {
                        return seq.equals(get(client.getGroupSyncState(GROUP, ctx)).appliedSeq);
                    } catch (Exception e) {
                        throw new AssertionError(e);
                    }
                });
        assertEquals(seq, get(client.getGroupSyncState(GROUP, ctx)).receivedSeq);
        assertNotNull(get(client.loadDurableMessage(GROUP, seq, ctx)));
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void ownBatchEchoIsLocalForLiveAndHistoryWhileMatchingRemoteMessagesStillDispatch(
            boolean history) throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("origin.db"));
                CallContext ctx = CallContext.defaults()) {
            peer.conversation = CONVERSATION;
            try (AgMessageClient client = client(peer, store)) {
                List<String> received = new CopyOnWriteArrayList<>(),
                        durable = new CopyOnWriteArrayList<>();
                client.onReceived(message -> received.add((String) message.get("clientMessageId")));
                client.onDurableMessage(
                        (c, message) -> durable.add((String) message.get("clientMessageId")));
                get(client.connect(ctx));
                get(client.waitReady(ctx));
                get(client.publishDurable(GROUP, "own-message", DATA, ctx));
                peer.records.add(record(1, "own-message", "human", DATA));
                if (history) get(client.syncGroup(GROUP, ctx));
                else peer.push();
                applied(client, ctx, "1");
                assertTrue(received.isEmpty());
                assertTrue(durable.isEmpty());
                // Same verified sender is insufficient without a matching local envelope.
                peer.records.add(record(2, "remote-message", "human", DATA));
                peer.push();
                applied(client, ctx, "2");
                // A different sender cannot borrow our local client ID and hash.
                peer.records.add(record(3, "own-message", "other-user", DATA));
                peer.push();
                applied(client, ctx, "3");
                // The same ID with different data is also remote, rather than a self echo.
                peer.records.add(
                        record(
                                4,
                                "own-message",
                                "human",
                                Collections.singletonMap("type", "different-event")));
                peer.push();
                applied(client, ctx, "4");
                HostFakeIT.waitFor(() -> received.size() == 3 && durable.size() == 3);
                assertEquals(
                        Arrays.asList("remote-message", "own-message", "own-message"), received);
                assertEquals(received, durable);
                assertEquals(1, peer.publishes.get());
                assertNull(peer.failure.get());
            }
        }
    }

    @Test
    void echoBeforeBatchReceiptIsLocalWithoutChangingUnknownBatchRecovery() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("early.db"));
                CallContext ctx = CallContext.defaults();
                CallContext publishContext = CallContext.withTimeout(Duration.ofSeconds(3))) {
            peer.conversation = CONVERSATION;
            AtomicReference<JsonNode> sent = new AtomicReference<>();
            CountDownLatch echo = new CountDownLatch(1);
            peer.groupHandlers.put(
                    "durable_batch_publish_v1",
                    (socket, frame) -> {
                        sent.set(frame.deepCopy());
                        peer.publishes.incrementAndGet();
                        peer.records.add(record(1, "own-message", "human", DATA));
                        peer.push();
                        echo.countDown();
                    });
            try (AgMessageClient client = client(peer, store)) {
                AtomicInteger received = new AtomicInteger(), durable = new AtomicInteger();
                client.onReceived(message -> received.incrementAndGet());
                client.onDurableMessage((c, message) -> durable.incrementAndGet());
                get(client.connect(ctx));
                get(client.waitReady(ctx));
                CompletionStage<Map<String, Object>> publishing =
                        client.publishDurable(GROUP, "own-message", DATA, publishContext);
                assertTrue(echo.await(2, TimeUnit.SECONDS));
                applied(client, ctx, "1");
                assertEquals(0, received.get());
                assertEquals(0, durable.get());
                publishContext.cancel();
                BusinessException error =
                        BusinessService.unwrap(
                                assertThrows(ExecutionException.class, () -> get(publishing)));
                assertEquals("PERSISTENCE_UNKNOWN", error.getCode());
                assertEquals("unknown", error.getOutcome());
                assertEquals(
                        "unknown",
                        get(client.getPublishState(GROUP, "own-message", ctx)).get("state"));
                JsonNode request = sent.get().path("request");
                ObjectNode result = ((ObjectNode) request).deepCopy();
                result.put("state", "accepted");
                ArrayNode items = Json.array();
                for (JsonNode item : request.path("items"))
                    items.add(
                            object(
                                    "clientMessageId",
                                    item.path("clientMessageId"),
                                    "serverMessageId",
                                    "server-own-message"));
                result.set("items", items);
                peer.sendGroup(
                        peer.groupSocket,
                        object(
                                "t",
                                "call_result",
                                "frameId",
                                sent.get().path("frameId"),
                                "operation",
                                "durable_batch_publish_v1",
                                "result",
                                result));
                HostFakeIT.waitFor(
                        () -> {
                            try {
                                return "accepted"
                                        .equals(
                                                get(client.getPublishState(
                                                                GROUP, "own-message", ctx))
                                                        .get("state"));
                            } catch (Exception e) {
                                throw new AssertionError(e);
                            }
                        });
                assertEquals(1, peer.publishes.get());
                assertEquals(0, received.get());
                assertEquals(0, durable.get());
                assertFalse(request.toString().contains("queueIdentity"));
                assertNull(peer.failure.get());
            }
        }
    }
}
