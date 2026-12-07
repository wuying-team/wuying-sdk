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

class PublishFakeIT {
    @TempDir Path temp;

    AgMessageClient client(ClientFakeIT.Peer peer, TransportStore store) {
        return HostTestFactory.create(
                AgMessageConfig.builder(peer.server.url("/").toString())
                        .role(AgMessageConfig.Role.MACHINE)
                        .durableBatch(false)
                        .receiveMode(AgMessageConfig.ReceiveMode.PUBLISH_ONLY)
                        .disableControlRelay(true)
                        .sdk(SdkConfig.builder().streamingEnabled(true).build())
                        .build(),
                c -> new AgMessageClient.Credential("human", "secret"),
                store,
                peer.environment());
    }

    void connect(ClientFakeIT.Peer peer, AgMessageClient client, CallContext ctx) throws Exception {
        peer.conversation = "publish";
        ClientFakeIT.get(client.connect(ctx));
        ClientFakeIT.get(client.waitReady(ctx));
        ClientFakeIT.get(client.getVirtualGroup("agv_publish", ctx));
    }

    @Test
    void unknownStreamStartCanBeConfirmedBeforeEndAndConfirmedPacketNeverResends()
            throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("publish.db"));
                AgMessageClient client = client(peer, store);
                CallContext ctx = CallContext.defaults()) {
            connect(peer, client, ctx);
            peer.publishUnknown = true;
            ExecutionException failure =
                    assertThrows(
                            ExecutionException.class,
                            () ->
                                    ClientFakeIT.get(
                                            client.publishStream(
                                                    "agv_publish",
                                                    "start",
                                                    "stream",
                                                    "start",
                                                    Collections.singletonMap("type", "opaque"),
                                                    ctx)));
            assertEquals("PERSISTENCE_UNKNOWN", BusinessService.unwrap(failure).getCode());
            assertThrows(
                    ExecutionException.class,
                    () ->
                            ClientFakeIT.get(
                                    client.publishStream(
                                            "agv_publish",
                                            "end",
                                            "stream",
                                            "end",
                                            Collections.singletonMap("type", "opaque"),
                                            ctx)));
            peer.publishUnknown = false;
            assertEquals(
                    "accepted",
                    ClientFakeIT.get(client.getPublishState("agv_publish", "start", ctx))
                            .get("state"));
            ClientFakeIT.get(client.retryPublish("start", ctx));
            assertEquals(1, peer.publishes.get());
            ClientFakeIT.get(
                    client.publishStream(
                            "agv_publish",
                            "end",
                            "stream",
                            "end",
                            Collections.singletonMap("type", "opaque"),
                            ctx));
            assertEquals("2", peer.published.get("end").path("stream").path("seq").asText());
            assertEquals(2, peer.publishes.get());
        }
    }

    @Test
    void wrongStreamEchoDoesNotReleaseEndBarrier() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("wrong.db"));
                AgMessageClient client = client(peer, store);
                CallContext ctx = CallContext.defaults()) {
            connect(peer, client, ctx);
            peer.wrongStreamEcho = true;
            assertThrows(
                    ExecutionException.class,
                    () ->
                            ClientFakeIT.get(
                                    client.publishStream(
                                            "agv_publish",
                                            "start",
                                            "stream",
                                            "start",
                                            Collections.singletonMap("type", "opaque"),
                                            ctx)));
            assertThrows(
                    ExecutionException.class,
                    () ->
                            ClientFakeIT.get(
                                    client.publishStream(
                                            "agv_publish",
                                            "end",
                                            "stream",
                                            "end",
                                            Collections.singletonMap("type", "opaque"),
                                            ctx)));
            assertEquals(1, peer.publishes.get());
        }
    }

    @Test
    void acceptedOrdinaryPublishAndRetryUseDurableLocalReceipt() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("receipt.db"));
                AgMessageClient client = client(peer, store);
                CallContext ctx = CallContext.defaults()) {
            connect(peer, client, ctx);
            Map<String, Object> data = Collections.singletonMap("type", "opaque");
            ClientFakeIT.get(client.publishDurable("agv_publish", "same", data, ctx));
            ClientFakeIT.get(client.publishDurable("agv_publish", "same", data, ctx));
            ClientFakeIT.get(client.retryPublish("same", ctx));
            assertEquals(1, peer.publishes.get());
        }
    }

    @Test
    void customStoreAlwaysReceivesNonNullBoundedContext() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore sqlite = new SqliteTransportStore(temp.resolve("custom.db"));
                CallContext ctx = CallContext.defaults()) {
            TransportStore strict =
                    new TransportStore() {
                        public <T> T transaction(
                                CallContext context,
                                java.util.function.Function<Transaction, T> operation) {
                            assertNotNull(context);
                            context.check(false);
                            return sqlite.transaction(context, operation);
                        }

                        public void close() {}
                    };
            try (AgMessageClient client = client(peer, strict)) {
                connect(peer, client, ctx);
                assertNotNull(client.clientInstanceId());
                ClientFakeIT.get(
                        client.publishDurable(
                                "agv_publish",
                                "strict",
                                Collections.singletonMap("type", "opaque"),
                                ctx));
            }
        }
    }

    @Test
    void acceptedDurableStateCanUpgradeToPersistedWithoutRepublishingOrLocalMergeInPublishOnly()
            throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("upgrade.db"));
                AgMessageClient client = client(peer, store);
                CallContext ctx = CallContext.defaults()) {
            connect(peer, client, ctx);
            assertEquals(
                    "accepted",
                    ClientFakeIT.get(
                                    client.publishDurable(
                                            "agv_publish",
                                            "upgrade",
                                            Collections.singletonMap("type", "opaque"),
                                            ctx))
                            .get("state"));
            peer.publishPersisted = true;
            assertEquals(
                    "persisted",
                    ClientFakeIT.get(client.getPublishState("agv_publish", "upgrade", ctx))
                            .get("state"));
            assertEquals(1, peer.publishStateReads.get());
            assertEquals(1, peer.publishes.get());
            assertNull(ClientFakeIT.get(client.loadDurableMessage("agv_publish", "1", ctx)));
            assertEquals(
                    "persisted",
                    ClientFakeIT.get(client.getPublishState("agv_publish", "upgrade", ctx))
                            .get("state"));
            assertEquals(1, peer.publishStateReads.get());
        }
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(booleans = {false, true})
    void persistedSelfPublishMergesInboxAndAdvancesWithoutCallingRemoteHandler(boolean earlyPush)
            throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("self.db"));
                CallContext ctx = CallContext.defaults()) {
            peer.conversation = "publish";
            peer.publishPersisted = true;
            peer.pushBeforePublishResult = earlyPush;
            com.aliyun.wuying.sdk.internal.transport.AgMessageConfig config =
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
                java.util.concurrent.atomic.AtomicInteger remote =
                        new java.util.concurrent.atomic.AtomicInteger();
                client.onDurableMessage((c, m) -> remote.incrementAndGet());
                ClientFakeIT.get(client.connect(ctx));
                ClientFakeIT.get(client.waitReady(ctx));
                ClientFakeIT.get(
                        client.publishDurable(
                                "agv_publish",
                                "own",
                                Collections.singletonMap("type", "opaque"),
                                ctx));
                assertEquals(
                        "own",
                        ClientFakeIT.get(client.loadDurableMessage("agv_publish", "1", ctx))
                                .get("clientMessageId"));
                HostFakeIT.waitFor(
                        () -> {
                            try {
                                return ClientFakeIT.get(
                                                client.getGroupSyncState("agv_publish", ctx))
                                        .appliedSeq
                                        .equals("1");
                            } catch (Exception e) {
                                throw new AssertionError(e);
                            }
                        });
                assertEquals(0, remote.get());
            }
        }
    }

    @Test
    void firstMetadataCacheKeepsAlreadyConfirmedPublishOnlyOutbox() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store =
                        new SqliteTransportStore(temp.resolve("initial-cache.db"));
                AgMessageClient client = client(peer, store);
                CallContext ctx = CallContext.defaults()) {
            peer.conversation = "publish";
            ClientFakeIT.get(client.connect(ctx));
            ClientFakeIT.get(client.waitReady(ctx));
            ClientFakeIT.get(
                    client.publishDurable(
                            "agv_publish",
                            "before-metadata",
                            Collections.singletonMap("type", "opaque"),
                            ctx));
            ClientFakeIT.get(client.getVirtualGroup("agv_publish", ctx));
            assertEquals(
                    "accepted",
                    ClientFakeIT.get(client.retryPublish("before-metadata", ctx)).get("state"));
            assertEquals(1, peer.publishes.get());
        }
    }
}
