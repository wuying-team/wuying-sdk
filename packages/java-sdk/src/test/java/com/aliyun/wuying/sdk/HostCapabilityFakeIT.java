package com.aliyun.wuying.sdk;

import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.model.*;
import com.aliyun.wuying.sdk.internal.transport.*;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.*;

class HostCapabilityFakeIT {
    @TempDir Path temp;

    @Test
    void broadcastDeliversEveryBackToBackResponseOnce() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store =
                        new SqliteTransportStore(temp.resolve("broadcast.db"));
                CallContext ctx = CallContext.defaults()) {
            peer.broadcast = true;
            AgMessageConfig config =
                    AgMessageConfig.builder(peer.server.url("/").toString())
                            .role(AgMessageConfig.Role.MACHINE)
                            .durableBatch(false)
                            .disableGroupMessage(true)
                            .build();
            try (AgMessageClient client =
                    HostTestFactory.create(
                            config,
                            c -> new AgMessageClient.Credential("human", "secret"),
                            store,
                            peer.environment())) {
                Set<String> deliveries = ConcurrentHashMap.newKeySet();
                CountDownLatch got = new CountDownLatch(3);
                client.onRelayBroadcastResponse(
                        r -> {
                            assertTrue(deliveries.add((String) r.get("deliveryId")));
                            got.countDown();
                        });
                ClientFakeIT.get(client.connect(ctx));
                ClientFakeIT.get(client.waitRelayReady(ctx));
                Map<String, Object> options = new HashMap<>();
                options.put("targetUserId", "machine");
                options.put("requestId", "broadcast");
                options.put("data", Collections.singletonMap("opaque", true));
                ClientFakeIT.get(client.relayBroadcastRequest(options, ctx));
                assertTrue(got.await(5, TimeUnit.SECONDS));
                assertEquals(3, deliveries.size());
                assertNull(peer.failure.get());
            }
        }
    }

    @Test
    void historyFollowsSmallPagesAndNeverInvokesDurableHandler() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("history.db"));
                CallContext ctx = CallContext.defaults()) {
            peer.conversation = "history";
            peer.historyPageLimit = 2;
            for (int n = 0; n < 5; n++) {
                peer.row(
                        "conversation",
                        "history",
                        com.aliyun.wuying.sdk.internal.protocol.Json.object());
            }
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
                            peer.environment())) {
                client.onDurableMessage((c, m) -> fail("Explicit history invoked handler"));
                ClientFakeIT.get(client.connect(ctx));
                ClientFakeIT.get(client.waitReady(ctx));
                Map<String, Object> result =
                        ClientFakeIT.get(client.getHistory("agv_history", "0", 5, ctx));
                assertEquals(5, ((List<?>) result.get("records")).size());
                assertEquals(3, peer.historyReads.get());
                assertEquals("5", result.get("nextAfterSeq"));
            }
        }
    }

    @Test
    void nullAsyncParametersFailThroughStages() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("null.db"));
                CallContext ctx = CallContext.defaults();
                AgMessageClient client =
                        HostTestFactory.create(
                                AgMessageConfig.builder(peer.server.url("/").toString()).build(),
                                c -> new AgMessageClient.Credential("human", "secret"),
                                store,
                                peer.environment())) {
            for (CompletionStage<?> stage :
                    Arrays.asList(
                            client.relayBroadcastRequest(null, ctx),
                            client.updateDevices(null, ctx),
                            client.getDevicePresence(null, ctx))) {
                ExecutionException error =
                        assertThrows(ExecutionException.class, () -> ClientFakeIT.get(stage));
                assertEquals("INVALID_ARGUMENT", BusinessService.unwrap(error).getCode());
            }
        }
    }
}
