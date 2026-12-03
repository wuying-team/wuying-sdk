package com.aliyun.wuying.sdk;

import static com.aliyun.wuying.sdk.ClientFakeIT.get;
import static com.aliyun.wuying.sdk.internal.business.Values.*;
import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.aliyun.wuying.sdk.internal.transport.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import java.nio.file.Path;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;

class HostNodeParityFakeIT {
    @TempDir Path temp;

    AgMessageClient client(ClientFakeIT.Peer peer, SqliteTransportStore store, SdkConfig sdk) {
        return HostTestFactory.create(AgMessageConfig.builder(peer.server.url("/").toString())
                .disableControlRelay(true).sdk(sdk).build(),
                c -> new AgMessageClient.Credential("human", "secret-token"), store, peer.environment());
    }

    static void reply(ClientFakeIT.Peer peer, okhttp3.WebSocket socket, JsonNode request, JsonNode result) {
        peer.sendGroup(socket, object("t", "call_result", "frameId", request.path("frameId"),
                "operation", request.path("operation"), "result", result));
    }

    static void await(CountDownLatch latch) {
        try { assertTrue(latch.await(10, TimeUnit.SECONDS)); }
        catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new AssertionError(e); }
    }

    @Test void directoryWaitRequiresOnlyAuthenticationAndStatusReportsActualSync() throws Exception {
        CountDownLatch historySelection = new CountDownLatch(1), release = new CountDownLatch(1);
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("directory.db"));
                CallContext ctx = CallContext.defaults();
                AgMessageClient client = client(peer, store, SdkConfig.builder().build())) {
            peer.groupHandlers.put("list_recent_virtual_groups", (socket, frame) -> {
                historySelection.countDown(); await(release);
                reply(peer, socket, frame, object("groups", Collections.emptyList(),
                        "selectionComplete", true, "indexSource", "ots", "indexGeneration", "g",
                        "indexUpdatedAtMs", 1));
            });
            List<String> states = new CopyOnWriteArrayList<>();
            client.onStatus(status -> states.add((String)status.get("state")));
            get(client.connect(ctx));
            assertTrue(historySelection.await(5, TimeUnit.SECONDS));
            get(client.waitForGroupDirectory(ctx));
            assertEquals("syncing", client.linkState("group_message"));
            assertEquals(0, peer.historyReads.get());
            try (CallContext shortWait = CallContext.withTimeout(Duration.ofMillis(100))) {
                assertThrows(ExecutionException.class, () -> get(client.waitReady(shortWait)));
            }
            release.countDown();
            get(client.waitReady(ctx));
            HostFakeIT.waitFor(() -> states.contains("ready"));
            assertTrue(states.indexOf("authenticated") < states.indexOf("syncing"));
            assertTrue(states.indexOf("syncing") < states.indexOf("ready"));
            assertEquals("closed", client.linkState("control_relay"));
            assertNull(peer.failure.get());
        } finally { release.countDown(); }
    }

    @Test void coldHintsAndIndependentHistoryDoNotActivateOrApplyAndLiveReceivedIsNotAnAck() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("received.db"));
                CallContext ctx = CallContext.defaults();
                AgMessageClient client = client(peer, store, SdkConfig.builder().build())) {
            peer.conversation = "cold";
            AtomicInteger cold = new AtomicInteger(), received = new AtomicInteger(), applied = new AtomicInteger();
            client.onColdGroupUpdate(id -> { assertEquals("agv_cold", id); cold.incrementAndGet(); });
            client.onReceived(message -> {
                assertEquals("cold", message.get("verifiedConversationId"));
                assertEquals("durable", message.get("deliveryClass"));
                received.incrementAndGet();
            });
            get(client.connect(ctx)); get(client.waitReady(ctx));
            get(client.refreshGroupDirectory(ctx));
            assertEquals("deferred", get(client.getGroupSyncState("agv_cold", ctx)).state);
            peer.row("conversation", "cold", Json.object()); peer.push();
            HostFakeIT.waitFor(() -> cold.get() > 0);
            GroupSyncState before = get(client.getGroupSyncState("agv_cold", ctx));
            assertEquals("0", before.receivedSeq); assertEquals("0", before.appliedSeq);
            assertTrue(before.hasUpdates); assertEquals(0, received.get());
            assertEquals(0, peer.historyReads.get());
            assertNull(get(client.loadDurableMessage("agv_cold", "1", ctx)));
            int reads = peer.historyReads.get();
            Map<String, Object> page = get(client.readHistoryPage("agv_cold", "0", 1, ctx));
            assertEquals(1, ((List<?>)page.get("records")).size());
            assertEquals(reads + 1, peer.historyReads.get());
            assertEquals("0", get(client.getGroupSyncState("agv_cold", ctx)).appliedSeq);
            assertEquals(0, received.get());
            Subscription handler = client.onDurableMessage((c, message) -> applied.incrementAndGet());
            get(client.syncGroup("agv_cold", ctx)); handler.close();
            assertEquals(1, applied.get());
            peer.row("conversation", "cold", Json.object()); peer.push();
            HostFakeIT.waitFor(() -> received.get() == 1);
            peer.push();
            HostFakeIT.waitFor(() -> {
                try { return get(client.getGroupSyncState("agv_cold", ctx)).receivedSeq.equals("2"); }
                catch (Exception e) { throw new AssertionError(e); }
            });
            assertEquals("1", get(client.getGroupSyncState("agv_cold", ctx)).appliedSeq);
            assertEquals(1, received.get()); assertEquals(1, applied.get());
            client.onDurableMessage((c, message) -> applied.incrementAndGet());
            HostFakeIT.waitFor(() -> {
                try { return get(client.getGroupSyncState("agv_cold", ctx)).appliedSeq.equals("2"); }
                catch (Exception e) { throw new AssertionError(e); }
            });
            assertEquals(2, applied.get()); assertEquals(1, received.get());
            assertNull(peer.failure.get());
        }
    }

    @Test void historyPageStopsAfterOneSmallServerPageAndDoesNotCreateSyncState() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("one-page.db"));
                CallContext ctx = CallContext.defaults();
                AgMessageClient client = HostTestFactory.create(
                        AgMessageConfig.builder(peer.server.url("/").toString())
                                .receiveMode(AgMessageConfig.ReceiveMode.PUBLISH_ONLY)
                                .disableControlRelay(true).build(),
                        c -> new AgMessageClient.Credential("human", "secret"), store, peer.environment())) {
            peer.conversation = "pages";
            peer.historyPageLimit = 2;
            for (int i = 0; i < 5; i++) peer.row("conversation", "pages", Json.object());
            get(client.connect(ctx)); get(client.waitReady(ctx));
            Map<String, Object> page = get(client.readHistoryPage("agv_pages", "0", 5, ctx));
            assertEquals(2, ((List<?>)page.get("records")).size());
            assertEquals(Boolean.TRUE, page.get("more")); assertEquals("2", page.get("nextAfterSeq"));
            assertEquals(1, peer.historyReads.get());
            assertTrue(get(client.listGroupSyncStates(ctx)).isEmpty());
            assertEquals(5, ((List<?>)get(client.getHistory("agv_pages", "0", 5, ctx)).get("records")).size());
            assertEquals(4, peer.historyReads.get());
            assertNull(peer.failure.get());
        }
    }

    @Test void groupReadsUseCidFirstLocatorAndNeverHideOnlineRevocationBehindCache() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("read.db"));
                CallContext ctx = CallContext.defaults();
                AgMessageClient client = client(peer, store, SdkConfig.builder().build())) {
            peer.conversation = "business-cid";
            AtomicInteger locators = new AtomicInteger();
            peer.groupHandlers.put("resolve_virtual_group_v1", (socket, frame) -> {
                assertEquals("business-cid", text(frame.path("request"), "conversationId"));
                assertFalse(frame.has("proof"));
                assertFalse(frame.path("request").has("controllerUserId"));
                locators.incrementAndGet(); reply(peer, socket, frame, peer.metadata());
            });
            get(client.connect(ctx)); get(client.waitReady(ctx));
            Map<String, Object> resolved = get(client.resolveConversationGroup("business-cid", ctx));
            assertEquals("agv_business-cid", resolved.get("groupId"));
            assertEquals(1, locators.get()); assertEquals(0, peer.historyReads.get());
            assertEquals(1, get(client.listGroups(false, ctx)).size());
            assertEquals("business-cid", get(client.getGroup("agv_business-cid", ctx)).get("conversationId"));
            peer.groupHandlers.put("get_virtual_group", (socket, frame) -> peer.sendGroup(socket,
                    object("t", "error", "frameId", frame.path("frameId"),
                            "code", "NOT_VIRTUAL_GROUP_MEMBER", "retryable", false)));
            assertEquals("NOT_VIRTUAL_GROUP_MEMBER", BusinessService.unwrap(assertThrows(
                    ExecutionException.class, () -> get(client.getGroup("agv_business-cid", ctx)))).getCode());
            assertEquals(0, peer.historyReads.get());
            assertNull(peer.failure.get());
        }
    }

    @Test void staleDirectoryReplyCannotReopenRevokedMembership() throws Exception {
        CountDownLatch entered = new CountDownLatch(1), release = new CountDownLatch(1);
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("revoked.db"));
                CallContext ctx = CallContext.defaults();
                AgMessageClient client = client(peer, store, SdkConfig.builder().build())) {
            peer.conversation = "revoked";
            get(client.connect(ctx)); get(client.waitReady(ctx)); get(client.refreshGroupDirectory(ctx));
            peer.groupHandlers.put("get_virtual_group", (socket, frame) -> {
                entered.countDown(); await(release); reply(peer, socket, frame, peer.metadata());
            });
            CompletionStage<Map<String, Object>> delayed = client.getGroup("agv_revoked", ctx);
            assertTrue(entered.await(5, TimeUnit.SECONDS));
            peer.sendGroup(peer.groupSocket, object("t", "group_changed", "groupId", "agv_revoked",
                    "event", "removed", "membershipGeneration", 1, "memberRevision", 2, "joinedAtMs", 1));
            HostFakeIT.waitFor(() -> {
                try { return get(client.getGroupSyncState("agv_revoked", ctx)).state.equals("revoked"); }
                catch (Exception e) { throw new AssertionError(e); }
            });
            release.countDown();
            assertEquals("NOT_VIRTUAL_GROUP_MEMBER", BusinessService.unwrap(assertThrows(
                    ExecutionException.class, () -> get(delayed))).getCode());
            assertTrue(get(client.listGroups(false, ctx)).isEmpty());
            assertEquals("revoked", get(client.getGroupSyncState("agv_revoked", ctx)).state);
            assertNull(peer.failure.get());
        } finally { release.countDown(); }
    }

    @Test void queuedLiveNotificationIsDiscardedAfterMembershipRevocation() throws Exception {
        CountDownLatch blocked = new CountDownLatch(2), release = new CountDownLatch(1);
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("queued-received.db"));
                CallContext ctx = CallContext.defaults();
                AgMessageClient client = client(peer, store, SdkConfig.builder().build())) {
            peer.conversation = "queued";
            get(client.connect(ctx)); get(client.waitReady(ctx)); get(client.syncGroup("agv_queued", ctx));
            AtomicInteger received = new AtomicInteger();
            client.onReceived(message -> received.incrementAndGet());
            Subscription first = client.onLinkState(links -> { blocked.countDown(); await(release); });
            Subscription second = client.onLinkState(links -> { blocked.countDown(); await(release); });
            assertTrue(blocked.await(5, TimeUnit.SECONDS));
            peer.row("conversation", "queued", Json.object()); peer.push();
            HostFakeIT.waitFor(() -> {
                try { return get(client.getGroupSyncState("agv_queued", ctx)).receivedSeq.equals("1"); }
                catch (Exception e) { throw new AssertionError(e); }
            });
            peer.sendGroup(peer.groupSocket, object("t", "group_changed", "groupId", "agv_queued",
                    "event", "removed", "membershipGeneration", 1, "memberRevision", 2, "joinedAtMs", 1));
            HostFakeIT.waitFor(() -> {
                try { return get(client.getGroupSyncState("agv_queued", ctx)).state.equals("revoked"); }
                catch (Exception e) { throw new AssertionError(e); }
            });
            first.close(); second.close(); release.countDown();
            CountDownLatch drained = new CountDownLatch(1);
            Subscription drain = client.onLinkState(ignored -> drained.countDown());
            assertTrue(drained.await(5, TimeUnit.SECONDS)); drain.close();
            assertEquals(0, received.get());
            assertTrue(get(client.listGroups(false, ctx)).isEmpty());
            assertNull(peer.failure.get());
        } finally { release.countDown(); }
    }

    @Test void streamObserversHaveIndependentWorkersAndNodePacketShape() throws Exception {
        CountDownLatch blocked = new CountDownLatch(1), release = new CountDownLatch(1), received = new CountDownLatch(2);
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                SqliteTransportStore store = new SqliteTransportStore(temp.resolve("streams.db"));
                CallContext ctx = CallContext.defaults();
                AgMessageClient client = client(peer, store, SdkConfig.builder().streamingEnabled(true).build())) {
            peer.conversation = "streams";
            get(client.connect(ctx)); get(client.waitReady(ctx)); get(client.syncGroup("agv_streams", ctx));
            Subscription slow = client.subscribeStreamEvents((c, event) -> { blocked.countDown(); await(release); });
            client.subscribeStreamEvents(event -> { throw new IllegalStateException("observer failure"); });
            List<Map<String, Object>> events = new CopyOnWriteArrayList<>();
            client.subscribeStreamEvents(event -> { events.add(event); received.countDown(); });
            peer.sendGroup(peer.groupSocket, packet(1, "start"));
            assertTrue(blocked.await(5, TimeUnit.SECONDS));
            peer.sendGroup(peer.groupSocket, packet(2, "end"));
            assertTrue(received.await(5, TimeUnit.SECONDS));
            assertEquals("packet", events.get(0).get("type"));
            Map<?, ?> packet = (Map<?, ?>)events.get(0).get("packet");
            assertEquals("1", packet.get("seq")); assertEquals("stream-id", packet.get("streamId"));
            assertEquals(Boolean.FALSE, packet.get("replayed"));
            assertEquals("opaque-scalar", ((Map<?, ?>)packet.get("data")).get("value"));
            assertEquals("end", ((Map<?, ?>)events.get(1).get("packet")).get("phase"));
            slow.close(); release.countDown();
            assertNull(peer.failure.get());
        } finally { release.countDown(); }
    }

    static JsonNode packet(int seq, String phase) {
        return object("t", "delivery", "groupId", "agv_streams", "senderUserId", "machine",
                "messageId", "message-" + seq, "clientMessageId", "client-" + seq,
                "deliveryClass", "transient", "seq", null, "data", object("type", "opaque", "value", "opaque-scalar"),
                "stream", object("id", "stream-id", "seq", String.valueOf(seq), "phase", phase,
                        "issuedAtMs", 123));
    }
}
