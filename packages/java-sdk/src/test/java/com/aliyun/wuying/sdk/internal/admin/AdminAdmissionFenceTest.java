package com.aliyun.wuying.sdk.internal.admin;

import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.CallContext;
import java.lang.reflect.Proxy;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

class AdminAdmissionFenceTest {
    private static final String GROUP = "agv_admission";

    enum Operation {
        USERS, GROUPS, GET_GROUP, HISTORY, PUBLISH, SUBSCRIBE;
        Object call(AdminImClient client, CallContext context) {
            switch (this) {
                case USERS: return client.listAuthorizedUsers(context, null, 10);
                case GROUPS: return client.listGroups(context, "user", null, 10);
                case GET_GROUP: return client.getGroup(context, "user", GROUP);
                case HISTORY: return client.exportHistory(context, new HistoryQuery("user", GROUP, null, 0, 10));
                case PUBLISH: return client.publishDurable(context,
                        new PublishRequest("user", GROUP, "stable-id", new DurablePayload(new byte[] {1})));
                case SUBSCRIBE: return client.subscribeGroup(context, "user", GROUP, message -> { }, GroupSubscriptionListener.noop());
                default: throw new AssertionError();
            }
        }
    }

    @ParameterizedTest @EnumSource(Operation.class)
    void cancellationWhileUninterruptibleProviderRunsPreventsTransportAdmission(Operation operation) throws Exception {
        assertProviderFence(operation, false);
    }

    @ParameterizedTest @EnumSource(Operation.class)
    void closeWhileUninterruptibleProviderRunsPreventsTransportAdmission(Operation operation) throws Exception {
        assertProviderFence(operation, true);
    }

    private void assertProviderFence(Operation operation, boolean close) throws Exception {
        CountDownLatch entered = new CountDownLatch(1), release = new CountDownLatch(1), interrupted = new CountDownLatch(1);
        AtomicInteger transportCalls = new AtomicInteger();
        AdminTransport transport = (AdminTransport) Proxy.newProxyInstance(AdminTransport.class.getClassLoader(),
                new Class<?>[] {AdminTransport.class}, (proxy, method, args) -> {
                    if ("close".equals(method.getName())) { return null; }
                    transportCalls.incrementAndGet();
                    return null;
                });
        ExecutorService workers = Executors.newFixedThreadPool(2);
        try (AdminImClient client = AdminImClient.builder().transport(transport).tokenProvider(() -> {
                    entered.countDown();
                    awaitUninterruptibly(release, interrupted);
                    return AdminToken.of("opaque-token");
                }).cursorStore("administrator", new MemoryCursorStore()).build();
                CallContext context = CallContext.defaults()) {
            Future<Object> pending = workers.submit(() -> operation.call(client, context));
            try {
                assertTrue(entered.await(5, TimeUnit.SECONDS));
                if (close) {
                    // A blocked initial subscription must not keep Client.close behind its lifecycle lock.
                    workers.submit(client::close).get(2, TimeUnit.SECONDS);
                } else { context.cancel(); }
                workers.shutdownNow();
                assertTrue(interrupted.await(2, TimeUnit.SECONDS), "provider must ignore the worker interrupt until explicitly released");
                release.countDown();
                ExecutionException failure = assertThrows(ExecutionException.class, () -> pending.get(5, TimeUnit.SECONDS));
                assertTrue(failure.getCause() instanceof AdminSdkException);
                AdminSdkException error = (AdminSdkException) failure.getCause();
                assertEquals(close ? AdminSdkException.ErrorCode.CLIENT_CLOSED : AdminSdkException.ErrorCode.CANCELLED, error.code());
                assertFalse(error.retryable());
                assertEquals(0, transportCalls.get(), "a completed stop/cancel must fence the late provider result");
            } finally { release.countDown(); }
        } finally {
            release.countDown();
            workers.shutdownNow();
            assertTrue(workers.awaitTermination(5, TimeUnit.SECONDS));
        }
    }

    @Test
    void stoppedReconnectDoesNotOpenTransportAfterLateProviderReturns() throws Exception {
        assertStoppedSubscriptionToken(false);
    }

    @Test
    void stoppedBackfillDoesNotCallTransportAfterLateProviderReturns() throws Exception {
        assertStoppedSubscriptionToken(true);
    }

    private void assertStoppedSubscriptionToken(boolean backfill) throws Exception {
        FakeAdminTransport transport = new FakeAdminTransport();
        AtomicInteger tokens = new AtomicInteger();
        CountDownLatch entered = new CountDownLatch(1), release = new CountDownLatch(1);
        try (AdminImClient client = AdminImClient.builder().transport(transport).tokenProvider(() -> {
                    if (tokens.incrementAndGet() == 2) {
                        entered.countDown();
                        awaitUninterruptibly(release, new CountDownLatch(0));
                    }
                    return AdminToken.of("opaque-token");
                }).cursorStore("administrator", new MemoryCursorStore()).build()) {
            GroupSubscription handle = client.subscribeGroup("user", GROUP, message -> { });
            try {
                if (backfill) { transport.latest(GROUP).ack(2); }
                else { transport.disconnectAll(); }
                assertTrue(entered.await(5, TimeUnit.SECONDS));
                handle.close();
                release.countDown();
                TestAwait.await("stopped subscription after token returns", () -> handle.state() == GroupSubscriptionState.STOPPED);
                assertEquals(1, transport.openCount(GROUP));
                assertTrue(transport.backfillRequests.isEmpty());
                assertTrue(transport.latest(GROUP).isClosed());
            } finally { release.countDown(); }
        }
    }

    @Test
    void completedSetupContextDoesNotBecomeTheReconnectLifetime() {
        FakeAdminTransport transport = new FakeAdminTransport();
        try (AdminImClient client = AdminImClient.builder().transport(transport)
                .tokenProvider(() -> AdminToken.of("opaque-token"))
                .cursorStore("administrator", new MemoryCursorStore()).build()) {
            GroupSubscription handle;
            try (CallContext setup = CallContext.defaults()) {
                handle = client.subscribeGroup(setup, "user", GROUP, message -> { }, GroupSubscriptionListener.noop());
            }
            transport.disconnectAll();
            TestAwait.await("reconnect does not reuse closed setup context", () -> transport.openCount(GROUP) == 2);
            assertFalse(handle.state() == GroupSubscriptionState.STOPPED);
            handle.close();
        }
    }

    private static void awaitUninterruptibly(CountDownLatch release, CountDownLatch interrupted) {
        boolean complete = false;
        while (!complete) {
            try { release.await(); complete = true; }
            catch (InterruptedException ignored) { interrupted.countDown(); }
        }
    }
}
