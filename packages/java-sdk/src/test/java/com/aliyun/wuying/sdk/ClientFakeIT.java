package com.aliyun.wuying.sdk;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.*;
import com.aliyun.wuying.sdk.internal.business.*;
import com.aliyun.wuying.sdk.internal.http.*;
import com.aliyun.wuying.sdk.internal.protocol.*;
import com.aliyun.wuying.sdk.internal.transport.*;
import com.aliyun.wuying.sdk.manager.*;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import mockwebserver3.*;

import okhttp3.*;
import okhttp3.tls.*;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;

class ClientFakeIT {
    @TempDir Path temp;

    static <T> T get(CompletionStage<T> stage) throws Exception {
        return stage.toCompletableFuture().get(15, TimeUnit.SECONDS);
    }

    @Test
    void publicClientDualTlsLinksCreateSendTerminalObserveAndRestartWithoutReplay()
            throws Exception {
        try (Peer peer = new Peer()) {
            Path db = temp.resolve("client.db");
            SdkConfig config =
                    SdkConfig.builder()
                            .appStreamEndpoint(peer.server.url("/").toString())
                            .dataPath(db)
                            .build();
            ClientOptions options =
                    ClientOptions.builder()
                            .loginToken("seed-secret")
                            .sessionId("s")
                            .endUserId("end-user")
                            .build();
            ConversationRef ref;
            WuyingClient client = new WuyingClient(options, config, peer.environment());
            try (CallContext context = CallContext.withTimeout(java.time.Duration.ofSeconds(45))) {
                assertEquals(0, peer.server.getRequestCount());
                AgentManager agents = client.buildAgentManager(context);
                ConversationManager conversations = client.buildConversationManager(context);
                assertEquals(1, get(client.buildRuntimeManager(context).listRuntimes(context)).items.size());
                RuntimeRef runtime = new RuntimeRef();
                runtime.runtimeId = "runtime";
                assertEquals(1, get(agents.listAgents(runtime, context)).items.size());
                CreateRequest create = new CreateRequest();
                create.runtimeId = "runtime";
                create.mode = "single";
                create.agentId = "agent";
                create.name = "Java fake integration";
                ref = get(conversations.createConversation(create, context));

                assertEquals(
                        "Java fake integration",
                        get(conversations.getConversation(ref, context)).data.name);
                CountDownLatch observed = new CountDownLatch(1);
                com.aliyun.wuying.sdk.model.SubscriptionListener<Page<Message>> observer =
                        new com.aliyun.wuying.sdk.model.SubscriptionListener<Page<Message>>() {
                            public void onSnapshot(Snapshot<Page<Message>> snapshot) {
                                if (!snapshot.data.items.isEmpty()) {
                                    observed.countDown();
                                }
                            }

                            public void onError(BusinessException error) {}
                        };
                MessageQuery query = new MessageQuery();
                query.runtimeId = ref.runtimeId;
                query.conversationId = ref.conversationId;
                try (Subscription ignored =
                        conversations.subscribeMessages(query, observer, context)) {
                    SendRequest send = new SendRequest();
                    send.runtimeId = ref.runtimeId;
                    send.conversationId = ref.conversationId;
                    send.text = "hello";
                    MessageCompletion completion =
                            get(conversations.sendMessageAndWait(send, context));
                    assertEquals("completed", completion.turn.state);
                    assertEquals("turn", completion.accepted.turnId);
                    assertEquals(1, peer.sends.get());
                    assertTrue(observed.await(10, TimeUnit.SECONDS));
                }
                assertEquals(1, get(conversations.listMessages(query, context)).items.size());
                client.close();
                BusinessException closed =
                        BusinessService.unwrap(
                                assertThrows(
                                        ExecutionException.class,
                                        () -> get(conversations.getConversation(ref, context))));
                assertEquals("CLIENT_CLOSED", closed.getCode());
            } finally {
                client.close();
            }
            try (WuyingClient restarted = new WuyingClient(options, config, peer.environment());
                    CallContext context = CallContext.defaults()) {
                ConversationManager manager = restarted.buildConversationManager(context);

                assertNotNull(get(manager.getConversation(ref, context)).data);
                assertEquals(1, peer.sends.get());
            }
            assertTrue(peer.groupHellos.get() >= 2);
            assertTrue(peer.relayHellos.get() >= 2);
            assertNull(peer.failure.get());
        }
    }

    @RepeatedTest(3)
    void createWaitsForDelayedGroupHandshakeWithoutRepeatingWrite() throws Exception {
        CountDownLatch releaseGroup = new CountDownLatch(1);
        try (Peer peer = new Peer()) {
            ClientEnvironment trusted = peer.environment();
            ClientEnvironment delayed = new ClientEnvironment() {
                @Override
                public HttpRpc http(SdkConfig config, Lifetime life) {
                    return trusted.http(config, life);
                }

                @Override
                public FrameLink.Dialer dialer() {
                    FrameLink.Dialer dialer = trusted.dialer();
                    return (uri, max, ctx) -> {
                        if (uri.getPath().equals("/agmsg/v1/ws")) {
                            try {
                                assertTrue(releaseGroup.await(10, TimeUnit.SECONDS),
                                        "受控 group 握手必须在期限内释放");
                            } catch (InterruptedException e) {
                                Thread.currentThread().interrupt();
                                throw new AssertionError("受控 group 握手被中断", e);
                            }
                        }
                        return dialer.connect(uri, max, ctx);
                    };
                }
            };
            SdkConfig config = SdkConfig.builder()
                    .appStreamEndpoint(peer.server.url("/").toString())
                    .dataPath(temp.resolve("delayed-group.db"))
                    .build();
            ClientOptions options = ClientOptions.builder().loginToken("secret")
                    .sessionId("s").endUserId("end-user").build();
            try (WuyingClient client = new WuyingClient(options, config, delayed);
                    CallContext ctx = CallContext.defaults()) {
                try {
                    ConversationManager manager = client.buildConversationManager(ctx);
                    CreateRequest request = new CreateRequest();
                    request.runtimeId = "runtime";
                    request.mode = "single";
                    request.agentId = "agent";
                    request.name = "Delayed group";
                    CompletionStage<CreatedConversation> pending = manager.createConversation(request, ctx);
                    assertTrue(peer.createEntered.await(10, TimeUnit.SECONDS),
                            "必须先收到 relay 创建请求，再释放 group 握手");
                    assertEquals(0, peer.groupHellos.get());
                    assertNull(peer.groupSocket);
                    assertFalse(pending.toCompletableFuture().isDone());
                    releaseGroup.countDown();
                    CreatedConversation created = get(pending);
                    get(InternalClientTestFactory.synchronize(manager, created, ctx));
                    assertEquals(1, peer.relayRequests.stream().filter(frame ->
                            text(frame.path("data").path("payload"), "method")
                                    .equals("gateway.newSession")).count());
                    assertNull(peer.failure.get());
                } finally {
                    releaseGroup.countDown();
                }
            }
        }
    }

    @Test
    void missingGroupHandshakeFailsExplicitlyWithinItsDeadline() throws Exception {
        try (Peer peer = new Peer()) {
            AssertionError error = assertThrows(AssertionError.class,
                    () -> peer.awaitGroupReady(1, TimeUnit.MILLISECONDS));
            assertEquals("Fake Peer 的 group 握手未在期限内完成", error.getMessage());
            assertNull(peer.groupSocket);
        }
    }

    static final class Peer implements AutoCloseable {
        final Map<String, java.util.function.Function<JsonNode, JsonNode>> rpcHandlers =
                new ConcurrentHashMap<>();
        final Map<String, java.util.function.BiConsumer<WebSocket, JsonNode>> groupHandlers =
                new ConcurrentHashMap<>();
        final Map<String, JsonNode> rpcResults = new ConcurrentHashMap<>();
        final AtomicInteger rpcCalls = new AtomicInteger();
        volatile String dropMethod = "";
        volatile java.util.function.BiPredicate<WebSocket, JsonNode> controlHandler;
        final AtomicInteger runtimePings = new AtomicInteger();
        volatile boolean relayModes, legacyRelayOnly;
        final List<JsonNode> relayRequests = new CopyOnWriteArrayList<>();
        final MockWebServer server = new MockWebServer();
        final HandshakeCertificates trust;
        final AtomicInteger sends = new AtomicInteger(),
                groupHellos = new AtomicInteger(),
                relayHellos = new AtomicInteger();
        final AtomicReference<Throwable> failure = new AtomicReference<>();
        volatile WebSocket groupSocket, relaySocket;
        final CountDownLatch groupReady = new CountDownLatch(1),
                createEntered = new CountDownLatch(1);
        final AtomicInteger hostResponses = new AtomicInteger(),
                releases = new AtomicInteger(),
                ackDrops = new AtomicInteger(),
                publishes = new AtomicInteger();
        volatile JsonNode stagedAttachment, lastSend;
        volatile byte[] uploadedBytes;
        volatile String welcomeUser = "human", cancelState = "";
        final Map<String, JsonNode> published = new ConcurrentHashMap<>();
        volatile boolean publishUnknown,
                wrongStreamEcho,
                broadcast,
                publishPersisted,
                pushBeforePublishResult;
        final AtomicInteger publishStateReads = new AtomicInteger();
        volatile int historyPageLimit = 500;
        final AtomicInteger historyReads = new AtomicInteger();
        volatile boolean terminal = true;
        volatile CountDownLatch sendEntered, sendRelease;
        volatile String conversation = "";
        final List<JsonNode> records = new CopyOnWriteArrayList<>();

        Peer() throws Exception {
            HeldCertificate cert =
                    new HeldCertificate.Builder().addSubjectAlternativeName("localhost").build();
            trust =
                    new HandshakeCertificates.Builder()
                            .addTrustedCertificate(cert.certificate())
                            .build();
            server.useHttps(
                    new HandshakeCertificates.Builder()
                            .heldCertificate(cert)
                            .build()
                            .sslSocketFactory());
            server.setProtocols(Collections.singletonList(Protocol.HTTP_1_1));
            server.setDispatcher(
                    new mockwebserver3.Dispatcher() {
                        @Override
                        public MockResponse dispatch(RecordedRequest request) {
                            try {
                                String path = request.getUrl().encodedPath();
                                if (path.equals("/agmsg/v1/ws") || path.equals("/relay/v1/ws")) {
                                    return new MockResponse.Builder()
                                            .webSocketUpgrade(
                                                    new WebSocketListener() {
                                                        @Override
                                                        public void onMessage(
                                                                WebSocket socket, String message) {
                                                            try {
                                                                if (path.startsWith("/agmsg")) {
                                                                    group(
                                                                            socket,
                                                                            Json.parse(
                                                                                    message
                                                                                            .getBytes(
                                                                                                    StandardCharsets
                                                                                                            .UTF_8)));
                                                                } else {
                                                                    relay(
                                                                            socket,
                                                                            Json.parse(
                                                                                    message
                                                                                            .getBytes(
                                                                                                    StandardCharsets
                                                                                                            .UTF_8)));
                                                                }
                                                            } catch (Throwable e) {
                                                                failure.compareAndSet(null, e);
                                                                socket.cancel();
                                                            }
                                                        }
                                                    })
                                            .build();
                                }
                                if (path.equals("/upload") && request.getMethod().equals("PUT")) {
                                    uploadedBytes = request.getBody().toByteArray();
                                    return new MockResponse.Builder()
                                            .addHeader("ETag", "uploaded-etag")
                                            .build();
                                }
                                Map<String, String> form = new HashMap<>();
                                for (String field : request.getBody().utf8().split("&")) {
                                    String[] pair = field.split("=", 2);
                                    form.put(
                                            URLDecoder.decode(pair[0], "UTF-8"),
                                            pair.length < 2
                                                    ? ""
                                                    : URLDecoder.decode(pair[1], "UTF-8"));
                                }
                                String action = form.get("Action");
                                JsonNode body;
                                if (path.equals("/upload") && request.getMethod().equals("PUT")) {
                                    return new MockResponse.Builder()
                                            .addHeader("ETag", "uploaded-etag")
                                            .build();
                                }
                                if ("ConsumerUserGetExtToken".equals(action)) {
                                    body =
                                            object(
                                                    "TokenInfo",
                                                    object(
                                                            "Token",
                                                            "im-secret",
                                                            "ImUserId",
                                                            "human",
                                                            "ImApiEndpoint",
                                                            "https://localhost:" + server.getPort(),
                                                            "ImWssEndpoint",
                                                            "wss://localhost:" + server.getPort()));
                                } else if ("ListAgentInstances".equals(action)) {
                                    body =
                                            object(
                                                    "Data",
                                                    Collections.singletonList(
                                                            object(
                                                                    "RuntimeId",
                                                                    "runtime",
                                                                    "AgentImId",
                                                                    "machine",
                                                                    "AliUid",
                                                                    "123",
                                                                    "AgentInstanceName",
                                                                    "Runtime")),
                                                    "TotalCount",
                                                    1);
                                } else if ("RefreshLoginToken".equals(action)) {
                                    body = object("LoginToken", "refreshed");
                                } else {
                                    throw new AssertionError("Unexpected action");
                                }
                                return new MockResponse.Builder()
                                        .body(new String(Json.bytes(body), StandardCharsets.UTF_8))
                                        .build();
                            } catch (Throwable e) {
                                failure.compareAndSet(null, e);
                                return new MockResponse.Builder().code(500).build();
                            }
                        }
                    });
            server.start();
        }

        ClientEnvironment environment() {
            return new ClientEnvironment() {
                @Override
                public HttpRpc http(SdkConfig config, Lifetime life) {
                    return HttpTestFactory.trusted(trust, life);
                }

                @Override
                public FrameLink.Dialer dialer() {
                    return (uri, max, ctx) ->
                            SocketTestFactory.trusted(uri, max, ctx, trust.sslSocketFactory());
                }
            };
        }

        JsonNode metadata() {
            return object(
                    "groupId",
                    "agv_" + conversation,
                    "conversationId",
                    conversation,
                    "conversationIdIm",
                    "agc_" + conversation,
                    "controllerUserId",
                    "machine",
                    "status",
                    "ready",
                    "membershipGeneration",
                    1,
                    "memberRevision",
                    1,
                    "joinedAtMs",
                    1,
                    "joinedAfterSeq",
                    "0",
                    "persistedSeq",
                    String.valueOf(records.size()),
                    "activityAtMs",
                    1);
        }

        void group(WebSocket socket, JsonNode frame) {
            AgMessageCodec.decode(Json.bytes(frame), true);
            String type = text(frame, "t");
            if (type.equals("hello")) {
                groupSocket = socket;
                groupHellos.incrementAndGet();
                ObjectNode welcome =
                        object(
                                "t",
                                "welcome",
                                "v",
                                1,
                                "sessionId",
                                "gs",
                                "userId",
                                welcomeUser,
                                "platformId",
                                1,
                                "serverTimeMs",
                                System.currentTimeMillis(),
                                "capability",
                                "virtual_group_v1",
                                "groupSyncMode",
                                "on_demand",
                                "identityKind",
                                text(frame, "identityKind"),
                                "receiveGroupMessages",
                                frame.path("receiveGroupMessages"));
                if (!frame.has("groupSyncMode")) {
                    welcome.remove("groupSyncMode");
                }
                if (frame.has("durableBatchMode"))
                    welcome.put("durableBatchMode", "ordered_v1")
                            .put("durableBatchOwnerUserId", "owner");
                if (frame.has("streamMode")) {
                    welcome.set("streamMode", frame.get("streamMode"));
                }
                sendGroup(socket, welcome);
                groupReady.countDown();
            } else if (type.equals("call")) {
                String operation = text(frame, "operation");
                JsonNode result;
                if (groupHandlers.containsKey(operation)) {
                    groupHandlers.get(operation).accept(socket, frame);
                    return;
                }
                if (operation.equals("durable_batch_publish_v1")) {
                    publishes.incrementAndGet();
                    JsonNode request = frame.path("request");
                    ObjectNode receipt = (ObjectNode) request.deepCopy();
                    receipt.put("state", "accepted");
                    ArrayNode items = Json.array();
                    for (JsonNode item : request.path("items"))
                        items.add(
                                object(
                                        "clientMessageId",
                                        item.path("clientMessageId"),
                                        "serverMessageId",
                                        "server-" + text(item, "clientMessageId")));
                    receipt.set("items", items);
                    result = receipt;
                } else if (operation.equals("list_virtual_groups_v1")) {
                    result =
                            object(
                                    "groups",
                                    conversation.isEmpty()
                                            ? Collections.emptyList()
                                            : Collections.singletonList(metadata()),
                                    "nextCursor",
                                    "",
                                    "more",
                                    false);
                } else if (operation.equals("get_virtual_groups_v1")) {
                    ArrayNode available = Json.array(), unavailable = Json.array();
                    for (JsonNode id : frame.path("request").path("groupIds")) {
                        if (id.asText().equals("agv_" + conversation) && !conversation.isEmpty())
                            available.add(metadata());
                        else unavailable.add(object("groupId", id, "code", "NOT_FOUND"));
                    }
                    result = object("groups", available, "unavailable", unavailable);
                } else if (operation.equals("list_group_changes_v1")) {
                    assertFalse(frame.path("request").has("start"));
                    result =
                            object(
                                    "changes",
                                    Collections.emptyList(),
                                    "nextCursor",
                                    "change-" + records.size(),
                                    "more",
                                    false,
                                    "resetRequired",
                                    false,
                                    "serverTimeMs",
                                    System.currentTimeMillis());
                } else if (operation.equals("list_recent_virtual_groups")) {
                    result =
                            object(
                                    "groups",
                                    Collections.emptyList(),
                                    "selectionComplete",
                                    true,
                                    "indexSource",
                                    "ots",
                                    "indexGeneration",
                                    "index",
                                    "indexUpdatedAtMs",
                                    1);
                } else if (operation.equals("list_virtual_groups")) {
                    result =
                            object(
                                    "groups",
                                    conversation.isEmpty()
                                            ? Collections.emptyList()
                                            : Collections.singletonList(metadata()),
                                    "nextCursor",
                                    "");
                } else if (operation.equals("get_virtual_group")) {
                    result = metadata();
                } else if (operation.equals("create_virtual_group")) {
                    conversation = text(frame.path("request"), "conversationId");
                    ObjectNode summary = (ObjectNode) metadata();
                    summary.remove("membershipGeneration");
                    result = summary;
                } else if (operation.equals("close")) {
                    ObjectNode summary = (ObjectNode) metadata();
                    summary.remove("membershipGeneration");
                    summary.put("status", "closing");
                    result = summary;
                } else {
                    throw new AssertionError(operation);
                }
                sendGroup(
                        socket,
                        object(
                                "t",
                                "call_result",
                                "frameId",
                                text(frame, "frameId"),
                                "operation",
                                operation,
                                "result",
                                result));
            } else if (type.equals("publish")) {
                publishes.incrementAndGet();
                published.put(text(frame, "clientMessageId"), frame.deepCopy());
                publishResult(socket, frame, frame, publishUnknown ? "unknown" : "accepted");
            } else if (type.equals("publish_state_get")) {
                publishStateReads.incrementAndGet();
                JsonNode original = published.get(text(frame, "clientMessageId"));
                if (original == null) {
                    throw new AssertionError("No frozen packet");
                }
                publishResult(socket, frame, original, "accepted");
            } else if (type.equals("history_get")) {
                List<JsonNode> rows = new ArrayList<>();
                historyReads.incrementAndGet();
                int after = frame.path("afterSeq").asInt(),
                        end =
                                Math.min(
                                        records.size(),
                                        after
                                                + Math.min(
                                                        historyPageLimit,
                                                        frame.path("maxRecords").asInt()));
                for (int i = after; i < end; i++) {
                    rows.add(records.get(i));
                }
                sendGroup(
                        socket,
                        object(
                                "t",
                                "history_page",
                                "frameId",
                                text(frame, "frameId"),
                                "groupId",
                                "agv_" + conversation,
                                "snapshotMaxSeq",
                                String.valueOf(records.size()),
                                "nextAfterSeq",
                                String.valueOf(end),
                                "more",
                                end < records.size(),
                                "records",
                                rows));
            } else if (type.equals("ping")) {
                sendGroup(socket, object("t", "pong", "tsMs", frame.path("tsMs")));
            }
        }

        void relay(WebSocket socket, JsonNode frame) {
            RelayCodec.decode(Json.bytes(frame), true);
            String type = text(frame, "type");
            if (type.equals("hello")) {
                relaySocket = socket;
                relayHellos.incrementAndGet();
                if (legacyRelayOnly && frame.has("deliveryDedupMode")) {
                    sendRelay(
                            socket,
                            object(
                                    "version",
                                    1,
                                    "type",
                                    "error",
                                    "frameId",
                                    text(frame, "frameId"),
                                    "data",
                                    null,
                                    "error",
                                    object(
                                            "code",
                                            "INVALID_ARGUMENT",
                                            "message",
                                            "unknown field: deliveryDedupMode")));
                    return;
                }
                ObjectNode welcome =
                        object(
                                "version",
                                1,
                                "type",
                                "welcome",
                                "frameId",
                                text(frame, "frameId"),
                                "sessionId",
                                "rs" + relayHellos.get(),
                                "userId",
                                welcomeUser,
                                "dedupEpoch",
                                "epoch",
                                "serverTime",
                                System.currentTimeMillis(),
                                "limits",
                                object(
                                        "dataBytes",
                                        10485760,
                                        "frameBytes",
                                        21233664,
                                        "maxSyncTimeoutMs",
                                        120000),
                                "data",
                                null);
                if (relayModes && !legacyRelayOnly)
                    welcome.put("deliveryDedupMode", "server_once_v1")
                            .put("requestFenceMode", "session_seq_v1");
                sendRelay(socket, welcome);
            } else if (type.equals("request")) {
                relayRequests.add(frame.deepCopy());
                sendRelay(
                        socket,
                        object(
                                "version",
                                1,
                                "type",
                                "ack",
                                "requestId",
                                text(frame, "requestId"),
                                "groupId",
                                "relay-group",
                                "status",
                                "accepted",
                                "acceptedAt",
                                System.currentTimeMillis(),
                                "dedupExpiresAt",
                                System.currentTimeMillis() + 60000,
                                "persisted",
                                false,
                                "data",
                                null));
                JsonNode cascade = frame.path("data"), request = cascade.path("payload"), result;
                if (controlHandler != null && controlHandler.test(socket, frame)) return;
                if (broadcast) {
                    for (int n = 0; n < 3; n++) {
                        sendRelay(
                                socket,
                                object(
                                        "version",
                                        1,
                                        "type",
                                        "response",
                                        "requestId",
                                        text(frame, "requestId"),
                                        "deliveryId",
                                        "broadcast-" + n,
                                        "groupId",
                                        "relay-group",
                                        "senderUserId",
                                        "machine",
                                        "status",
                                        "completed",
                                        "persisted",
                                        false,
                                        "data",
                                        object("n", n)));
                    }
                    return;
                }
                if (text(cascade, "op").equals("ping")) {
                    runtimePings.incrementAndGet();
                    result = object("alive", true);
                } else if (text(cascade, "op").equals("open")) {
                    result =
                            object(
                                    "body",
                                    object("gatewayCascade", object("instanceId", "installation")));
                } else {
                    String method = text(request, "method");
                    rpcCalls.incrementAndGet();
                    JsonNode p = request.path("params"), value;
                    if (rpcHandlers.containsKey(method)) value = rpcHandlers.get(method).apply(p);
                    else if (method.equals("gateway.listAgents")) {
                        value =
                                Json.tree(
                                        Collections.singletonList(
                                                object(
                                                        "id",
                                                        "agent",
                                                        "name",
                                                        "Agent",
                                                        "enabled",
                                                        true,
                                                        "available",
                                                        true,
                                                        "routing",
                                                        object("role", "primary"))));
                    } else if (method.equals("gateway.newSession")) {
                        createEntered.countDown();
                        // 两条链路独立握手；夹具必须等 group 就绪后才能推送通知。
                        awaitGroupReady(10, TimeUnit.SECONDS);
                        conversation = text(p, "conversationId");
                        records.clear();
                        row(
                                "conversation",
                                conversation,
                                object(
                                        "op",
                                        "upsert",
                                        "conversation_id",
                                        conversation,
                                        "name",
                                        text(p, "title"),
                                        "conversation_role",
                                        "primary",
                                        "agent_id",
                                        "agent",
                                        "created_at",
                                        1,
                                        "updated_at",
                                        1));
                        value = object("conversation", object("id", conversation));
                        sendGroup(
                                groupSocket,
                                object(
                                        "t",
                                        "group_changed",
                                        "event",
                                        "joined",
                                        "groupId",
                                        "agv_" + conversation,
                                        "membershipGeneration",
                                        1,
                                        "memberRevision",
                                        1,
                                        "joinedAtMs",
                                        1));
                    } else if (method.equals("gateway.stageAttachmentRemote")) {
                        stagedAttachment =
                                object(
                                        "draftId",
                                        text(p, "draftId"),
                                        "status",
                                        "ready",
                                        "expiresAt",
                                        "2000000000000",
                                        "attachment",
                                        object(
                                                "id",
                                                "draft-" + text(p, "draftId"),
                                                "name",
                                                text(p, "fileName"),
                                                "kind",
                                                "text",
                                                "mime",
                                                text(p, "mime"),
                                                "size",
                                                p.path("size")));
                        value =
                                object(
                                        "staged",
                                        stagedAttachment,
                                        "transfer",
                                        object(
                                                "id",
                                                "transfer",
                                                "state",
                                                "uploading",
                                                "parts",
                                                Collections.singletonList(
                                                        object(
                                                                "partNumber",
                                                                1,
                                                                "method",
                                                                "PUT",
                                                                "url",
                                                                server.url("/upload")
                                                                        .toString()))));
                    } else if (method.equals("gateway.completeAttachmentUpload")) {
                        value = stagedAttachment;
                    } else if (method.equals("gateway.commitDraftAttachments")) {
                        ObjectNode attachment =
                                (ObjectNode) stagedAttachment.path("attachment").deepCopy();
                        attachment.put("id", "committed-" + text(attachment, "id"));
                        value = Json.tree(Collections.singletonList(attachment));
                    } else if (method.equals("gateway.prepareAttachmentsForTurn")) {
                        ArrayNode parts = Json.array();
                        for (JsonNode part : p.path("parts")) {
                            if (text(part, "type").equals("text")) {
                                parts.add(part);
                            } else {
                                parts.add(
                                        object(
                                                "type",
                                                "inline_text",
                                                "attachmentId",
                                                text(part, "attachmentId"),
                                                "text",
                                                "file content"));
                            }
                        }
                        value = parts;
                    } else if (method.equals("gateway.discardDraftAttachments")) {
                        value = object("ok", true);
                    } else if (method.equals("gateway.getAttachmentHostPreview")) {
                        value =
                                object(
                                        "attachmentId",
                                        text(p, "attachmentId"),
                                        "previewUrl",
                                        "https://bucket.example/file?Expires=2000000000");
                    } else if (method.equals("gateway.sendMessage")) {
                        lastSend = p.deepCopy();
                        sends.incrementAndGet();
                        if (sendEntered != null) {
                            sendEntered.countDown();
                            try {
                                if (!sendRelease.await(10, TimeUnit.SECONDS)) {
                                    throw new AssertionError("Send timeout");
                                }
                            } catch (InterruptedException e) {
                                throw new AssertionError(e);
                            }
                        }
                        row(
                                "conversation_message",
                                "message",
                                object(
                                        "op",
                                        "upsert",
                                        "conversation_id",
                                        conversation,
                                        "id",
                                        "message",
                                        "member_id",
                                        "__user__",
                                        "turn_id",
                                        "turn",
                                        "status",
                                        "completed",
                                        "message_sequence",
                                        1,
                                        "created_at",
                                        1,
                                        "summary_output_json",
                                        object("text", "hello")));
                        row(
                                "turn",
                                "turn",
                                object(
                                        "op",
                                        "upsert",
                                        "conversation_id",
                                        conversation,
                                        "turn_id",
                                        "turn",
                                        "status",
                                        terminal ? "completed" : "active"));
                        value =
                                object(
                                        "messageId",
                                        "message",
                                        "turnId",
                                        "turn",
                                        "conversationMessage",
                                        object("id", "message"));
                        push();
                    } else {
                        throw new AssertionError(method);
                    }
                    result = object("jsonrpc", "2.0", "id", text(request, "id"), "result", value);
                }
                ObjectNode response =
                        object(
                                "version",
                                1,
                                "type",
                                "response",
                                "requestId",
                                text(frame, "requestId"),
                                "deliveryId",
                                "delivery-" + text(frame, "requestId"),
                                "groupId",
                                "relay-group",
                                "senderUserId",
                                "machine",
                                "status",
                                "completed",
                                "persisted",
                                false,
                                "data",
                                result);
                rpcResults.put(text(frame, "requestId"), response);
                if (!dropMethod.isEmpty() && text(request, "method").equals(dropMethod)) return;
                sendRelay(socket, response);
            } else if (type.equals("request_get")) {
                JsonNode response = rpcResults.get(text(frame, "requestId"));
                ObjectNode stored = response == null ? null : ((ObjectNode) response).deepCopy();
                if (stored != null) stored.remove(Arrays.asList("version", "type"));
                sendRelay(
                        socket,
                        object(
                                "version",
                                1,
                                "type",
                                "request_state",
                                "frameId",
                                text(frame, "frameId"),
                                "requestId",
                                text(frame, "requestId"),
                                "data",
                                object(
                                        "lookup",
                                        stored == null ? "unknown_or_expired" : "found",
                                        "acceptance",
                                        stored == null ? "unknown" : "accepted",
                                        "execution",
                                        stored == null ? "unknown" : "succeeded",
                                        "waiterState",
                                        "completed",
                                        "cancelState",
                                        "none",
                                        "dedupExpiresAt",
                                        null,
                                        "result",
                                        stored)));
            } else if (type.equals("response")) {
                hostResponses.incrementAndGet();
                if (ackDrops.getAndUpdate(n -> Math.max(0, n - 1)) > 0) {
                    return;
                }
                sendRelay(
                        socket,
                        object(
                                "version",
                                1,
                                "type",
                                "response_ack",
                                "deliveryId",
                                text(frame, "deliveryId"),
                                "requestId",
                                text(frame, "requestId"),
                                "status",
                                "recorded",
                                "data",
                                null));
            } else if (type.equals("cancel_result")) {
                cancelState = text(frame, "cancelState");
            } else if (type.equals("presence_get")) {
                sendRelay(
                        socket,
                        object(
                                "version",
                                1,
                                "type",
                                "presence_state",
                                "frameId",
                                text(frame, "frameId"),
                                "data",
                                null,
                                "checkedAtMs",
                                System.currentTimeMillis(),
                                "states",
                                Collections.singletonList(
                                        object(
                                                "userId",
                                                frame.path("targetUserIds").get(0).asText(),
                                                "state",
                                                "online"))));
            } else if (type.equals("delivery_release")) {
                releases.incrementAndGet();
            } else if (type.equals("ping")) {
                sendRelay(
                        socket,
                        object(
                                "version",
                                1,
                                "type",
                                "pong",
                                "frameId",
                                text(frame, "frameId"),
                                "data",
                                null));
            }
        }

        void controlResponse(WebSocket socket, JsonNode request, JsonNode result, String errorCode) {
            ObjectNode frame = object("version",1,"type","response","requestId",text(request,"requestId"),
                    "deliveryId","delivery-"+text(request,"requestId"),"groupId","relay-group","senderUserId","machine",
                    "status",errorCode == null ? "completed" : "failed","persisted",false,"data",result);
            if (errorCode != null) frame.set("error",object("code",errorCode,"message","synthetic-control-error"));
            sendRelay(socket,frame);
        }

        void publishResult(WebSocket socket, JsonNode request, JsonNode original, String state) {
            ObjectNode result =
                    object(
                            "t",
                            "publish_result",
                            "frameId",
                            text(request, "frameId"),
                            "groupId",
                            text(original, "groupId"),
                            "clientMessageId",
                            text(original, "clientMessageId"),
                            "serverMessageId",
                            "server-" + text(original, "clientMessageId"),
                            "deliveryClass",
                            text(original, "deliveryClass"),
                            "state",
                            state,
                            "persisted",
                            false,
                            "seq",
                            null);
            if (publishPersisted && !original.has("stream")) {
                result.put("state", "persisted").put("persisted", true).put("seq", "1");
                if (records.isEmpty()) {
                    records.add(
                            object(
                                    "seq",
                                    "1",
                                    "messageId",
                                    text(result, "serverMessageId"),
                                    "clientMessageId",
                                    text(original, "clientMessageId"),
                                    "senderUserId",
                                    "human",
                                    "data",
                                    original.path("data")));
                    if (pushBeforePublishResult) {
                        push();
                    }
                }
            }
            if (original.has("stream")) {
                ObjectNode stream = (ObjectNode) original.get("stream").deepCopy();
                if (wrongStreamEcho) {
                    stream.put("seq", "2").put("phase", "delta");
                }
                result.set("stream", stream);
            }
            sendGroup(socket, result);
        }

        void row(String type, String key, JsonNode payload) {
            int seq = records.size() + 1;
            JsonNode row =
                    object(
                            "ID",
                            String.valueOf(seq),
                            "Source",
                            "store",
                            "DataType",
                            type,
                            "EntityKey",
                            key,
                            "Payload",
                            new String(Json.bytes(payload), StandardCharsets.UTF_8),
                            "RootConversationID",
                            conversation,
                            "GroupID",
                            "agv_" + conversation);
            records.add(
                    object(
                            "seq",
                            String.valueOf(seq),
                            "messageId",
                            "message-" + seq,
                            "clientMessageId",
                            "client-" + seq,
                            "senderUserId",
                            "machine",
                            "data",
                            object(
                                    "type",
                                    Replica.OUTBOX,
                                    "machineId",
                                    "machine",
                                    "rootConversationId",
                                    conversation,
                                    "row",
                                    row)));
        }

        void push() {
            JsonNode row = records.get(records.size() - 1);
            ObjectNode delivery = ((ObjectNode) row).deepCopy();
            delivery.put("t", "delivery")
                    .put("groupId", "agv_" + conversation)
                    .put("deliveryClass", "durable");
            sendGroup(groupSocket, delivery);
        }

        void awaitGroupReady(long timeout, TimeUnit unit) {
            try {
                if (!groupReady.await(timeout, unit)) {
                    throw new AssertionError("Fake Peer 的 group 握手未在期限内完成");
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new AssertionError("Fake Peer 等待 group 握手时被中断", e);
            }
        }

        void sendGroup(WebSocket socket, JsonNode frame) {
            AgMessageCodec.decode(Json.bytes(frame), false);
            assertTrue(socket.send(new String(Json.bytes(frame), StandardCharsets.UTF_8)));
        }

        void sendRelay(WebSocket socket, JsonNode frame) {
            RelayCodec.decode(Json.bytes(frame), false);
            assertTrue(socket.send(new String(Json.bytes(frame), StandardCharsets.UTF_8)));
        }

        public void close() {
            if (groupSocket != null) {
                groupSocket.close(1000, "done");
            }
            server.close();
        }
    }
}
