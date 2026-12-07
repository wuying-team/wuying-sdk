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
import java.util.function.Function;

class DurableBatchCancellationFakeIT {
    @TempDir Path temp;
    private static final String GROUP = "agv_" + String.join("", Collections.nCopies(64, "a"));

    private AgMessageClient client(ClientFakeIT.Peer peer, TransportStore store) {
        return HostTestFactory.create(
                AgMessageConfig.builder(peer.server.url("/").toString())
                        .role(AgMessageConfig.Role.MACHINE)
                        .receiveMode(AgMessageConfig.ReceiveMode.PUBLISH_ONLY)
                        .disableControlRelay(true)
                        .build(),
                c -> new AgMessageClient.Credential("human", "secret"),
                store,
                peer.environment());
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void publicCancelAndTimeoutWaitForDefiniteQueueDecision(boolean timeout) throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore sqlite = new SqliteTransportStore(temp.resolve("cancel.db"));
                CallContext fresh = CallContext.defaults()) {
            AtomicReference<CallContext> publishContext = new AtomicReference<>();
            AtomicBoolean cancelled = new AtomicBoolean();
            TransportStore store =
                    new TransportStore() {
                        public <T> T transaction(
                                CallContext context, Function<Transaction, T> operation) {
                            AtomicBoolean queued = new AtomicBoolean();
                            T result =
                                    sqlite.transaction(
                                            context,
                                            tx ->
                                                    operation.apply(
                                                            new Transaction() {
                                                                public byte[] get(
                                                                        String scope, String key) {
                                                                    return tx.get(scope, key);
                                                                }

                                                                public void put(
                                                                        String scope,
                                                                        String key,
                                                                        byte[] value) {
                                                                    tx.put(scope, key, value);
                                                                    if (key.startsWith("queue/")
                                                                            && scope.contains(
                                                                                    "/ordered/"))
                                                                        queued.set(true);
                                                                }

                                                                public void remove(
                                                                        String scope, String key) {
                                                                    tx.remove(scope, key);
                                                                }

                                                                public Map<String, byte[]> scan(
                                                                        String scope,
                                                                        String prefix) {
                                                                    return tx.scan(scope, prefix);
                                                                }
                                                            }));
                            if (queued.get() && cancelled.compareAndSet(false, true)) {
                                CallContext caller = publishContext.get();
                                if (timeout)
                                    while (caller.remainingNanos() > 0)
                                        java.util.concurrent.locks.LockSupport.parkNanos(
                                                TimeUnit.MILLISECONDS.toNanos(1));
                                else caller.cancel();
                            }
                            return result;
                        }

                        public void close() {}
                    };
            try (AgMessageClient client = client(peer, store)) {
                get(client.connect(fresh));
                try (CallContext context =
                        CallContext.withTimeout(Duration.ofMillis(timeout ? 300 : 3000))) {
                    publishContext.set(context);
                    BusinessException error =
                            BusinessService.unwrap(
                                    assertThrows(
                                            ExecutionException.class,
                                            () ->
                                                    get(
                                                            client.publishDurable(
                                                                    GROUP,
                                                                    "message",
                                                                    Collections.singletonMap(
                                                                            "type", "event"),
                                                                    context))));
                    assertEquals(timeout ? "TIMEOUT" : "CANCELLED", error.getCode());
                    assertEquals("not_started", error.getOutcome());
                    assertTrue(cancelled.get());
                }
                assertEquals(0, peer.publishes.get());
                assertEquals(
                        "not_accepted",
                        get(client.getPublishState(GROUP, "message", fresh)).get("state"));
                Map<String, Object> receipt =
                        get(
                                client.publishDurable(
                                        GROUP,
                                        "message",
                                        Collections.singletonMap("type", "event"),
                                        fresh));
                assertEquals("accepted", receipt.get("state"));
                assertFalse(receipt.containsKey("queueIdentity"));
                assertEquals(1, peer.publishes.get());
                assertNull(peer.failure.get());
            }
        }
    }

    @Test
    void publicCancellationAfterFreezeRetainsOriginalWireUntilAccepted() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("frozen.db"));
                CallContext fresh = CallContext.defaults();
                CallContext context = CallContext.withTimeout(Duration.ofSeconds(3))) {
            AtomicReference<JsonNode> sent = new AtomicReference<>();
            CountDownLatch received = new CountDownLatch(1);
            peer.groupHandlers.put(
                    "durable_batch_publish_v1",
                    (socket, frame) -> {
                        sent.set(frame.deepCopy());
                        peer.publishes.incrementAndGet();
                        received.countDown();
                    });
            try (AgMessageClient client = client(peer, store)) {
                get(client.connect(fresh));
                CompletionStage<Map<String, Object>> published =
                        client.publishDurable(
                                GROUP,
                                "message",
                                Collections.singletonMap("type", "event"),
                                context);
                assertTrue(received.await(2, TimeUnit.SECONDS));
                context.cancel();
                BusinessException error =
                        BusinessService.unwrap(
                                assertThrows(ExecutionException.class, () -> get(published)));
                assertEquals("PERSISTENCE_UNKNOWN", error.getCode());
                assertEquals("unknown", error.getOutcome());
                assertEquals(
                        "unknown",
                        get(client.getPublishState(GROUP, "message", fresh)).get("state"));
                JsonNode request = sent.get().path("request");
                assertFalse(request.toString().contains("queueIdentity"));
                ObjectNode result = ((ObjectNode) request).deepCopy();
                result.put("state", "accepted");
                ArrayNode items = Json.array();
                for (JsonNode item : request.path("items"))
                    items.add(
                            object(
                                    "clientMessageId",
                                    item.path("clientMessageId"),
                                    "serverMessageId",
                                    "server-" + text(item, "clientMessageId")));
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
                                                get(client.getPublishState(GROUP, "message", fresh))
                                                        .get("state"));
                            } catch (Exception e) {
                                return false;
                            }
                        });
                assertEquals(1, peer.publishes.get());
                assertNull(peer.failure.get());
            }
        }
    }
}
