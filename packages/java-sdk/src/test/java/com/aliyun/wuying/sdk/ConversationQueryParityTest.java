package com.aliyun.wuying.sdk;

import static com.aliyun.wuying.sdk.internal.business.Values.*;
import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.config.ClientOptions;
import com.aliyun.wuying.sdk.config.SdkConfig;
import com.aliyun.wuying.sdk.manager.ConversationManager;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import java.nio.file.Path;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class ConversationQueryParityTest {
    @TempDir Path directory;

    @Test
    void listConversationsMatchesNodePinOrderingAndAgentMembership() throws Exception {
        try (Fixture fixture = new Fixture(directory.resolve("list.db"))) {
            assertEquals("ready", fixture.synced.state);
            assertEquals("5", fixture.synced.appliedSeq);
            assertInitialDurableRows(fixture);
            ConversationQuery query = fixture.query();
            query.pin = "all";
            assertEquals(Arrays.asList("pinned-later", "root", "unpinned"), fixture.ids(query));
            query.order = "activity";
            assertEquals(Arrays.asList("pinned-later", "root", "unpinned"), fixture.ids(query));
            query.order = "pinned";
            assertEquals(Arrays.asList("root", "pinned-later", "unpinned"), fixture.ids(query));
            query.pin = "pinned";
            assertEquals(Arrays.asList("root", "pinned-later"), fixture.ids(query));
            query.pin = "unpinned";
            assertEquals(Collections.singletonList("unpinned"), fixture.ids(query));
            query.pin = "all";
            query.agentId = "target-agent";
            assertEquals(Arrays.asList("root", "pinned-later"), fixture.ids(query));
            query.agentId = "nonmember-agent";
            assertTrue(fixture.ids(query).isEmpty());
            assertNull(fixture.peer.failure.get());
        }
    }

    @Test
    void syncGroupAsTheFirstBusinessCallPreparesRuntimeAndAppliesDurableHistory() throws Exception {
        try (Fixture fixture = new Fixture(directory.resolve("sync-group.db"), true)) {
            assertEquals("ready", fixture.synced.state);
            assertEquals("5", fixture.synced.receivedSeq);
            assertEquals("5", fixture.synced.appliedSeq);
            assertInitialDurableRows(fixture);
            assertEquals(Arrays.asList("pinned-later", "root", "unpinned"), fixture.ids(fixture.query()));
            assertNull(fixture.peer.failure.get());
        }
    }

    @Test
    void conversationCursorsCannotBeReusedForAnotherPinOrOrderScope() throws Exception {
        try (Fixture fixture = new Fixture(directory.resolve("cursor.db"))) {
            ConversationQuery query = fixture.query();
            query.pin = "all";
            query.order = "activity";
            query.limit = 1;
            Page<Conversation> first = await(fixture.manager.listConversations(query, fixture.context));
            assertNotNull(first.nextCursor);
            query.cursor = first.nextCursor;
            assertEquals(Collections.singletonList("root"), fixture.ids(query));
            query.pin = "pinned";
            assertEquals("INVALID_ARGUMENT", failure(fixture.manager.listConversations(query, fixture.context)).getCode());
            query.pin = "all";
            query.order = "pinned";
            assertEquals("INVALID_ARGUMENT", failure(fixture.manager.listConversations(query, fixture.context)).getCode());
        }
    }

    @Test
    void observeConversationsKeepsFrozenPinOrderAndMembershipFiltersAcrossUpdates() throws Exception {
        try (Fixture fixture = new Fixture(directory.resolve("observe.db"))) {
            ConversationQuery query = fixture.query();
            query.pin = "pinned";
            query.order = "pinned";
            query.agentId = "target-agent";
            BlockingQueue<List<String>> snapshots = new LinkedBlockingQueue<>();
            AtomicReference<BusinessException> error = new AtomicReference<>();
            com.aliyun.wuying.sdk.model.SubscriptionListener<Page<Conversation>> observer =
                    new com.aliyun.wuying.sdk.model.SubscriptionListener<Page<Conversation>>() {
                        @Override public void onSnapshot(Snapshot<Page<Conversation>> value) {
                            snapshots.add(ids(value.data));
                        }
                        @Override public void onError(BusinessException failure) { error.set(failure); }
                    };
            try (Subscription ignored = fixture.manager.subscribeConversations(query, observer, fixture.context)) {
                assertEquals(Arrays.asList("root", "pinned-later"), snapshots.poll(10, TimeUnit.SECONDS));
                query.pin = "all";
                query.order = "activity";
                query.agentId = "nonmember-agent";
                fixture.conversation("root", false, "2", "100", "group", "coordinator-agent");
                fixture.peer.push();
                List<String> expected = Collections.singletonList("pinned-later");
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
                List<String> next = null;
                while (System.nanoTime() < deadline && !expected.equals(next) && error.get() == null) {
                    next = snapshots.poll(100, TimeUnit.MILLISECONDS);
                }
                assertNull(error.get());
                assertEquals(expected, next);
            }
        }
    }

    @Test
    void invalidPinAndOrderAreRejectedBeforeAnyNetworkRequestForListAndObserve() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                WuyingClient client = client(peer, directory.resolve("invalid.db"));
                CallContext context = CallContext.defaults()) {
            ConversationManager manager = client.buildConversationManager(context);
            for (String field : Arrays.asList("pin", "order")) {
                ConversationQuery query = new ConversationQuery();
                query.runtimeId = "runtime";
                if (field.equals("pin")) query.pin = "invalid";
                else query.order = "invalid";
                assertEquals("INVALID_ARGUMENT", failure(manager.listConversations(query, context)).getCode());
                BlockingQueue<BusinessException> failures = new LinkedBlockingQueue<>();
                try (Subscription ignored = manager.subscribeConversations(query,
                        new com.aliyun.wuying.sdk.model.SubscriptionListener<Page<Conversation>>() {
                            @Override public void onSnapshot(Snapshot<Page<Conversation>> value) { fail("invalid query produced data"); }
                            @Override public void onError(BusinessException error) { failures.add(error); }
                        }, context)) {
                    BusinessException error = failures.poll(5, TimeUnit.SECONDS);
                    assertNotNull(error);
                    assertEquals("INVALID_ARGUMENT", error.getCode());
                }
            }
            assertEquals(0, peer.server.getRequestCount());
            assertEquals(0, peer.rpcCalls.get());
        }
    }

    @Test
    void combinedConfigurationRejectsThinkingWithoutNetworkOrPartialModelWrites() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
                WuyingClient client = client(peer, directory.resolve("config.db"));
                CallContext context = CallContext.defaults()) {
            ConversationManager manager = client.buildConversationManager(context);
            for (String model : Arrays.asList(null, "new-model")) {
                ConfigRequest request = new ConfigRequest();
                request.runtimeId = "runtime";
                request.conversationId = "root";
                request.expectedVersion = "version";
                request.config = new ConversationSettings();
                request.config.thinkingLevel = "high";
                request.config.modelId = model;
                BusinessException error = failure(manager.updateConversationConfig(request, context));
                assertEquals("UNSUPPORTED", error.getCode());
                assertEquals("not_started", error.getOutcome());
            }
            assertEquals(0, peer.server.getRequestCount());
            assertTrue(peer.relayRequests.isEmpty());
            assertEquals(0, peer.rpcCalls.get());
        }
    }

    @Test
    void individualThinkingConfigOptionStillUsesItsSupportedCommand() throws Exception {
        try (Fixture fixture = new Fixture(directory.resolve("option.db"))) {
            AtomicReference<JsonNode> option = new AtomicReference<>();
            fixture.peer.rpcHandlers.put("gateway.setConfigOption", params -> {
                option.set(params.deepCopy());
                return object("ok", true);
            });
            ConfigOptionRequest request = new ConfigOptionRequest();
            request.runtimeId = "runtime";
            request.conversationId = "root";
            request.optionId = "runtime.thinkingLevel";
            request.value = "high";
            assertEquals("root", await(fixture.manager.setConversationConfigOption(request, fixture.context)).conversationId);
            assertNotNull(option.get());
            assertEquals("runtime.thinkingLevel", text(option.get(), "optionId"));
            assertEquals("high", text(option.get(), "value"));
            assertNull(fixture.peer.failure.get());
        }
    }

    private static WuyingClient client(ClientFakeIT.Peer peer, Path database) {
        return client(peer, database, false);
    }

    private static WuyingClient client(ClientFakeIT.Peer peer, Path database, boolean scoped) {
        return new WuyingClient(ClientOptions.builder().loginToken("seed-secret").sessionId("s").endUserId("end-user").build(),
                SdkConfig.builder().appStreamEndpoint(peer.server.url("/").toString()).dataPath(database)
                        .readinessMode(scoped ? "scoped" : "legacy").build(), peer.environment());
    }

    private static void assertInitialDurableRows(Fixture fixture) throws Exception {
        ConversationRef ref = new ConversationRef();
        ref.runtimeId = "runtime";
        ref.conversationId = "root";
        assertEquals("root", await(fixture.manager.getConversation(ref, fixture.context)).data.name);
        MessageQuery query = new MessageQuery();
        query.runtimeId = ref.runtimeId;
        query.conversationId = ref.conversationId;
        Page<Message> messages = await(fixture.manager.listMessages(query, fixture.context));
        assertEquals(1, messages.items.size());
        assertEquals("initial-message", messages.items.get(0).messageId);
    }

    private static List<String> ids(Page<Conversation> page) {
        return page.items.stream().map(c -> c.conversationId).collect(Collectors.toList());
    }

    private static <T> T await(CompletionStage<T> stage) throws Exception {
        return stage.toCompletableFuture().get(15, TimeUnit.SECONDS);
    }

    private static BusinessException failure(CompletionStage<?> stage) {
        ExecutionException error = assertThrows(ExecutionException.class,
                () -> stage.toCompletableFuture().get(5, TimeUnit.SECONDS));
        assertTrue(error.getCause() instanceof BusinessException, error.toString());
        return (BusinessException) error.getCause();
    }

    private static final class Fixture implements AutoCloseable {
        final ClientFakeIT.Peer peer;
        final WuyingClient client;
        final CallContext context = CallContext.withTimeout(Duration.ofSeconds(45));
        final ConversationManager manager;
        final GroupSyncState synced;

        Fixture(Path database) throws Exception {
            this(database, false);
        }

        Fixture(Path database, boolean syncByGroup) throws Exception {
            peer = new ClientFakeIT.Peer();
            peer.conversation = "root";
            conversation("root", true, "2", "100", "group", "coordinator-agent");
            conversation("pinned-later", true, "10", "200", "primary", "target-agent");
            conversation("unpinned", false, "0", "300", "primary", "other-agent");
            peer.row("conversation_member", "member", object("op", "upsert", "conversation_id", "root",
                    "member_id", "member", "agent_identity_id", "target-agent", "role", "participant"));
            peer.row("conversation_message", "initial-message", object("op", "upsert", "conversation_id", "root",
                    "id", "initial-message", "member_id", "__user__", "message_sequence", 1,
                    "status", "completed", "created_at", 1, "summary_output_json", object("text", "initial history")));
            client = client(peer, database, syncByGroup);
            manager = client.buildConversationManager(context);
            assertEquals(0, peer.server.getRequestCount());
            // Explicit synchronization must prepare its own Runtime without a prior Agent query.
            if (syncByGroup) {
                GroupRef group = new GroupRef();
                group.runtimeId = "runtime";
                group.groupId = "agv_root";
                synced = await(InternalClientTestFactory.synchronizeGroup(manager,group, context));
            } else {
                ConversationRef root = new ConversationRef();
                root.runtimeId = "runtime";
                root.conversationId = "root";
                synced = await(InternalClientTestFactory.synchronize(manager,root, context));
            }
        }

        void conversation(String id, boolean pinned, String pinOrder, String activity, String role, String agent) {
            peer.row("conversation", id, object("op", "upsert", "conversation_id", id, "name", id,
                    "conversation_role", role, "conversation_kind", "standard", "agent_id", agent,
                    "pinned", pinned ? 1 : 0, "pinned_order", pinOrder, "last_activity_at", activity));
        }

        ConversationQuery query() {
            ConversationQuery query = new ConversationQuery();
            query.runtimeId = "runtime";
            return query;
        }

        List<String> ids(ConversationQuery query) throws Exception {
            return ConversationQueryParityTest.ids(await(manager.listConversations(query, context)));
        }

        @Override public void close() throws Exception {
            context.close();
            client.close();
            peer.close();
        }
    }
}
