package com.aliyun.wuying.sdk;

import static com.aliyun.wuying.sdk.ClientFakeIT.get;
import static com.aliyun.wuying.sdk.internal.business.Values.*;

import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.internal.transport.*;
import com.fasterxml.jackson.databind.JsonNode;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.*;

class NodeTransportFakeIT {
    @TempDir Path temp;

    AgMessageClient relay(ClientFakeIT.Peer peer, SqliteTransportStore store) {
        return HostTestFactory.create(
                AgMessageConfig.builder(peer.server.url("/").toString())
                        .disableGroupMessage(true)
                        .build(),
                c -> new AgMessageClient.Credential("human", "secret"),
                store,
                peer.environment());
    }

    @Test
    void negotiatedRelayWritesMonotonicFencesAndFrozenRetryCannotMoveToNewSession()
            throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("fence.db"));
                CallContext ctx = CallContext.defaults()) {
            peer.relayModes = true;
            peer.broadcast = true;
            try (AgMessageClient client = relay(peer, store)) {
                get(client.connect(ctx));
                List<CompletionStage<Map<String, Object>>> futures = new ArrayList<>();
                for (int i = 0; i < 12; i++)
                    futures.add(client.relayRequest(mapOptions("request-" + i), ctx));
                for (CompletionStage<?> future : futures) get(future);
                assertEquals(12, peer.relayRequests.size());
                for (int i = 0; i < 12; i++) {
                    JsonNode fence = peer.relayRequests.get(i).path("requestFence");
                    assertEquals(i + 1, fence.path("sequence").asInt());
                    assertEquals("rs1", text(fence, "sessionId"));
                }
                peer.relaySocket.close(1001, "reconnect");
                HostFakeIT.waitFor(() -> peer.relayHellos.get() >= 2);
                get(client.relayRequest(mapOptions("new-session"), ctx));
                assertEquals(
                        "rs2", text(peer.relayRequests.get(12).path("requestFence"), "sessionId"));
                assertEquals(
                        "REQUEST_STATE_LOST",
                        BusinessService.unwrap(
                                        assertThrows(
                                                ExecutionException.class,
                                                () -> get(client.relayRetry("request-0", ctx))))
                                .getCode());
                assertEquals(13, peer.relayRequests.size());
                assertNull(peer.failure.get());
            }
        }
    }

    Map<String, Object> mapOptions(String id) {
        Map<String, Object> values = new HashMap<>();
        values.put("requestId", id);
        values.put("targetUserId", "machine");
        values.put("data", Collections.singletonMap("opaque", true));
        return values;
    }

    @Test
    void explicitUnknownNegotiationFieldAllowsLegacyHandshake() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("legacy.db"));
                CallContext ctx = CallContext.defaults()) {
            peer.legacyRelayOnly = true;
            peer.broadcast = true;
            try (AgMessageClient client = relay(peer, store)) {
                get(client.connect(ctx));
                get(client.relayRequest(mapOptions("legacy"), ctx));
                assertEquals(2, peer.relayHellos.get());
                assertFalse(peer.relayRequests.get(0).has("requestFence"));
                assertNull(peer.failure.get());
            }
        }
    }

    @Test
    void machineDefaultNegotiatesOrderedBatchAndReturnsAcceptedWithoutSequence() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("machine.db"));
                CallContext ctx = CallContext.defaults()) {
            AgMessageConfig config =
                    AgMessageConfig.builder(peer.server.url("/").toString())
                            .role(AgMessageConfig.Role.MACHINE)
                            .receiveMode(AgMessageConfig.ReceiveMode.PUBLISH_ONLY)
                            .disableControlRelay(true)
                            .build();
            assertTrue(config.durableBatch);
            try (AgMessageClient client =
                    HostTestFactory.create(
                            config,
                            c -> new AgMessageClient.Credential("human", "secret"),
                            store,
                            peer.environment())) {
                get(client.connect(ctx));
                String group = "agv_" + String.join("", Collections.nCopies(64, "a"));
                Map<String, Object> data = Collections.singletonMap("type", "event");
                Map<String, Object> receipt =
                        get(client.publishDurable(group, "message", data, ctx));
                assertEquals("accepted", receipt.get("state"));
                assertEquals(Boolean.FALSE, receipt.get("persisted"));
                assertNull(receipt.get("seq"));
                get(client.publishDurable(group, "message", data, ctx));
                get(client.retryPublish("message", ctx));
                assertEquals(1, peer.publishes.get());
                assertNull(peer.failure.get());
            }
        }
    }

    @Test
    void configuredBatchBudgetFlowsThroughPublicHostAndRetainsUnknownQueue() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("machine-options.db"));
                CallContext ctx = CallContext.defaults()) {
            AgMessageConfig config = AgMessageConfig.builder(peer.server.url("/").toString())
                    .role(AgMessageConfig.Role.MACHINE)
                    .receiveMode(AgMessageConfig.ReceiveMode.PUBLISH_ONLY)
                    .disableControlRelay(true)
                    .durableBatch(DurableBatchOptions.builder().maxRequestBytes(1).build())
                    .build();
            try (AgMessageClient client = HostTestFactory.create(config,
                    c -> new AgMessageClient.Credential("human", "secret"), store, peer.environment())) {
                get(client.connect(ctx));
                String group = "agv_" + String.join("", Collections.nCopies(64, "a"));
                assertEquals("PERSISTENCE_UNKNOWN", BusinessService.unwrap(assertThrows(
                        ExecutionException.class, () -> get(client.publishDurable(group,
                                "configured-message", Collections.singletonMap("type", "event"), ctx)))).getCode());
                assertEquals(0, peer.publishes.get());
                assertEquals("unknown", get(client.getPublishState(group, "configured-message", ctx)).get("state"));
                assertNull(peer.failure.get());
            }
        }
    }
}
