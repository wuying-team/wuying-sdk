package com.aliyun.wuying.sdk.internal.admin;

import static com.aliyun.wuying.sdk.internal.admin.TestMessages.message;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotSame;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Arrays;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

class SubscriptionTest {

    private static final String NAMESPACE = "admin-test-ns";
    private static final String TARGET = "u1";

    private FakeAdminTransport transport;
    private MemoryCursorStore cursorStore;
    private AdminImClient client;

    @BeforeEach
    void setUp() {
        transport = new FakeAdminTransport();
        cursorStore = new MemoryCursorStore();
        client = AdminImClient.builder()
                .transport(transport)
                .tokenProvider(() -> AdminToken.of("unit-test-token"))
                .cursorStore(NAMESPACE, cursorStore)
                .build();
    }

    @AfterEach
    void tearDown() {
        client.close();
    }

    @Test
    void initialServerBoundaryBackfillsBeforeLiveDelivery() {
        String groupId = "agv_initial_backfill";
        transport.setMessages(groupId, 1, 2, 3);
        CopyOnWriteArrayList<Long> delivered = new CopyOnWriteArrayList<>();

        GroupSubscription subscription =
                client.subscribeGroup(TARGET, groupId, message -> delivered.add(message.seq()));
        TestAwait.await("subscription opened", () -> transport.latest(groupId) != null);
        transport.latest(groupId).ack(4);

        TestAwait.await("initial backfill", () -> delivered.equals(Arrays.asList(1L, 2L, 3L)));
        TestAwait.await(
                "initial backfill cursor",
                () -> Long.valueOf(3L).equals(cursorStore.value(NAMESPACE, TARGET, groupId)));
        TestAwait.await("active after backfill",
                () -> subscription.state() == GroupSubscriptionState.ACTIVE);

        transport.latest(groupId).push(message(groupId, 4));
        TestAwait.await("live message after backfill",
                () -> delivered.equals(Arrays.asList(1L, 2L, 3L, 4L)));
        TestAwait.await(
                "live cursor after backfill",
                () -> Long.valueOf(4L).equals(cursorStore.value(NAMESPACE, TARGET, groupId)));
    }

    @Test
    void repeatedPreAckDisconnectsPauseInsteadOfReconnectStorm() {
        String groupId = "agv_preack_backoff";
        GroupSubscription subscription = client.subscribeGroup(TARGET, groupId, message -> { });
        TestAwait.await("first connection", () -> transport.openCount(groupId) == 1);
        transport.disconnectAll();
        TestAwait.await("one reconnect", () -> transport.openCount(groupId) == 2);
        transport.disconnectAll();
        TestAwait.await("paused after repeated pre-ack disconnect",
                () -> subscription.state() == GroupSubscriptionState.PAUSED);
        assertEquals(2, transport.openCount(groupId));
        assertEquals(SubscriptionPauseReason.TRANSPORT_ERROR, subscription.pause().get().reason());
    }

    @Test
    void lateInitialOpenCannotReplaceTheAlreadyActiveReconnect() {
        String groupId = "agv_initial_open_race";
        CountDownLatch replacementStarted = new CountDownLatch(1);
        AtomicInteger opens = new AtomicInteger();
        AtomicReference<FakeAdminTransport.FakeSubscription> initial = new AtomicReference<>();
        AtomicReference<SubscriptionTransportListener> initialListener = new AtomicReference<>();

        try (AdminImClient racing = subscriptionClient((token, request, callback) -> {
            FakeAdminTransport.FakeSubscription opened =
                    (FakeAdminTransport.FakeSubscription) transport.openSubscription(token, request, callback);
            if (opens.incrementAndGet() == 1) {
                initial.set(opened);
                initialListener.set(callback);
                callback.onDisconnected(new IOException("disconnected before initial open returned"));
                awaitLatch(replacementStarted);
            } else {
                opened.ack(1);
            }
            return opened;
        })) {
            GroupSubscription subscription = racing.subscribeGroup(TARGET, groupId, message -> { },
                    new GroupSubscriptionListener() {
                        @Override
                        public void onStarted(GroupSubscription value) {
                            replacementStarted.countDown();
                        }
                    });
            TestAwait.await("replacement active",
                    () -> subscription.state() == GroupSubscriptionState.ACTIVE);
            assertEquals(2, opens.get());
            assertTrue(initial.get().isClosed(), "late initial stream must be discarded");
            FakeAdminTransport.FakeSubscription replacement = transport.latest(groupId);
            assertNotSame(initial.get(), replacement);
            assertFalse(replacement.isClosed());

            initialListener.get().onAck(new SubscriptionAck("stale", 100));
            initialListener.get().onMessage(message(groupId, 100));
            initialListener.get().onDisconnected(new AdminSdkException(
                    AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, "stale protocol failure"));
            initialListener.get().onTerminated(new SubscriptionTermination(
                    SubscriptionTerminationReason.AUTHORIZATION_REVOKED, "stale terminal"));
            replacement.push(message(groupId, 1));
            TestAwait.await("replacement commits after stale callbacks",
                    () -> subscription.lastCommittedSeq() == 1L);

            subscription.close();
            assertTrue(replacement.isClosed(), "close must release the current replacement");
            TestAwait.await("replacement stopped",
                    () -> subscription.state() == GroupSubscriptionState.STOPPED);
            assertEquals(Long.valueOf(1L), cursorStore.value(NAMESPACE, TARGET, groupId));
        }
    }

    @Test
    void repeatedPostAckRetryableDisconnectsPauseUntilExplicitResume() {
        String groupId = "agv_postack_retry_budget";
        AtomicInteger opens = new AtomicInteger();
        AtomicInteger pauses = new AtomicInteger();
        try (AdminImClient retrying = subscriptionClient((token, request, callback) -> {
            if (opens.incrementAndGet() > 6) {
                throw new IllegalStateException("automatic reconnect budget was not bounded");
            }
            FakeAdminTransport.FakeSubscription opened =
                    (FakeAdminTransport.FakeSubscription) transport.openSubscription(token, request, callback);
            opened.ack(1);
            callback.onDisconnected(new AdminSdkException(
                    AdminSdkException.ErrorCode.TRANSPORT_ERROR, "retryable after ACK", true));
            return opened;
        })) {
            GroupSubscription subscription = retrying.subscribeGroup(TARGET, groupId, message -> { },
                    new GroupSubscriptionListener() {
                        @Override
                        public void onPaused(GroupSubscription value, SubscriptionPause pause) {
                            pauses.incrementAndGet();
                        }
                    });
            TestAwait.await("post-ack failures pause",
                    () -> subscription.state() == GroupSubscriptionState.PAUSED && pauses.get() == 1);
            assertEquals(2, opens.get(), "ACK must not reset the reconnect budget");
            assertTrue(transport.latest(groupId).isClosed());
            assertNull(cursorStore.value(NAMESPACE, TARGET, groupId));

            subscription.resume();
            TestAwait.await("explicit resume has another bounded attempt",
                    () -> subscription.state() == GroupSubscriptionState.PAUSED && pauses.get() == 2);
            assertEquals(4, opens.get());
            assertEquals(SubscriptionPauseReason.TRANSPORT_ERROR, subscription.pause().get().reason());
            assertEquals(0L, subscription.lastCommittedSeq());
        }
    }

    @ParameterizedTest
    @EnumSource(value = AdminSdkException.ErrorCode.class,
            names = {"TRANSPORT_ERROR", "AUTHORIZATION_DENIED"})
    void nonRetryablePostAckDisconnectRequiresExplicitResume(AdminSdkException.ErrorCode code) {
        String groupId = "agv_nonretryable_disconnect_" + code.name();
        AtomicInteger opens = new AtomicInteger();
        try (AdminImClient paused = subscriptionClient((token, request, callback) -> {
            FakeAdminTransport.FakeSubscription opened =
                    (FakeAdminTransport.FakeSubscription) transport.openSubscription(token, request, callback);
            opened.ack(1);
            if (opens.incrementAndGet() == 1) {
                callback.onDisconnected(new AdminSdkException(
                        code, "permanent transport failure", false));
            }
            return opened;
        })) {
            GroupSubscription subscription = paused.subscribeGroup(TARGET, groupId, message -> { });
            TestAwait.await("permanent transport failure pauses",
                    () -> subscription.state() == GroupSubscriptionState.PAUSED);
            assertEquals(1, opens.get());
            assertTrue(transport.latest(groupId).isClosed());
            assertNull(cursorStore.value(NAMESPACE, TARGET, groupId));

            subscription.resume();
            TestAwait.await("manual resume after repair",
                    () -> subscription.state() == GroupSubscriptionState.ACTIVE);
            assertEquals(2, opens.get());
            transport.latest(groupId).push(message(groupId, 1));
            TestAwait.await("resumed transport commits",
                    () -> subscription.lastCommittedSeq() == 1L);
        }
    }

    @Test
    void successfulCursorCommitResetsTheDisconnectBudget() {
        String groupId = "agv_retry_progress";
        GroupSubscription subscription = subscribe(groupId, message -> { });
        transport.disconnectAll();
        TestAwait.await("first automatic reconnect", () -> transport.openCount(groupId) == 2);
        transport.latest(groupId).ack(1);
        transport.latest(groupId).push(message(groupId, 1));
        TestAwait.await("progress resets budget", () -> subscription.lastCommittedSeq() == 1L);

        transport.disconnectAll();
        TestAwait.await("new reconnect after progress", () -> transport.openCount(groupId) == 3);
        transport.latest(groupId).ack(2);
        TestAwait.await("active without further progress",
                () -> subscription.state() == GroupSubscriptionState.ACTIVE);
        transport.disconnectAll();
        TestAwait.await("second failure since progress pauses",
                () -> subscription.state() == GroupSubscriptionState.PAUSED);
        assertEquals(3, transport.openCount(groupId));
        assertEquals(Long.valueOf(1L), cursorStore.value(NAMESPACE, TARGET, groupId));
    }

    @Test
    void synchronousProtocolFailureDuringOpenStopsAndClosesTheLateStream() throws Exception {
        String groupId = "agv_sync_protocol_failure";
        CountDownLatch stopped = new CountDownLatch(1);
        AtomicReference<SubscriptionStopReason> reason = new AtomicReference<>();
        try (AdminImClient failing = subscriptionClient((token, request, callback) -> {
            SubscriptionStream opened = transport.openSubscription(token, request, callback);
            callback.onAck(new SubscriptionAck("before-failure", 1));
            callback.onDisconnected(new AdminSdkException(
                    AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, "invalid delivery after ACK", false));
            return opened;
        })) {
            AdminSdkException failure = assertThrows(AdminSdkException.class,
                    () -> failing.subscribeGroup(TARGET, groupId, message -> { },
                            new GroupSubscriptionListener() {
                                @Override
                                public void onStopped(GroupSubscription value,
                                        SubscriptionStopReason stoppedReason, String detail) {
                                    reason.set(stoppedReason);
                                    stopped.countDown();
                                }
                            }));
            assertEquals(AdminSdkException.ErrorCode.SUBSCRIPTION_STOPPED, failure.code());
            assertTrue(stopped.await(5, TimeUnit.SECONDS));
            assertEquals(SubscriptionStopReason.PROTOCOL_ERROR, reason.get());
            assertEquals(1, transport.openCount(groupId));
            assertTrue(transport.latest(groupId).isClosed());
            assertNull(cursorStore.value(NAMESPACE, TARGET, groupId));
        }
    }

    @Test
    void protocolDisconnectFencesQueuedMessagesAndClosesWhileHandlerIsRunning() throws Exception {
        String groupId = "agv_protocol_disconnect";
        CountDownLatch entered = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        AtomicInteger handled = new AtomicInteger();
        AtomicReference<SubscriptionTransportListener> callback = new AtomicReference<>();
        try (AdminImClient terminal = subscriptionClient((token, request, listener) -> {
            callback.set(listener);
            return transport.openSubscription(token, request, listener);
        })) {
            GroupSubscription subscription = terminal.subscribeGroup(TARGET, groupId, message -> {
                handled.incrementAndGet();
                entered.countDown();
                awaitLatch(release);
            });
            FakeAdminTransport.FakeSubscription stream = transport.latest(groupId);
            stream.ack(1);
            stream.push(message(groupId, 1));
            try {
                assertTrue(entered.await(5, TimeUnit.SECONDS));
                stream.push(message(groupId, 2));
                callback.get().onDisconnected(new AdminSdkException(
                        AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, "permanent failure", false));
                assertTrue(stream.isClosed(), "terminal disconnect must close before handler returns");
            } finally {
                release.countDown();
            }
            TestAwait.await("terminal disconnect stops",
                    () -> subscription.state() == GroupSubscriptionState.STOPPED
                            && subscription.stopReason().isPresent());
            assertEquals(SubscriptionStopReason.PROTOCOL_ERROR, subscription.stopReason().get());
            assertEquals(1, transport.openCount(groupId));
            assertEquals(1, handled.get());
            assertEquals(0L, subscription.lastCommittedSeq());
            assertNull(cursorStore.value(NAMESPACE, TARGET, groupId));
        }
    }

    @Test
    void closeReleasesStreamWhileHandlerIsRunningAndFencesItsCursorSave() throws Exception {
        String groupId = "agv_close_blocked_handler";
        CountDownLatch entered = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        AtomicInteger handled = new AtomicInteger();
        GroupSubscription subscription = subscribe(groupId, message -> {
            handled.incrementAndGet();
            entered.countDown();
            awaitLatch(release);
        });
        FakeAdminTransport.FakeSubscription stream = transport.latest(groupId);
        stream.push(message(groupId, 1));
        try {
            assertTrue(entered.await(5, TimeUnit.SECONDS));
            stream.push(message(groupId, 2));
            subscription.close();
            assertTrue(stream.isClosed(), "close must reclaim transport before handler returns");
        } finally {
            release.countDown();
        }
        TestAwait.await("closed actor stops",
                () -> subscription.state() == GroupSubscriptionState.STOPPED);
        assertEquals(1, handled.get());
        assertEquals(0L, subscription.lastCommittedSeq());
        assertNull(cursorStore.value(NAMESPACE, TARGET, groupId));
    }

    @Test
    void persistedWatermarkPullRecoversLastMessageWithoutAnyPush() {
        String groupId = "agv_lost_last_push";
        transport.setMessages(groupId, 1, 2);
        CopyOnWriteArrayList<Long> delivered = new CopyOnWriteArrayList<>();
        GroupSubscription subscription = client.subscribeGroup(
                TARGET, groupId, message -> delivered.add(message.seq()));
        FakeAdminTransport.FakeSubscription stream = transport.latest(groupId);
        stream.ack(1);
        TestAwait.await("active before lost push", () -> subscription.state() == GroupSubscriptionState.ACTIVE);
        stream.watermark(2);
        TestAwait.await("lost last push recovered from OTS",
                () -> delivered.equals(Arrays.asList(1L, 2L)));
        assertEquals(Long.valueOf(2L), cursorStore.value(NAMESPACE, TARGET, groupId));
        assertTrue(transport.backfillRequests.stream().allMatch(request -> request.limit() <= 100));
    }

    @Test
    void subscriptionStartsFromInjectedCursor() {
        String groupId = "agv_saved_cursor";
        cursorStore.values.put(new CursorKey(NAMESPACE, TARGET, groupId), 2L);
        transport.setMessages(groupId, 1, 2, 3);
        CopyOnWriteArrayList<Long> delivered = new CopyOnWriteArrayList<>();

        GroupSubscription subscription =
                client.subscribeGroup(TARGET, groupId, message -> delivered.add(message.seq()));
        TestAwait.await("subscription opened", () -> transport.latest(groupId) != null);
        assertEquals(2L, transport.latest(groupId).request().lastCommittedSeq());

        transport.latest(groupId).ack(3);
        TestAwait.await("active from saved cursor",
                () -> subscription.state() == GroupSubscriptionState.ACTIVE);
        transport.latest(groupId).push(message(groupId, 3));

        TestAwait.await("only message after saved cursor", () -> delivered.equals(Arrays.asList(3L)));
        TestAwait.await(
                "saved cursor advances to three",
                () -> Long.valueOf(3L).equals(cursorStore.value(NAMESPACE, TARGET, groupId)));
    }

    @Test
    void cursorStoreFailurePausesWithoutAdvancingCursor() {
        String groupId = "agv_cursor_store_failure";
        cursorStore.failSaves = true;
        CopyOnWriteArrayList<Long> delivered = new CopyOnWriteArrayList<>();

        GroupSubscription subscription = subscribe(
                groupId, message -> delivered.add(message.seq()));
        transport.latest(groupId).push(message(groupId, 1));

        TestAwait.await("pause on cursor save", () -> subscription.state() == GroupSubscriptionState.PAUSED);
        assertEquals(
                SubscriptionPauseReason.CURSOR_STORE_FAILURE,
                subscription.pause().get().reason());
        assertNull(cursorStore.value(NAMESPACE, TARGET, groupId));
        assertEquals(Arrays.asList(1L), delivered);

        cursorStore.failSaves = false;
        subscription.resume();
        TestAwait.await(
                "cursor committed after resume",
                () -> Long.valueOf(1L).equals(cursorStore.value(NAMESPACE, TARGET, groupId)));
        assertTrue(delivered.size() >= 2);
        assertEquals(1L, subscription.lastCommittedSeq());
    }

    @Test
    void receivesOnlyForExplicitlySubscribedGroup() {
        String subscribedGroup = "agv_explicit";
        String neverSubscribedGroup = "agv_never_subscribed";
        CopyOnWriteArrayList<Long> delivered = new CopyOnWriteArrayList<>();

        GroupSubscription subscription = subscribe(
                subscribedGroup, message -> delivered.add(message.seq()));

        assertEquals(1, transport.openCount(subscribedGroup));
        assertEquals(0, transport.openCount(neverSubscribedGroup));
        assertNull(transport.latest(neverSubscribedGroup));
        assertTrue(transport.backfillRequests.isEmpty());

        transport.latest(subscribedGroup).push(message(subscribedGroup, 1));
        TestAwait.await("first message", () -> delivered.equals(Arrays.asList(1L)));
        TestAwait.await(
                "first cursor",
                () -> Long.valueOf(1L).equals(
                        cursorStore.value(NAMESPACE, TARGET, subscribedGroup)));
    }

    @Test
    void deliversInOrderDeduplicatesAndRequestsBackfillAtGaps() {
        String groupId = "agv_order";
        transport.setMessages(groupId, 1, 2, 3, 4, 5, 6);
        CopyOnWriteArrayList<Long> delivered = new CopyOnWriteArrayList<>();

        GroupSubscription subscription = subscribe(
                groupId, message -> delivered.add(message.seq()));
        FakeAdminTransport.FakeSubscription stream = transport.latest(groupId);

        stream.push(message(groupId, 1));
        TestAwait.await("message 1", () -> delivered.equals(Arrays.asList(1L)));

        stream.push(message(groupId, 3));
        stream.push(message(groupId, 3));
        stream.push(message(groupId, 6));

        TestAwait.await("ordered delivery 1..6", () -> delivered.size() == 6);
        assertEquals(Arrays.asList(1L, 2L, 3L, 4L, 5L, 6L), delivered);
        TestAwait.await(
                "cursor at six",
                () -> Long.valueOf(6L).equals(cursorStore.value(NAMESPACE, TARGET, groupId)));
        assertTrue(transport.backfillRequests.stream().anyMatch(request ->
                request.afterSeq() == 1 && request.throughSeqInclusive() == 2));
        assertTrue(transport.backfillRequests.stream().anyMatch(request ->
                request.afterSeq() == 3 && request.throughSeqInclusive() == 5));
        assertTrue(transport.backfillRequests.stream().allMatch(request -> request.limit() <= 100));
        TestAwait.await("active", () -> subscription.state() == GroupSubscriptionState.ACTIVE);
    }

    @Test
    void handlerFailurePausesOnlyThatGroupAndResumesFromSameSeq() throws Exception {
        String failingGroup = "agv_handler_failure";
        String healthyGroup = "agv_handler_healthy";
        CountDownLatch handlerEntered = new CountDownLatch(1);
        CountDownLatch releaseHandler = new CountDownLatch(1);
        AtomicInteger attempts = new AtomicInteger();
        AtomicBoolean failOnce = new AtomicBoolean(true);
        AtomicReference<SubscriptionPause> pause = new AtomicReference<>();
        CopyOnWriteArrayList<Long> healthyDelivered = new CopyOnWriteArrayList<>();

        GroupSubscriptionListener listener = new GroupSubscriptionListener() {
            @Override
            public void onPaused(GroupSubscription subscription, SubscriptionPause value) {
                pause.set(value);
            }
        };

        GroupSubscription failing = subscribe(failingGroup, message -> {
            attempts.incrementAndGet();
            handlerEntered.countDown();
            if (!releaseHandler.await(5, TimeUnit.SECONDS)) {
                throw new IllegalStateException("test latch timed out");
            }
            if (failOnce.compareAndSet(true, false)) {
                throw new IllegalStateException("intentional handler failure");
            }
        }, listener);
        GroupSubscription healthy = subscribe(
                healthyGroup, message -> healthyDelivered.add(message.seq()));

        transport.latest(failingGroup).push(message(failingGroup, 1));
        assertTrue(handlerEntered.await(5, TimeUnit.SECONDS));

        transport.latest(healthyGroup).push(message(healthyGroup, 1));
        TestAwait.await("healthy group delivery", () -> healthyDelivered.equals(Arrays.asList(1L)));
        TestAwait.await(
                "healthy group cursor",
                () -> Long.valueOf(1L).equals(
                        cursorStore.value(NAMESPACE, TARGET, healthyGroup)));
        assertEquals(0L, failing.lastCommittedSeq());
        assertEquals(GroupSubscriptionState.ACTIVE, healthy.state());

        releaseHandler.countDown();
        TestAwait.await("failing group paused and listener observed",
                () -> failing.state() == GroupSubscriptionState.PAUSED && pause.get() != null);
        assertEquals(SubscriptionPauseReason.HANDLER_FAILURE, pause.get().reason());
        assertNull(cursorStore.value(NAMESPACE, TARGET, failingGroup));
        assertEquals(1, attempts.get());
        assertEquals(1L, healthy.lastCommittedSeq());

        failing.resume();
        TestAwait.await(
                "failing group cursor after resume",
                () -> Long.valueOf(1L).equals(
                        cursorStore.value(NAMESPACE, TARGET, failingGroup)));
        TestAwait.await("failing group active", () -> failing.state() == GroupSubscriptionState.ACTIVE);
        assertEquals(2, attempts.get());
        assertEquals(Arrays.asList(1L), healthyDelivered);
    }

    @Test
    void reconnectRestoresOnlyExplicitlySubscribedGroups() {
        String restoredGroup = "agv_reconnect_restored";
        String unsubscribedGroup = "agv_reconnect_unsubscribed";
        transport.setMessages(restoredGroup, 1, 2);
        CopyOnWriteArrayList<Long> delivered = new CopyOnWriteArrayList<>();

        GroupSubscription restored = subscribe(
                restoredGroup, message -> delivered.add(message.seq()));
        GroupSubscription unsubscribed = subscribe(unsubscribedGroup, message -> {
        });

        transport.latest(restoredGroup).push(message(restoredGroup, 1));
        transport.latest(unsubscribedGroup).push(message(unsubscribedGroup, 1));
        TestAwait.await(
                "first cursors",
                () -> cursorStore.value(NAMESPACE, TARGET, restoredGroup) != null
                        && cursorStore.value(NAMESPACE, TARGET, unsubscribedGroup) != null);

        client.unsubscribeGroup(unsubscribed);
        TestAwait.await(
                "unsubscribe stopped",
                () -> unsubscribed.state() == GroupSubscriptionState.STOPPED);
        assertEquals(
                SubscriptionStopReason.UNSUBSCRIBED,
                unsubscribed.stopReason().get());
        int unsubscribedOpens = transport.openCount(unsubscribedGroup);
        int restoredOpens = transport.openCount(restoredGroup);
        FakeAdminTransport.FakeSubscription oldStream = transport.latest(restoredGroup);

        transport.disconnectAll();

        TestAwait.await(
                "only the explicit group reconnects",
                () -> transport.openCount(restoredGroup) == restoredOpens + 1);
        FakeAdminTransport.FakeSubscription newStream = transport.latest(restoredGroup);
        assertNotSame(oldStream, newStream);
        assertEquals(1L, newStream.request().lastCommittedSeq());
        assertEquals(unsubscribedOpens, transport.openCount(unsubscribedGroup));
        assertEquals(GroupSubscriptionState.STOPPED, unsubscribed.state());

        newStream.ack(2);
        TestAwait.await("restored group active", () -> restored.state() == GroupSubscriptionState.ACTIVE);
        newStream.push(message(restoredGroup, 2));
        TestAwait.await("delivery after reconnect", () -> delivered.equals(Arrays.asList(1L, 2L)));
        TestAwait.await(
                "cursor after reconnect",
                () -> Long.valueOf(2L).equals(
                        cursorStore.value(NAMESPACE, TARGET, restoredGroup)));
        assertEquals(0, transport.openCount("agv_never_requested"));
    }

    @Test
    void authorizationRevocationStopsAndReports() throws Exception {
        String groupId = "agv_revoked";
        CopyOnWriteArrayList<Long> delivered = new CopyOnWriteArrayList<>();
        AtomicReference<SubscriptionStopReason> stoppedReason = new AtomicReference<>();
        CountDownLatch stopped = new CountDownLatch(1);
        GroupSubscriptionListener listener = new GroupSubscriptionListener() {
            @Override
            public void onStopped(
                    GroupSubscription subscription,
                    SubscriptionStopReason reason,
                    String detail) {
                stoppedReason.set(reason);
                stopped.countDown();
            }
        };

        GroupSubscription subscription = subscribe(
                groupId, message -> delivered.add(message.seq()), listener);
        FakeAdminTransport.FakeSubscription stream = transport.latest(groupId);
        stream.push(message(groupId, 1));
        TestAwait.await("message before revocation", () -> delivered.equals(Arrays.asList(1L)));
        TestAwait.await(
                "cursor before revocation",
                () -> Long.valueOf(1L).equals(
                        cursorStore.value(NAMESPACE, TARGET, groupId)));

        stream.terminate(SubscriptionTerminationReason.AUTHORIZATION_REVOKED, "revoked");

        assertTrue(stopped.await(5, TimeUnit.SECONDS));
        TestAwait.await(
                "stopped state",
                () -> subscription.state() == GroupSubscriptionState.STOPPED);
        assertEquals(SubscriptionStopReason.AUTHORIZATION_REVOKED, stoppedReason.get());
        assertEquals(
                SubscriptionStopReason.AUTHORIZATION_REVOKED,
                subscription.stopReason().get());
        assertTrue(stream.isClosed());

        stream.push(message(groupId, 2));
        Thread.sleep(100);
        assertEquals(Arrays.asList(1L), delivered);
        assertEquals(1L, cursorStore.value(NAMESPACE, TARGET, groupId));
    }

    @Test
    void groupClosureTerminationStopsAndReports() throws Exception {
        String groupId = "agv_closed_termination";
        AtomicReference<SubscriptionStopReason> stoppedReason = new AtomicReference<>();
        CountDownLatch stopped = new CountDownLatch(1);
        GroupSubscriptionListener listener = new GroupSubscriptionListener() {
            @Override
            public void onStopped(
                    GroupSubscription subscription,
                    SubscriptionStopReason reason,
                    String detail) {
                stoppedReason.set(reason);
                stopped.countDown();
            }
        };

        GroupSubscription subscription = subscribe(groupId, message -> {
        }, listener);
        FakeAdminTransport.FakeSubscription stream = transport.latest(groupId);
        stream.terminate(SubscriptionTerminationReason.GROUP_CLOSED, "group closed");

        assertTrue(stopped.await(5, TimeUnit.SECONDS));
        TestAwait.await("stopped state",
                () -> subscription.state() == GroupSubscriptionState.STOPPED);
        assertEquals(SubscriptionStopReason.GROUP_CLOSED, stoppedReason.get());
        assertEquals(
                SubscriptionStopReason.GROUP_CLOSED,
                subscription.stopReason().get());
        assertTrue(stream.isClosed());
    }

    @Test
    void unresolvedGapPausesWithoutAdvancingCursor() {
        String groupId = "agv_unresolved_gap";
        CopyOnWriteArrayList<Long> delivered = new CopyOnWriteArrayList<>();

        GroupSubscription subscription = subscribe(
                groupId, message -> delivered.add(message.seq()));
        transport.latest(groupId).push(message(groupId, 2));

        TestAwait.await("paused on gap", () -> subscription.state() == GroupSubscriptionState.PAUSED);
        SubscriptionPause pause = subscription.pause().get();
        assertEquals(SubscriptionPauseReason.GAP_UNRESOLVED, pause.reason());
        assertEquals(1L, pause.blockedAtSeq());
        assertTrue(delivered.isEmpty());
        assertNull(cursorStore.value(NAMESPACE, TARGET, groupId));
        assertFalse(transport.backfillRequests.isEmpty());
    }

    @Test
    void closedGroupCannotBeSubscribed() {
        String groupId = "agv_closed_subscribe";
        transport.failOpen(groupId, new AdminSdkException(
                AdminSdkException.ErrorCode.GROUP_CLOSED, "group closed"));

        AdminSdkException failure = assertThrows(
                AdminSdkException.class,
                () -> client.subscribeGroup(TARGET, groupId, message -> {
                }));

        assertEquals(AdminSdkException.ErrorCode.GROUP_CLOSED, failure.code());
        assertNull(transport.latest(groupId));
    }

    @Test
    void duplicateSubscriptionForSameGroupIsRejectedUntilStopped() {
        String groupId = "agv_duplicate_subscription";
        GroupSubscription first = subscribe(groupId, message -> {
        });

        AdminSdkException failure = assertThrows(
                AdminSdkException.class,
                () -> client.subscribeGroup("u2", groupId, message -> {
                }));
        assertEquals(AdminSdkException.ErrorCode.SUBSCRIPTION_ALREADY_EXISTS, failure.code());
        assertEquals(1, transport.openCount(groupId));

        client.unsubscribeGroup(first);
        TestAwait.await(
                "first subscription stopped",
                () -> first.state() == GroupSubscriptionState.STOPPED);

        GroupSubscription second = client.subscribeGroup(TARGET, groupId, message -> {
        });
        TestAwait.await(
                "subscription allowed after stop",
                () -> transport.openCount(groupId) == 2);
        client.unsubscribeGroup(second);
    }

    @Test
    void boundedEventQueueStopsOnlyOverflowingGroup() throws Exception {
        String slowGroup = "agv_queue_overflow";
        String healthyGroup = "agv_queue_healthy";
        CountDownLatch entered = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        CountDownLatch stopped = new CountDownLatch(1);
        AtomicInteger slowHandled = new AtomicInteger();
        AtomicReference<SubscriptionStopReason> stopReason = new AtomicReference<>();
        CopyOnWriteArrayList<Long> healthyDelivered = new CopyOnWriteArrayList<>();
        GroupSubscriptionListener listener = new GroupSubscriptionListener() {
            @Override
            public void onStopped(
                    GroupSubscription subscription,
                    SubscriptionStopReason reason,
                    String detail) {
                stopReason.set(reason);
                stopped.countDown();
            }
        };

        try (AdminImClient limited = limitedClient(2, 100)) {
            GroupSubscription slow = limited.subscribeGroup(TARGET, slowGroup, message -> {
                slowHandled.incrementAndGet();
                entered.countDown();
                try {
                    if (!release.await(5, TimeUnit.SECONDS)) {
                        throw new IllegalStateException("test latch timed out");
                    }
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException(interrupted);
                }
            }, listener);
            GroupSubscription healthy = limited.subscribeGroup(
                    TARGET, healthyGroup, message -> healthyDelivered.add(message.seq()));
            ackOpened(slowGroup);
            ackOpened(healthyGroup);
            TestAwait.await("slow subscription active",
                    () -> slow.state() == GroupSubscriptionState.ACTIVE);
            TestAwait.await("healthy subscription active",
                    () -> healthy.state() == GroupSubscriptionState.ACTIVE);

            try {
                transport.latest(slowGroup).push(message(slowGroup, 1));
                assertTrue(entered.await(5, TimeUnit.SECONDS));
                transport.latest(healthyGroup).push(message(healthyGroup, 1));
                TestAwait.await("healthy group delivery",
                        () -> healthyDelivered.equals(Arrays.asList(1L)));

                transport.latest(slowGroup).push(message(slowGroup, 2));
                transport.latest(slowGroup).push(message(slowGroup, 3));
                transport.latest(slowGroup).push(message(slowGroup, 4));

                assertTrue(stopped.await(5, TimeUnit.SECONDS));
            } finally {
                release.countDown();
            }

            TestAwait.await("slow group stopped",
                    () -> slow.state() == GroupSubscriptionState.STOPPED);
            assertEquals(SubscriptionStopReason.LOCAL_OVERFLOW, stopReason.get());
            assertEquals(1, slowHandled.get());
            assertEquals(0L, slow.lastCommittedSeq());
            assertNull(cursorStore.value(NAMESPACE, TARGET, slowGroup));
            assertEquals(GroupSubscriptionState.ACTIVE, healthy.state());
            assertEquals(1L, healthy.lastCommittedSeq());
            assertEquals(Arrays.asList(1L), healthyDelivered);
        }
    }

    @Test
    void boundedPendingBufferStopsBeforeSkippingSequence() {
        String groupId = "agv_pending_overflow";

        try (AdminImClient limited = limitedClient(16, 1)) {
            transport.setMessages(groupId, 1, 2);
            CopyOnWriteArrayList<Long> delivered = new CopyOnWriteArrayList<>();
            GroupSubscription subscription = limited.subscribeGroup(
                    TARGET, groupId, message -> delivered.add(message.seq()));
            ackOpened(groupId);
            TestAwait.await("subscription active",
                    () -> subscription.state() == GroupSubscriptionState.ACTIVE);

            transport.latest(groupId).push(message(groupId, 3));

            TestAwait.await("pending overflow stop",
                    () -> subscription.state() == GroupSubscriptionState.STOPPED);
            assertEquals(
                    SubscriptionStopReason.LOCAL_OVERFLOW,
                    subscription.stopReason().get());
            assertTrue(delivered.isEmpty());
            assertEquals(0L, subscription.lastCommittedSeq());
            assertNull(cursorStore.value(NAMESPACE, TARGET, groupId));
        }
    }

    @Test
    void sameSeqWithDifferentPayloadStopsAsProtocolViolation() {
        String groupId = "agv_seq_conflict";
        GroupSubscription subscription = subscribe(groupId, message -> {
        });
        FakeAdminTransport.FakeSubscription stream = transport.latest(groupId);
        DurableMessage first = message(groupId, 2);
        DurableMessage conflicting = new DurableMessage(
                groupId,
                2,
                first.messageId(),
                "different-payload".getBytes(StandardCharsets.UTF_8));

        stream.push(first);
        stream.push(conflicting);

        TestAwait.await("protocol conflict stop",
                () -> subscription.state() == GroupSubscriptionState.STOPPED);
        assertEquals(
                SubscriptionStopReason.PROTOCOL_ERROR,
                subscription.stopReason().get());
        assertNull(cursorStore.value(NAMESPACE, TARGET, groupId));
    }

    @ParameterizedTest
    @EnumSource(SubscriptionTerminationReason.class)
    void terminalEventsFenceQueuedDeliveryWhileHandlerIsRunning(
            SubscriptionTerminationReason terminationReason) throws Exception {
        String groupId = "agv_terminal_" + terminationReason.name();
        CountDownLatch entered = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        CountDownLatch stopped = new CountDownLatch(1);
        AtomicInteger handled = new AtomicInteger();
        AtomicReference<SubscriptionStopReason> stopReason = new AtomicReference<>();
        GroupSubscriptionListener listener = new GroupSubscriptionListener() {
            @Override
            public void onStopped(
                    GroupSubscription subscription,
                    SubscriptionStopReason reason,
                    String detail) {
                stopReason.set(reason);
                stopped.countDown();
            }
        };

        GroupSubscription subscription = subscribe(groupId, message -> {
            handled.incrementAndGet();
            entered.countDown();
            try {
                if (!release.await(5, TimeUnit.SECONDS)) {
                    throw new IllegalStateException("test latch timed out");
                }
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException(interrupted);
            }
        }, listener);
        FakeAdminTransport.FakeSubscription stream = transport.latest(groupId);
        stream.push(message(groupId, 1));
        assertTrue(entered.await(5, TimeUnit.SECONDS));
        stream.push(message(groupId, 2));
        stream.push(message(groupId, 3));

        try {
            stream.terminate(terminationReason, "terminal event");
        } finally {
            release.countDown();
        }

        assertTrue(stopped.await(5, TimeUnit.SECONDS));
        TestAwait.await("fenced subscription stopped",
                () -> subscription.state() == GroupSubscriptionState.STOPPED);
        assertEquals(SubscriptionStopReason.valueOf(terminationReason.name()), stopReason.get());
        assertEquals(1, handled.get());
        assertEquals(0L, subscription.lastCommittedSeq());
        assertNull(cursorStore.value(NAMESPACE, TARGET, groupId));
        assertTrue(stream.isClosed());
    }

    @Test
    void subscriptionLimitRejectsNewGroup() {
        String firstGroup = "agv_sub_limit_first";
        String secondGroup = "agv_sub_limit_second";

        try (AdminImClient limited = limitsClient(16, 100, 1024, 1)) {
            limited.subscribeGroup(TARGET, firstGroup, message -> {
            });
            TestAwait.await("first subscription opened",
                    () -> transport.latest(firstGroup) != null);

            AdminSdkException failure = assertThrows(
                    AdminSdkException.class,
                    () -> limited.subscribeGroup(TARGET, secondGroup, message -> {
                    }));

            assertEquals(AdminSdkException.ErrorCode.SUBSCRIPTION_LIMIT_REACHED, failure.code());
            assertEquals(0, transport.openCount(secondGroup));
            assertEquals(1, transport.openCount(firstGroup));
        }
    }

    @Test
    void releasedSubscriptionSlotAllowsNewGroup() {
        String firstGroup = "agv_sub_limit_release_first";
        String secondGroup = "agv_sub_limit_release_second";

        try (AdminImClient limited = limitsClient(16, 100, 1024, 1)) {
            GroupSubscription first = limited.subscribeGroup(
                    TARGET, firstGroup, message -> {
                    });
            TestAwait.await("first subscription opened",
                    () -> transport.latest(firstGroup) != null);

            limited.unsubscribeGroup(first);
            TestAwait.await("first subscription stopped",
                    () -> first.state() == GroupSubscriptionState.STOPPED);

            limited.subscribeGroup(TARGET, secondGroup, message -> {
            });
            TestAwait.await("new subscription after release",
                    () -> transport.openCount(secondGroup) == 1);
        }
    }

    @Test
    void pendingByteLimitStopsOnlyOverflowingGroup() {
        String overflowingGroup = "agv_byte_overflow";
        String healthyGroup = "agv_byte_healthy";
        byte[] largePayload = new byte[60];
        transport.setMessages(overflowingGroup, Arrays.asList(
                new DurableMessage(overflowingGroup, 1, "large-1", largePayload),
                new DurableMessage(overflowingGroup, 2, "large-2", largePayload)));
        CopyOnWriteArrayList<Long> overflowingDelivered = new CopyOnWriteArrayList<>();
        CopyOnWriteArrayList<Long> healthyDelivered = new CopyOnWriteArrayList<>();

        try (AdminImClient limited = limitsClient(16, 100, 100, 10)) {
            GroupSubscription overflowing = limited.subscribeGroup(
                    TARGET, overflowingGroup, message -> overflowingDelivered.add(message.seq()));
            GroupSubscription healthy = limited.subscribeGroup(
                    TARGET, healthyGroup, message -> healthyDelivered.add(message.seq()));
            ackOpened(overflowingGroup);
            ackOpened(healthyGroup);
            TestAwait.await("overflowing subscription active",
                    () -> overflowing.state() == GroupSubscriptionState.ACTIVE);
            TestAwait.await("healthy subscription active",
                    () -> healthy.state() == GroupSubscriptionState.ACTIVE);

            transport.latest(overflowingGroup).push(message(overflowingGroup, 3));
            transport.latest(healthyGroup).push(message(healthyGroup, 1));

            TestAwait.await("healthy group delivery",
                    () -> healthyDelivered.equals(Arrays.asList(1L)));
            TestAwait.await("overflowing group stopped",
                    () -> overflowing.state() == GroupSubscriptionState.STOPPED
                            && overflowing.stopReason().isPresent());
            assertEquals(
                    SubscriptionStopReason.LOCAL_OVERFLOW,
                    overflowing.stopReason().get());
            TestAwait.await("pending byte overflow detail",
                    () -> overflowing.stopDetail().contains("pending byte limit"));
            assertTrue(overflowingDelivered.isEmpty());
            assertEquals(0L, overflowing.lastCommittedSeq());
            assertNull(cursorStore.value(NAMESPACE, TARGET, overflowingGroup));
            assertEquals(GroupSubscriptionState.ACTIVE, healthy.state());
            assertEquals(1L, healthy.lastCommittedSeq());
            assertEquals(Arrays.asList(1L), healthyDelivered);
            assertEquals(1L, cursorStore.value(NAMESPACE, TARGET, healthyGroup));
        }
    }

    @Test
    void oversizedSingleMessageIsNotBufferedOrDelivered() {
        String groupId = "agv_single_message_too_large";
        AtomicInteger handled = new AtomicInteger();

        try (AdminImClient limited = limitsClient(16, 100, 32, 10)) {
            GroupSubscription subscription = limited.subscribeGroup(
                    TARGET, groupId, message -> handled.incrementAndGet());
            ackOpened(groupId);
            TestAwait.await("subscription active",
                    () -> subscription.state() == GroupSubscriptionState.ACTIVE);

            transport.latest(groupId).push(new DurableMessage(
                    groupId, 1, "oversized-message", new byte[33]));

            TestAwait.await("single message overflow stop",
                    () -> subscription.state() == GroupSubscriptionState.STOPPED
                            && subscription.stopReason().isPresent());
            assertEquals(
                    SubscriptionStopReason.LOCAL_OVERFLOW,
                    subscription.stopReason().get());
            TestAwait.await("single message overflow detail",
                    () -> subscription.stopDetail().contains("single message payload"));
            assertEquals(0, handled.get());
            assertEquals(0L, subscription.lastCommittedSeq());
            assertNull(cursorStore.value(NAMESPACE, TARGET, groupId));
            TestAwait.await("oversized message stream closed",
                    () -> transport.latest(groupId).isClosed());
        }
    }

    @Test
    void subscriptionRequiresInjectedCursorStore() {
        try (AdminImClient exportOnly = AdminImClient.builder()
                .transport(new FakeAdminTransport())
                .tokenProvider(() -> AdminToken.of("unit-test-token"))
                .build()) {
            AdminSdkException failure = assertThrows(
                    AdminSdkException.class,
                    () -> exportOnly.subscribeGroup(TARGET, "agv_no_store", message -> {
                    }));
            assertEquals(AdminSdkException.ErrorCode.CURSOR_STORE_REQUIRED, failure.code());
        }
    }

    private interface SubscriptionOpener {
        SubscriptionStream open(AdminToken token, SubscriptionOpenRequest request,
                SubscriptionTransportListener listener);
    }

    private AdminImClient subscriptionClient(SubscriptionOpener opener) {
        AdminTransport custom = new AdminTransport() {
            @Override
            public AdminPage<AuthorizedUser> listAuthorizedUsers(AdminToken token, String cursor, int limit) {
                return transport.listAuthorizedUsers(token, cursor, limit);
            }

            @Override
            public AdminPage<UserGroup> listGroups(AdminToken token, String target, String cursor, int limit) {
                return transport.listGroups(token, target, cursor, limit);
            }

            @Override
            public UserGroup getGroup(AdminToken token, String target, String group) {
                return transport.getGroup(token, target, group);
            }

            @Override
            public HistoryPage exportHistory(AdminToken token, HistoryQuery query) {
                return transport.exportHistory(token, query);
            }

            @Override
            public BackfillPage backfill(AdminToken token, BackfillRequest request) {
                return transport.backfill(token, request);
            }

            @Override
            public TransportPublishResult publishDurable(AdminToken token, PublishRequest request) {
                return transport.publishDurable(token, request);
            }

            @Override
            public SubscriptionStream openSubscription(AdminToken token, SubscriptionOpenRequest request,
                    SubscriptionTransportListener listener) {
                return opener.open(token, request, listener);
            }
        };
        return AdminImClient.builder()
                .transport(custom)
                .tokenProvider(() -> AdminToken.of("unit-test-token"))
                .cursorStore(NAMESPACE, cursorStore)
                .build();
    }

    private static void awaitLatch(CountDownLatch latch) {
        try {
            assertTrue(latch.await(5, TimeUnit.SECONDS), "test latch timed out");
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new AssertionError(interrupted);
        }
    }

    private AdminImClient limitedClient(int eventQueueCapacity, int maxPendingMessages) {
        return AdminImClient.builder()
                .transport(transport)
                .tokenProvider(() -> AdminToken.of("unit-test-token"))
                .cursorStore(NAMESPACE, cursorStore)
                .subscriptionLimits(eventQueueCapacity, maxPendingMessages)
                .build();
    }

    private AdminImClient limitsClient(
            int eventQueueCapacity,
            int maxPendingMessages,
            long maxPendingBytes,
            int maxSubscriptions) {
        return AdminImClient.builder()
                .transport(transport)
                .tokenProvider(() -> AdminToken.of("unit-test-token"))
                .cursorStore(NAMESPACE, cursorStore)
                .subscriptionLimits(eventQueueCapacity, maxPendingMessages)
                .maxPendingBytes(maxPendingBytes)
                .maxSubscriptions(maxSubscriptions)
                .build();
    }

    private void ackOpened(String groupId) {
        TestAwait.await("subscription opened " + groupId, () -> transport.latest(groupId) != null);
        transport.latest(groupId).ack(1);
    }

    private GroupSubscription subscribe(
            String groupId, DurableMessageHandler handler) {
        return subscribe(groupId, handler, GroupSubscriptionListener.noop());
    }

    private GroupSubscription subscribe(
            String groupId,
            DurableMessageHandler handler,
            GroupSubscriptionListener listener) {
        GroupSubscription subscription = client.subscribeGroup(TARGET, groupId, handler, listener);
        TestAwait.await("subscription opened " + groupId, () -> transport.latest(groupId) != null);
        transport.latest(groupId).ack(1);
        TestAwait.await("subscription active " + groupId,
                () -> subscription.state() == GroupSubscriptionState.ACTIVE);
        return subscription;
    }
}
