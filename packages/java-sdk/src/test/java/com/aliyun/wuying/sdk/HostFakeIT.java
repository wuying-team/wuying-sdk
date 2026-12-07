package com.aliyun.wuying.sdk;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.model.*;
import com.aliyun.wuying.sdk.internal.transport.*;
import com.fasterxml.jackson.databind.JsonNode;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import java.util.function.BooleanSupplier;

class HostFakeIT {
    @TempDir Path temp;

    static void waitFor(BooleanSupplier ready) throws Exception {
        long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        while (!ready.getAsBoolean() && System.nanoTime() < end) {
            Thread.sleep(10);
        }
        assertTrue(ready.getAsBoolean());
    }

    @Test
    void relayOnlyHostDurablyDeduplicatesAndRetainsStoreOwnership() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("host.db"));
                CallContext context = CallContext.withTimeout(Duration.ofSeconds(30))) {
            AgMessageConfig config =
                    AgMessageConfig.builder(peer.server.url("/").toString())
                            .disableGroupMessage(true)
                            .acceptSyncRequests(true)
                            .build();
            AtomicInteger executions = new AtomicInteger();
            List<String> errors = new CopyOnWriteArrayList<>();
            try (AgMessageClient client =
                    HostTestFactory.create(
                            config,
                            c -> new AgMessageClient.Credential("human", "im-secret"),
                            store,
                            peer.environment())) {
                client.onError(e -> errors.add(e.getCode()));
                client.onRelayRequest(
                        (c, request) -> {
                            executions.incrementAndGet();
                            return Collections.singletonMap("ok", true);
                        });
                ClientFakeIT.get(client.connect(context));
                ClientFakeIT.get(client.waitRelayReady(context));
                assertEquals(0, peer.groupHellos.get());
                long now = System.currentTimeMillis();
                JsonNode delivery =
                        object(
                                "version",
                                1,
                                "type",
                                "delivery",
                                "requestId",
                                "host-request",
                                "deliveryId",
                                "host-delivery",
                                "targetUserId",
                                "human",
                                "senderUserId",
                                "remote",
                                "groupId",
                                "relay-group",
                                "mode",
                                "sync",
                                "timeoutMs",
                                30000,
                                "timeoutPolicy",
                                "continue",
                                "deadlineAt",
                                now + 30000,
                                "dedupEpoch",
                                "epoch",
                                "issuedAt",
                                now,
                                "acceptedAt",
                                now,
                                "persist",
                                false,
                                "allowHistoryPull",
                                false,
                                "data",
                                object("opaque", "request"));
                peer.sendRelay(peer.relaySocket, delivery);
                waitFor(() -> peer.releases.get() == 1);
                peer.sendRelay(peer.relaySocket, delivery);
                waitFor(() -> peer.hostResponses.get() == 2);
                assertEquals(1, executions.get());
                assertTrue(errors.isEmpty(), errors.toString());
            }
            assertNotNull(
                    store.transaction(
                            context,
                            tx -> {
                                byte[] value =
                                        "\"host still owns store\""
                                                .getBytes(java.nio.charset.StandardCharsets.UTF_8);
                                tx.put("host", "ownership", value);
                                return tx.get("host", "ownership");
                            }));
            assertNull(peer.failure.get());
        }
    }

    @Test
    void machinePublishOnlyDeclaresRoleWithoutDownloadingInbox() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("publish.db"));
                CallContext ctx = CallContext.defaults()) {
            AgMessageConfig config =
                    AgMessageConfig.builder(peer.server.url("/").toString())
                            .role(AgMessageConfig.Role.MACHINE)
                            .durableBatch(false)
                            .receiveMode(AgMessageConfig.ReceiveMode.PUBLISH_ONLY)
                            .disableControlRelay(true)
                            .build();
            try (AgMessageClient client =
                    HostTestFactory.create(
                            config,
                            c -> new AgMessageClient.Credential("human", "im-secret"),
                            store,
                            peer.environment())) {
                ClientFakeIT.get(client.connect(ctx));
                ClientFakeIT.get(client.waitReady(ctx));
                assertEquals(1, peer.groupHellos.get());
                assertEquals(0, peer.relayHellos.get());
                assertTrue(ClientFakeIT.get(client.listGroupSyncStates(ctx)).isEmpty());
            }
            assertNull(peer.failure.get());
        }
    }

    static JsonNode delivery(String id, boolean sync) {
        long now = System.currentTimeMillis();
        com.fasterxml.jackson.databind.node.ObjectNode frame =
                object(
                        "version",
                        1,
                        "type",
                        "delivery",
                        "requestId",
                        id,
                        "deliveryId",
                        id,
                        "targetUserId",
                        "human",
                        "senderUserId",
                        "remote",
                        "groupId",
                        "relay-group",
                        "mode",
                        sync ? "sync" : "async",
                        "dedupEpoch",
                        "epoch",
                        "issuedAt",
                        now,
                        "acceptedAt",
                        now,
                        "persist",
                        false,
                        "allowHistoryPull",
                        false,
                        "data",
                        object("opaque", "request"));
        if (sync) {
            frame.put("timeoutMs", 30000)
                    .put("timeoutPolicy", "continue")
                    .put("deadlineAt", now + 30000);
        }
        return frame;
    }

    static JsonNode cancel(String id) {
        return object(
                "version",
                1,
                "type",
                "cancel",
                "frameId",
                "cancel-" + id,
                "deliveryId",
                id,
                "requestId",
                id,
                "reason",
                "caller",
                "data",
                null);
    }

    AgMessageClient relay(ClientFakeIT.Peer peer, SqliteTransportStore store) {
        return HostTestFactory.create(
                AgMessageConfig.builder(peer.server.url("/").toString())
                        .disableGroupMessage(true)
                        .acceptSyncRequests(true)
                        .build(),
                c -> new AgMessageClient.Credential("human", "im-secret"),
                store,
                peer.environment());
    }

    @Test
    void asyncHandlerReturnsCreditWithoutSendingBusinessResponse() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("async.db"));
                AgMessageClient client = relay(peer, store);
                CallContext ctx = CallContext.defaults()) {
            AtomicInteger executions = new AtomicInteger();
            client.onRelayMessage((c, r) -> executions.incrementAndGet());
            ClientFakeIT.get(client.connect(ctx));
            ClientFakeIT.get(client.waitRelayReady(ctx));
            peer.sendRelay(peer.relaySocket, delivery("async", false));
            waitFor(() -> peer.releases.get() == 1);
            assertEquals(1, executions.get());
            assertEquals(0, peer.hostResponses.get());
            assertNull(peer.failure.get());
        }
    }

    @Test
    void successfulHandlerIgnoringCancelReportsTooLate() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store =
                        new SqliteTransportStore(temp.resolve("cancel-late.db"));
                AgMessageClient client = relay(peer, store);
                CallContext ctx = CallContext.defaults()) {
            CountDownLatch entered = new CountDownLatch(1), cancelled = new CountDownLatch(1);
            client.onRelayRequest(
                    (c, r) -> {
                        try (AutoCloseable registration = c.onCancel(cancelled::countDown)) {
                            entered.countDown();
                            assertTrue(cancelled.await(5, TimeUnit.SECONDS));
                            return Collections.singletonMap("completed", true);
                        } catch (Exception e) {
                            throw new AssertionError(e);
                        }
                    });
            ClientFakeIT.get(client.connect(ctx));
            ClientFakeIT.get(client.waitRelayReady(ctx));
            peer.sendRelay(peer.relaySocket, delivery("late", true));
            assertTrue(entered.await(5, TimeUnit.SECONDS));
            peer.sendRelay(peer.relaySocket, cancel("late"));
            waitFor(() -> peer.releases.get() == 1);
            assertEquals("too_late", peer.cancelState);
            assertEquals(1, peer.hostResponses.get());
        }
    }

    @Test
    void queuedCancellationPreventsInvocationAndConfirmsOnlyAfterWorker() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store =
                        new SqliteTransportStore(temp.resolve("cancel-queue.db"));
                AgMessageClient client = relay(peer, store);
                CallContext ctx = CallContext.defaults()) {
            CountDownLatch occupied = new CountDownLatch(8), release = new CountDownLatch(1);
            AtomicInteger executions = new AtomicInteger();
            client.onRelayRequest(
                    (c, r) -> {
                        executions.incrementAndGet();
                        occupied.countDown();
                        try {
                            assertTrue(release.await(5, TimeUnit.SECONDS));
                        } catch (InterruptedException e) {
                            Thread.currentThread().interrupt();
                        }
                        return Collections.singletonMap("ok", true);
                    });
            ClientFakeIT.get(client.connect(ctx));
            ClientFakeIT.get(client.waitRelayReady(ctx));
            try {
                for (int n = 0; n < 8; n++) {
                    peer.sendRelay(peer.relaySocket, delivery("occupy-" + n, true));
                }
                assertTrue(occupied.await(5, TimeUnit.SECONDS));
                peer.sendRelay(peer.relaySocket, delivery("queued", true));
                peer.sendRelay(peer.relaySocket, cancel("queued"));
                waitFor(() -> HostTestFactory.cancellationObserved(client, "queued"));
                release.countDown();
                waitFor(() -> peer.releases.get() == 9);
                assertEquals(8, executions.get());
                assertEquals("cancelled", peer.cancelState);
                assertEquals(8, peer.hostResponses.get());
            } finally {
                release.countDown();
            }
        }
    }

    @Test
    void lostFirstResponseAckRetriesSameResponseWithoutReexecuting() throws Exception {
        ackLoss(1, 2);
    }

    @Test
    void lostAllResponseAcksStillReturnCreditAndDoNotReexecute() throws Exception {
        ackLoss(3, 3);
    }

    private void ackLoss(int drops, int expected) throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store =
                        new SqliteTransportStore(temp.resolve("ack" + drops + ".db"));
                AgMessageClient client = relay(peer, store);
                CallContext ctx = CallContext.defaults()) {
            peer.ackDrops.set(drops);
            AtomicInteger executions = new AtomicInteger();
            client.onRelayRequest(
                    (c, r) -> {
                        executions.incrementAndGet();
                        return Collections.singletonMap("ok", true);
                    });
            ClientFakeIT.get(client.connect(ctx));
            ClientFakeIT.get(client.waitRelayReady(ctx));
            peer.sendRelay(peer.relaySocket, delivery("ack", true));
            waitFor(() -> peer.releases.get() == 1);
            assertEquals(1, executions.get());
            assertEquals(expected, peer.hostResponses.get());
        }
    }

    @Test
    void durableApplicationWaitsForHandlerRegistrationAndPausesAfterUnsubscribe() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("apply.db"));
                CallContext ctx = CallContext.defaults()) {
            peer.conversation = "seed";
            peer.row(
                    "conversation",
                    "seed",
                    object(
                            "op",
                            "upsert",
                            "conversation_id",
                            "seed",
                            "conversation_role",
                            "primary",
                            "name",
                            "Seed"));
            AgMessageConfig config =
                    AgMessageConfig.builder(peer.server.url("/").toString())
                            .role(AgMessageConfig.Role.MACHINE)
                            .durableBatch(false)
                            .disableControlRelay(true)
                            .build();
            try (AgMessageClient client =
                    HostTestFactory.create(
                            config,
                            c -> new AgMessageClient.Credential("human", "secret"),
                            store,
                            peer.environment())) {
                ClientFakeIT.get(client.connect(ctx));
                waitFor(
                        () -> {
                            try {
                                List<GroupSyncState> states =
                                        ClientFakeIT.get(client.listGroupSyncStates(ctx));
                                return !states.isEmpty()
                                        && states.get(0).receivedSeq.equals("1")
                                        && states.get(0).appliedSeq.equals("0");
                            } catch (Exception e) {
                                throw new AssertionError(e);
                            }
                        });
                AtomicInteger applied = new AtomicInteger();
                Subscription subscription = client.onDurable((c, r) -> applied.incrementAndGet());
                ClientFakeIT.get(client.waitReady(ctx));
                assertEquals(1, applied.get());
                subscription.unsubscribe();
                peer.row(
                        "turn",
                        "turn",
                        object(
                                "op",
                                "upsert",
                                "conversation_id",
                                "seed",
                                "turn_id",
                                "turn",
                                "status",
                                "completed"));
                peer.push();
                waitFor(
                        () -> {
                            try {
                                GroupSyncState state =
                                        ClientFakeIT.get(client.listGroupSyncStates(ctx)).get(0);
                                return state.receivedSeq.equals("2")
                                        && state.appliedSeq.equals("1");
                            } catch (Exception e) {
                                throw new AssertionError(e);
                            }
                        });
                assertEquals(1, applied.get());
            }
        }
    }

    @Test
    void managementSummaryWithoutMembershipIsSuccessfulAndCloseRevokesKnownGeneration()
            throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("summary.db"));
                CallContext ctx = CallContext.defaults()) {
            AgMessageConfig config =
                    AgMessageConfig.builder(peer.server.url("/").toString())
                            .role(AgMessageConfig.Role.MACHINE)
                            .durableBatch(false)
                            .receiveMode(AgMessageConfig.ReceiveMode.PUBLISH_ONLY)
                            .disableControlRelay(true)
                            .build();
            try (AgMessageClient client =
                    HostTestFactory.create(
                            config,
                            c -> new AgMessageClient.Credential("human", "secret"),
                            store,
                            peer.environment())) {
                ClientFakeIT.get(client.connect(ctx));
                ClientFakeIT.get(client.waitReady(ctx));
                assertEquals(
                        "agv_summary",
                        ClientFakeIT.get(
                                        client.createVirtualGroup(
                                                Collections.singletonMap(
                                                        "conversationId", "summary"),
                                                ctx))
                                .get("groupId"));
                ClientFakeIT.get(client.getVirtualGroup("agv_summary", ctx));
                assertEquals(1, ClientFakeIT.get(client.listGroupSyncStates(ctx)).size());
                ClientFakeIT.get(client.closeVirtualGroup("agv_summary", 1, ctx));
                assertEquals(
                        "revoked", ClientFakeIT.get(client.listGroupSyncStates(ctx)).get(0).state);
            }
        }
    }

    @Test
    void incorrectWelcomeIdentityCannotSendQueuedPublishPayload() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("identity.db"));
                CallContext ctx = CallContext.defaults()) {
            peer.welcomeUser = "wrong-owner";
            AgMessageConfig config =
                    AgMessageConfig.builder(peer.server.url("/").toString())
                            .receiveMode(AgMessageConfig.ReceiveMode.PUBLISH_ONLY)
                            .disableControlRelay(true)
                            .build();
            try (AgMessageClient client =
                            HostTestFactory.create(
                                    config,
                                    c -> new AgMessageClient.Credential("human", "secret"),
                                    store,
                                    peer.environment());
                    CallContext publish = CallContext.withTimeout(Duration.ofMillis(200))) {
                ClientFakeIT.get(client.connect(ctx));
                assertThrows(
                        ExecutionException.class,
                        () ->
                                ClientFakeIT.get(
                                        client.publish(
                                                "agv_group",
                                                "client",
                                                Collections.singletonMap("type", "private-payload"),
                                                "durable",
                                                publish)));
                assertEquals(0, peer.publishes.get());
            }
        }
    }

    @Test
    void presenceUsesFrozenTargetUserIdsField() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("presence.db"));
                AgMessageClient client = relay(peer, store);
                CallContext ctx = CallContext.defaults()) {
            ClientFakeIT.get(client.connect(ctx));
            ClientFakeIT.get(client.waitRelayReady(ctx));
            assertEquals(
                    "presence_state",
                    ClientFakeIT.get(client.relayPresence(Collections.singletonList("remote"), ctx))
                            .get("type"));
            assertNull(peer.failure.get());
        }
    }
}
