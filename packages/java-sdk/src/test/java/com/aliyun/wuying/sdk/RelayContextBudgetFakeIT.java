package com.aliyun.wuying.sdk;

import static com.aliyun.wuying.sdk.ClientFakeIT.get;
import static com.aliyun.wuying.sdk.internal.business.Values.text;
import static org.junit.jupiter.api.Assertions.*;
import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.internal.ClientEnvironment;
import com.aliyun.wuying.sdk.internal.Lifetime;
import com.aliyun.wuying.sdk.internal.http.HttpRpc;
import com.aliyun.wuying.sdk.internal.transport.FrameLink;
import com.aliyun.wuying.sdk.manager.ConversationManager;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import java.nio.file.Path;
import java.time.Duration;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Public manager -> effective context -> actual TLS/WSS relay envelope. */
class RelayContextBudgetFakeIT {
    @TempDir Path temp;

    @Test void relayInheritsEffectiveBudgetAndKeepsConfigurationCap() throws Exception {
        exercise("default-cap", 90, 30, 27000, 30000);
        exercise("configured", 90, 45, 42000, 45000);
        exercise("short-parent", 5, 45, 3000, 5000);
    }

    @Test void shortParentBudgetStartsAfterDelayedGroupFixtureIsReady() throws Exception {
        exercise("short-parent-delayed-group", 5, 45, 3000, 5000, true);
    }

    void exercise(String name, int parentSeconds, int configSeconds, long minimum, long maximum) throws Exception {
        exercise(name, parentSeconds, configSeconds, minimum, maximum, false);
    }

    void exercise(String name, int parentSeconds, int configSeconds, long minimum, long maximum, boolean holdGroup) throws Exception {
        CountDownLatch groupEntered = new CountDownLatch(1), releaseGroup = new CountDownLatch(1);
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                WuyingClient client = new WuyingClient(
                        ClientOptions.builder().loginToken("synthetic").sessionId("synthetic").endUserId("synthetic").build(),
                        SdkConfig.builder().appStreamEndpoint(peer.server.url("/").toString())
                                .dataPath(temp.resolve(name + ".db")).timeout(Duration.ofSeconds(configSeconds)).build(),
                        holdGroup ? delayedGroup(peer, groupEntered, releaseGroup) : peer.environment());
                CallContext setup = CallContext.defaults()) {
            ConversationManager manager = client.buildConversationManager(setup);
            AtomicLong timeout = new AtomicLong();
            AtomicInteger writes = new AtomicInteger();
            peer.controlHandler = (socket, frame) -> {
                JsonNode rpc = frame.path("data").path("payload");
                if (!text(rpc, "method").equals("gateway.newSession")) return false;
                writes.incrementAndGet();
                timeout.set(frame.path("timeoutMs").asLong());
                assertEquals("continue", frame.path("timeoutPolicy").asText());
                assertFalse(frame.path("persist").asBoolean());
                return false; // The ordinary fake backend supplies the valid result.
            };
            // 模拟后端会先发送 Group 事件；先准备双链路，再启动被测操作的原有预算。
            RuntimeRef runtime = new RuntimeRef(); runtime.runtimeId = "runtime";
            get(client.buildAgentManager(setup).listAgents(runtime, setup));
            if (holdGroup) {
                assertTrue(groupEntered.await(10, TimeUnit.SECONDS));
                assertNull(peer.groupSocket);
                assertEquals(0, writes.get(), "夹具尚未就绪时不得执行被测写请求");
                releaseGroup.countDown();
            }
            HostFakeIT.waitFor(() -> peer.groupSocket != null || peer.failure.get() != null);
            assertNull(peer.failure.get());
            try (CallContext context = CallContext.withTimeout(Duration.ofSeconds(parentSeconds))) {
                CreateRequest request = new CreateRequest();
                request.runtimeId = "runtime"; request.mode = "single"; request.agentId = "agent"; request.name = name;
                try {
                    assertNotNull(get(manager.createConversation(request, context)).conversationId);
                } catch (Exception error) {
                    // 保留模拟后端的原始错误，避免异步断链只留下 OUTCOME_UNKNOWN。
                    Throwable backendFailure = peer.failure.get();
                    if (backendFailure != null) error.addSuppressed(backendFailure);
                    throw error;
                }
                assertTrue(timeout.get() >= minimum && timeout.get() <= maximum, "wire timeout " + timeout.get());
                assertEquals(1, writes.get());
                context.cancel();
                BusinessException cancelled = BusinessService.unwrap(assertThrows(ExecutionException.class,
                        () -> get(manager.createConversation(request, context))));
                assertEquals("CANCELLED", cancelled.getCode());
                assertEquals("not_started", cancelled.getOutcome());
                assertEquals(1, writes.get(), "cancelled operation must not dispatch or replay");
                assertNull(peer.failure.get());
            }
        } finally {
            releaseGroup.countDown();
        }
    }

    ClientEnvironment delayedGroup(ClientFakeIT.Peer peer, CountDownLatch entered, CountDownLatch release) {
        ClientEnvironment base = peer.environment();
        return new ClientEnvironment() {
            @Override public HttpRpc http(SdkConfig config, Lifetime life) { return base.http(config, life); }
            @Override public FrameLink.Dialer dialer() {
                FrameLink.Dialer original = base.dialer();
                return (uri, maximum, context) -> {
                    if (uri.getPath().startsWith("/agmsg/")) {
                        entered.countDown();
                        try { assertTrue(release.await(10, TimeUnit.SECONDS), "Group 夹具门闩必须释放"); }
                        catch (InterruptedException error) { Thread.currentThread().interrupt(); throw new AssertionError(error); }
                    }
                    return original.connect(uri, maximum, context);
                };
            }
        };
    }
}
