package com.aliyun.wuying.sdk.manager;

import com.aliyun.wuying.sdk.*;

import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.internal.admin.*;
import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.ClientEnvironment;
import com.aliyun.wuying.sdk.internal.Lifetime;
import com.aliyun.wuying.sdk.internal.http.HttpRpc;
import com.aliyun.wuying.sdk.manager.ConversationManager;
import com.aliyun.wuying.sdk.internal.admin.AuthorizedGroupQuery;
import com.aliyun.wuying.sdk.internal.admin.AuthorizedGroupRef;
import com.aliyun.wuying.sdk.internal.admin.AuthorizedUserQuery;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.aliyun.wuying.sdk.model.Page;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Optional;
import java.util.Queue;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import java.util.function.BooleanSupplier;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class UnifiedAdministratorTest {
    private static final String GROUP = "agv_unified-test";
    private static final String USER = "authorized-user";
    @TempDir Path directory;

    @Test
    void directoryUsesSharedPagesAndFreezesQueuedQueriesBeforeAsyncExecution() throws Exception {
        FakeTransport transport = new FakeTransport();
        transport.directoryEntered = new CountDownLatch(8);
        transport.directoryRelease = new CountDownLatch(1);
        try (WuyingClient client = administrator(transport, new CursorStore());
                CallContext context = CallContext.defaults()) {
            ConversationManager manager = client.buildConversationManager(context);
            List<CompletionStage<Page<AuthorizedUser>>> blockers = new ArrayList<>();
            try {
                for (int i = 0; i < 8; i++) {
                    AuthorizedUserQuery blocker = new AuthorizedUserQuery();
                    blocker.cursor = "block";
                    blockers.add(manager.listAuthorizedUsers(blocker, context));
                }
                assertTrue(transport.directoryEntered.await(5, TimeUnit.SECONDS));
                AuthorizedUserQuery users = new AuthorizedUserQuery();
                users.cursor = "users-original";
                users.limit = 2;
                AuthorizedGroupQuery groups = new AuthorizedGroupQuery();
                groups.targetUserId = USER;
                groups.cursor = "groups-original";
                groups.limit = 3;
                AuthorizedGroupRef ref = group();
                CompletionStage<Page<AuthorizedUser>> userResult = manager.listAuthorizedUsers(users, context);
                CompletionStage<Page<UserGroup>> groupResult = manager.listAuthorizedGroups(groups, context);
                CompletionStage<UserGroup> getResult = manager.getAuthorizedGroup(ref, context);
                users.cursor = "mutated";
                users.limit = 77;
                groups.targetUserId = "mutated";
                groups.cursor = "mutated";
                groups.limit = 77;
                ref.targetUserId = "mutated";
                ref.groupId = "agv_mutated";
                transport.directoryRelease.countDown();

                Page<AuthorizedUser> userPage = await(userResult);
                Page<UserGroup> groupPage = await(groupResult);
                assertEquals(Arrays.asList(new AuthorizedUser(USER, AuthorizationState.CURRENT),
                        new AuthorizedUser("historical-user", AuthorizationState.HISTORICAL)), userPage.items);
                assertEquals("users-next", userPage.nextCursor);
                assertEquals(1, groupPage.items.size());
                assertEquals(USER, groupPage.items.get(0).targetUserId());
                assertEquals("groups-next", groupPage.nextCursor);
                assertEquals(GROUP, await(getResult).groupId());
                assertTrue(transport.directoryCalls.contains("users:users-original:2"));
                assertTrue(transport.directoryCalls.contains("groups:" + USER + ":groups-original:3"));
                assertTrue(transport.directoryCalls.contains("get:" + USER + ":" + GROUP));
                assertFalse(transport.directoryCalls.toString().contains("mutated"));
                for (CompletionStage<Page<AuthorizedUser>> blocker : blockers) await(blocker);
                assertTrue(transport.streams.isEmpty(), "directory reads must not subscribe to groups");
            } finally {
                transport.directoryRelease.countDown();
            }
        }
    }

    @Test
    void historyRetainsRawGroupSnapshotPayloadAndContinuationInsteadOfCreatingRuntimeFacts() throws Exception {
        FakeTransport transport = new FakeTransport();
        HistorySnapshot snapshot = new HistorySnapshot(GROUP, "server-snapshot", 4);
        DurableMessage message = message(2);
        transport.history = new HistoryPage(snapshot, Arrays.asList(message(1), message), 2, true);
        try (WuyingClient client = administrator(transport, new CursorStore());
                CallContext context = CallContext.defaults()) {
            ConversationManager manager = client.buildConversationManager(context);
            HistoryQuery first = new HistoryQuery(USER, GROUP, null, 0, 20);
            HistoryPage page = await(manager.exportGroupHistory(first, context));
            assertSame(transport.history, page);
            assertSame(first, transport.historyRequests.get(0));
            assertSame(snapshot, page.snapshot());
            assertEquals(GROUP, page.messages().get(0).groupId());
            assertArrayEquals(message.payload().data(), page.messages().get(1).payload().data());
            HistoryQuery continuation = new HistoryQuery(USER, GROUP, page.snapshot(), page.nextAfterSeq(), 20);
            transport.history = new HistoryPage(snapshot, Arrays.asList(message(3), message(4)), 4, false);
            HistoryPage last = await(manager.exportGroupHistory(continuation, context));
            assertSame(snapshot, transport.historyRequests.get(1).pinnedSnapshot());
            assertEquals(4, last.nextAfterSeq());
            assertFalse(last.more());
            assertTrue(transport.streams.isEmpty());
        }
    }

    @Test
    void handlerSuccessPrecedesCursorCommitAndHandlerFailureKeepsTheLastCommittedCursor() throws Exception {
        FakeTransport transport = new FakeTransport();
        CursorStore cursors = new CursorStore();
        CountDownLatch entered = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        AtomicBoolean rejectSecond = new AtomicBoolean(true);
        AtomicInteger committedEvents = new AtomicInteger();
        AtomicInteger resumedEvents = new AtomicInteger();
        try (WuyingClient client = administrator(transport, cursors);
                CallContext context = CallContext.defaults()) {
            ConversationManager manager = client.buildConversationManager(context);
            GroupSubscription handle = await(manager.subscribeGroup(group(), message -> {
                if (message.seq() == 1) {
                    entered.countDown();
                    if (!release.await(5, TimeUnit.SECONDS)) throw new IllegalStateException("test gate expired");
                }
                if (message.seq() == 2 && rejectSecond.get()) throw new IllegalStateException("handler rejected");
            }, new GroupSubscriptionListener() {
                @Override public void onMessageCommitted(GroupSubscription handle, DurableMessage message) {
                    committedEvents.incrementAndGet();
                }
                @Override public void onResumed(GroupSubscription handle) { resumedEvents.incrementAndGet(); }
            }, context));
            FakeStream stream = transport.streams.get(0);
            stream.ack();
            try {
                stream.push(message(1));
                assertTrue(entered.await(5, TimeUnit.SECONDS));
                assertEquals(0, cursors.saves.get());
                assertEquals(0, handle.lastCommittedSeq());
            } finally {
                release.countDown();
            }
            eventually(() -> handle.lastCommittedSeq() == 1);
            assertEquals(new CursorKey("administrator-a", USER, GROUP), cursors.key.get());
            assertEquals(1, cursors.seq.get());
            stream.push(message(2));
            eventually(() -> handle.state() == GroupSubscriptionState.PAUSED);
            assertEquals(1, cursors.seq.get());
            assertEquals(1, cursors.saves.get());
            rejectSecond.set(false);
            handle.resume();
            eventually(() -> handle.lastCommittedSeq() == 2);
            eventually(() -> committedEvents.get() == 2);
            assertEquals(1, resumedEvents.get());
            assertEquals(2, cursors.seq.get());
            await(manager.unsubscribeGroup(handle, context));
            eventually(() -> stream.closed.get());
            assertEquals(2, cursors.seq.get(), "unsubscribe must preserve the committed cursor");
        }
    }

    @Test
    void callerCancellationDeadlineAndClientCloseReclaimEstablishedSubscriptions() throws Exception {
        FakeTransport transport = new FakeTransport();
        CursorStore cursors = new CursorStore();
        AtomicInteger handled = new AtomicInteger();
        try (WuyingClient client = administrator(transport, cursors);
                CallContext cancelled = CallContext.defaults();
                CallContext live = CallContext.defaults()) {
            ConversationManager manager = client.buildConversationManager(live);
            GroupSubscription cancelledHandle = await(manager.subscribeGroup(group(), message -> handled.incrementAndGet(), cancelled));
            FakeStream cancelledStream = transport.streams.get(0);
            cancelled.cancel();
            eventually(() -> cancelledStream.closed.get() && cancelledHandle.state() == GroupSubscriptionState.STOPPED);
            cancelledStream.ack();
            cancelledStream.push(message(1));
            assertEquals(0, handled.get());

            try (CallContext expiring = CallContext.withTimeout(Duration.ofMillis(800))) {
                GroupSubscription expiredHandle = await(manager.subscribeGroup(group("agv_expiring"), message -> { }, expiring));
                FakeStream expiredStream = transport.streams.get(1);
                eventually(() -> expiredStream.closed.get() && expiredHandle.state() == GroupSubscriptionState.STOPPED);
            }

            GroupSubscription liveHandle = await(manager.subscribeGroup(group("agv_live"), message -> { }, live));
            FakeStream liveStream = transport.streams.get(2);
            client.close();
            eventually(() -> liveStream.closed.get() && liveHandle.state() == GroupSubscriptionState.STOPPED);
            assertTrue(transport.closed.get());
            assertEquals(0, cursors.saves.get());
        }
    }

    @Test
    void cancelledSubscriptionFutureClosesAStreamReturnedAfterTheInitialOpenUnblocks() throws Exception {
        FakeTransport transport = new FakeTransport();
        transport.openRelease = new CountDownLatch(1);
        try (WuyingClient client = administrator(transport, new CursorStore());
                CallContext context = CallContext.defaults()) {
            ConversationManager manager = client.buildConversationManager(context);
            CompletableFuture<GroupSubscription> pending = manager.subscribeGroup(group(), message -> { }, context).toCompletableFuture();
            try {
                assertTrue(transport.openEntered.await(5, TimeUnit.SECONDS));
                assertTrue(pending.cancel(false));
            } finally {
                transport.openRelease.countDown();
            }
            eventually(() -> transport.streams.get(0).closed.get());
            assertTrue(pending.isCancelled());
        }
    }

    @Test
    void initialOpenDeadlineReturnsPromptlyAndClosesTheLateStream() throws Exception {
        FakeTransport transport = new FakeTransport();
        transport.openRelease = new CountDownLatch(1);
        try (WuyingClient client = administrator(transport, new CursorStore());
                CallContext builder = CallContext.defaults();
                CallContext context = CallContext.withTimeout(Duration.ofMillis(500))) {
            ConversationManager manager = client.buildConversationManager(builder);
            CompletionStage<GroupSubscription> pending = manager.subscribeGroup(group(), message -> { }, context);
            try {
                assertTrue(transport.openEntered.await(5, TimeUnit.SECONDS));
                assertEquals("TIMEOUT", failure(pending).getCode());
            } finally {
                transport.openRelease.countDown();
            }
            eventually(() -> transport.streams.get(0).closed.get());
        }
    }

    @Test
    void authorizationFailuresMapToStableRedactedBusinessErrors() throws Exception {
        FakeTransport transport = new FakeTransport();
        transport.directoryFailure = new AdminSdkException(AdminSdkException.ErrorCode.AUTHORIZATION_DENIED,
                "remote body includes opaque-secret", false, new IllegalStateException("opaque-secret"));
        try (WuyingClient client = administrator(transport, new CursorStore());
                CallContext context = CallContext.defaults()) {
            ConversationManager manager = client.buildConversationManager(context);
            BusinessException denied = failure(manager.listAuthorizedUsers(new AuthorizedUserQuery(), context));
            assertEquals("FORBIDDEN", denied.getCode());
            assertEquals("not_started", denied.getOutcome());
            assertFalse(denied.toString().contains("opaque-secret"));
            assertNull(denied.getCause());
            assertTrue(transport.streams.isEmpty());
        }
    }

    @Test
    void unknownPublishRetainsOriginalRequestAndIdWithoutAnImplicitRetry() throws Exception {
        FakeTransport transport = new FakeTransport();
        transport.publishResults.add(new TransportPublishResult(PublishStatus.UNKNOWN, null, null));
        transport.publishResults.add(new TransportPublishResult(PublishStatus.PERSISTED, "persisted-message", null));
        byte[] body = "opaque bytes".getBytes(StandardCharsets.UTF_8);
        PublishRequest request = new PublishRequest(USER, GROUP, "caller-owned-message-id", new DurablePayload(body));
        body[0] = 0;
        try (WuyingClient client = administrator(transport, new CursorStore());
                CallContext context = CallContext.defaults()) {
            ConversationManager manager = client.buildConversationManager(context);
            PublishReceipt unknown = await(manager.publishGroupMessage(request, context));
            assertEquals(PublishStatus.UNKNOWN, unknown.status());
            assertSame(request, unknown.request());
            assertEquals(1, transport.publishRequests.size());
            assertSame(request, transport.publishRequests.get(0));
            PublishReceipt recovered = await(manager.publishGroupMessage(unknown.request(), context));
            assertEquals(PublishStatus.PERSISTED, recovered.status());
            assertEquals(2, transport.publishRequests.size());
            assertSame(request, transport.publishRequests.get(1));
            assertEquals("caller-owned-message-id", recovered.request().clientMessageId());
            assertArrayEquals("opaque bytes".getBytes(StandardCharsets.UTF_8), recovered.request().payload().data());
        }
    }

    @Test
    void ordinaryLoginCannotInvokeAnyAdministratorExtension() throws Exception {
        ClientOptions user = ClientOptions.builder().loginToken("ordinary").sessionId("session").endUserId("user").build();
        try (WuyingClient client = new WuyingClient(user, SdkConfig.builder().dataPath(directory.resolve("ordinary.db")).build());
                CallContext context = CallContext.defaults()) {
            ConversationManager manager = client.buildConversationManager(context);
            AuthorizedGroupQuery groups = new AuthorizedGroupQuery();
            groups.targetUserId = USER;
            List<CompletionStage<?>> calls = Arrays.asList(
                    manager.listAuthorizedUsers(new AuthorizedUserQuery(), context),
                    manager.listAuthorizedGroups(groups, context),
                    manager.getAuthorizedGroup(group(), context),
                    manager.exportGroupHistory(new HistoryQuery(USER, GROUP, null, 0, 1), context),
                    manager.publishGroupMessage(new PublishRequest(USER, GROUP, "id", new DurablePayload(new byte[] {1})), context),
                    manager.subscribeGroup(group(), message -> { }, context),
                    manager.unsubscribeGroup(null, context));
            for (CompletionStage<?> call : calls) assertEquals("UNSUPPORTED", failure(call).getCode());
        }
    }

    private WuyingClient administrator(FakeTransport transport, CursorStore cursors) {
        ClientOptions options = ClientOptions.builder().adminAuthentication(AdminAuthentication.of(
                "administrator-a", () -> AdminToken.of("opaque-secret"))).build();
        AdminImConfig im = AdminImConfig.builder().manageEndpoint(URI.create("https://manage.example.invalid"))
                .gatewayEndpoint(URI.create("https://gateway.example.invalid")).cursorStore(cursors).build();
        return InternalClientTestFactory.create(options, SdkConfig.builder().adminIm(im).build(), new ClientEnvironment() {
            @Override public AdminTransport adminTransport(AdminImConfig config) { return transport; }
            @Override public HttpRpc http(SdkConfig config, Lifetime lifetime) {
                throw new AssertionError("administrator used ordinary cloud authentication");
            }
        });
    }

    private static AuthorizedGroupRef group() { return group(GROUP); }
    private static AuthorizedGroupRef group(String id) {
        AuthorizedGroupRef ref = new AuthorizedGroupRef();
        ref.targetUserId = USER;
        ref.groupId = id;
        return ref;
    }

    private static DurableMessage message(long seq) {
        return new DurableMessage(GROUP, seq, "message-" + seq, new byte[] {(byte) seq, 0, (byte) 255});
    }

    private static <T> T await(CompletionStage<T> stage) throws Exception {
        return stage.toCompletableFuture().get(5, TimeUnit.SECONDS);
    }

    private static BusinessException failure(CompletionStage<?> stage) {
        ExecutionException error = assertThrows(ExecutionException.class,
                () -> stage.toCompletableFuture().get(5, TimeUnit.SECONDS));
        assertTrue(error.getCause() instanceof BusinessException, error.toString());
        return (BusinessException) error.getCause();
    }

    private static void eventually(BooleanSupplier condition) throws Exception {
        long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (!condition.getAsBoolean() && System.nanoTime() < end) Thread.sleep(2);
        assertTrue(condition.getAsBoolean(), "condition did not become true within 5 seconds");
    }

    private static void gate(CountDownLatch latch) {
        try {
            if (!latch.await(5, TimeUnit.SECONDS)) throw new IllegalStateException("test gate expired");
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("test gate interrupted", error);
        }
    }

    private static final class CursorStore implements GroupCursorStore {
        final AtomicReference<CursorKey> key = new AtomicReference<>();
        final AtomicLong seq = new AtomicLong();
        final AtomicInteger saves = new AtomicInteger();
        @Override public Optional<Long> load(CursorKey value) { return Optional.empty(); }
        @Override public void save(CursorKey value, long committedSeq) {
            key.set(value);
            seq.set(committedSeq);
            saves.incrementAndGet();
        }
    }

    private static final class FakeTransport implements AdminTransport {
        final List<String> directoryCalls = new CopyOnWriteArrayList<>();
        final List<HistoryQuery> historyRequests = new CopyOnWriteArrayList<>();
        final List<PublishRequest> publishRequests = new CopyOnWriteArrayList<>();
        final Queue<TransportPublishResult> publishResults = new ConcurrentLinkedQueue<>();
        final List<FakeStream> streams = new CopyOnWriteArrayList<>();
        final AtomicBoolean closed = new AtomicBoolean();
        final CountDownLatch openEntered = new CountDownLatch(1);
        volatile CountDownLatch directoryEntered, directoryRelease, openRelease;
        volatile AdminSdkException directoryFailure;
        volatile HistoryPage history;

        @Override public AdminPage<AuthorizedUser> listAuthorizedUsers(AdminToken token, String cursor, int limit) {
            directoryCalls.add("users:" + cursor + ":" + limit);
            if ("block".equals(cursor)) {
                directoryEntered.countDown();
                gate(directoryRelease);
            }
            if (directoryFailure != null) throw directoryFailure;
            return new AdminPage<>(Arrays.asList(new AuthorizedUser(USER, AuthorizationState.CURRENT),
                    new AuthorizedUser("historical-user", AuthorizationState.HISTORICAL)), "users-next", true);
        }

        @Override public AdminPage<UserGroup> listGroups(AdminToken token, String target, String cursor, int limit) {
            directoryCalls.add("groups:" + target + ":" + cursor + ":" + limit);
            return new AdminPage<>(Collections.singletonList(userGroup(target, GROUP)), "groups-next", true);
        }

        @Override public UserGroup getGroup(AdminToken token, String target, String group) {
            directoryCalls.add("get:" + target + ":" + group);
            return userGroup(target, group);
        }

        @Override public HistoryPage exportHistory(AdminToken token, HistoryQuery query) {
            historyRequests.add(query);
            return history;
        }

        @Override public TransportPublishResult publishDurable(AdminToken token, PublishRequest request) {
            publishRequests.add(request);
            TransportPublishResult result = publishResults.poll();
            return result == null ? new TransportPublishResult(PublishStatus.ACCEPTED, null, null) : result;
        }

        @Override public BackfillPage backfill(AdminToken token, BackfillRequest request) {
            return new BackfillPage(request.groupId(), Collections.emptyList(), request.throughSeqInclusive(), false);
        }

        @Override public SubscriptionStream openSubscription(AdminToken token, SubscriptionOpenRequest request,
                SubscriptionTransportListener listener) {
            FakeStream stream = new FakeStream(listener);
            streams.add(stream);
            openEntered.countDown();
            if (openRelease != null) gate(openRelease);
            return stream;
        }

        @Override public void close() { closed.set(true); }

        private static UserGroup userGroup(String target, String group) {
            return new UserGroup(target, group, GroupState.ACTIVE, AssociationState.CURRENT,
                    GroupReadScope.prefixThrough(4));
        }
    }

    private static final class FakeStream implements SubscriptionStream {
        final SubscriptionTransportListener listener;
        final AtomicBoolean closed = new AtomicBoolean();
        FakeStream(SubscriptionTransportListener listener) { this.listener = listener; }
        void ack() { listener.onAck(new SubscriptionAck("test-subscription", 1)); }
        void push(DurableMessage message) { listener.onMessage(message); }
        @Override public void close() { closed.set(true); }
    }
}
