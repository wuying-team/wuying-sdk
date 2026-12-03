package com.aliyun.wuying.sdk.internal.transport;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.config.SdkConfig;
import com.aliyun.wuying.sdk.internal.*;
import com.aliyun.wuying.sdk.internal.auth.Authentication;
import com.aliyun.wuying.sdk.internal.protocol.*;
import com.aliyun.wuying.sdk.internal.store.*;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.*;

/** Dual-link orchestration, membership-scoped durable reception and explicit publish retries. */
public final class Messaging implements AutoCloseable {
    public interface Handler {
        void durable(CallContext context, JsonNode group, JsonNode record);

        void transientMessage(CallContext context, JsonNode group, JsonNode record);

        void changed();

        void error(BusinessException error);

        default void relayFrame(CallContext context, JsonNode frame) {}

        default void received(JsonNode group, JsonNode record, long connectionGeneration) {}

        default void coldGroupUpdate(String groupId, BigInteger membership, long connectionGeneration) {}

        default void linkStatus(String link, String state) { changed(); }
    }

    private final SdkConfig config;
    private final HostSettings host;
    private final Function<CallContext, Authentication.Ticket> credentials;
    private final JsonStore database;
    private final Lifetime life;
    private final Handler handler;
    private final FrameLink.Dialer dialer;
    private final ThreadPoolExecutor normal, urgent, directory;
    private final ScheduledExecutorService retry;
    private final Set<String> activeGroups = ConcurrentHashMap.newKeySet();
    private final Set<String> coldUpdates = ConcurrentHashMap.newKeySet();
    private final Set<String> verifiedGroups = ConcurrentHashMap.newKeySet();
    // Ephemeral authentication proof; never persisted or inferred from an old cache.
    private final Map<String, Long> verifiedGroupConnections = new ConcurrentHashMap<>();
    private final Set<String> priorities = ConcurrentHashMap.newKeySet();
    private final Map<String, CompletableFuture<GroupSyncState>> tasks = new ConcurrentHashMap<>();
    private final Map<String, ReentrantLock> gates = new ConcurrentHashMap<>();
    private final ReentrantLock directoryGate = new ReentrantLock();
    private volatile boolean closed, ready, discoveryComplete, everVerified;
    private volatile String userId, relayEpoch, relaySession, groupSession;
    private volatile int relayLimit;
    private volatile long relayGeneration;
    private volatile boolean relayServerOnce;
    private volatile String groupStatus, controlStatus;
    private volatile FrameLink groupLink, relayLink;
    private volatile MessageState state;
    private volatile StreamReceiver streams;
    private volatile GroupDirectory groupDirectory;
    private volatile boolean batchUnsupported;
    private volatile OrderedDurableSender batches;
    private volatile String batchOwner;
    private volatile long batchConnection;
    private final StreamSendLocks streamLocks = new StreamSendLocks();

    public Messaging(
            SdkConfig config,
            Function<CallContext, Authentication.Ticket> credentials,
            JsonStore db,
            Lifetime life,
            Handler handler,
            FrameLink.Dialer dialer) {
        this(config, credentials, db, life, handler, dialer, new HostSettings());
    }

    public Messaging(
            SdkConfig config,
            Function<CallContext, Authentication.Ticket> credentials,
            JsonStore db,
            Lifetime life,
            Handler handler,
            FrameLink.Dialer dialer,
            HostSettings host) {
        this.host = host;
        groupStatus = host.group ? "connecting" : "closed";
        controlStatus = host.relay ? "connecting" : "closed";
        this.config = config;
        this.credentials = credentials;
        database = db;
        this.life = life;
        this.handler = handler;
        this.dialer = dialer;
        normal = pool(2, 4096, "sync");
        urgent = pool(1, 4096, "foreground-sync");
        directory = pool(1, 256, "directory");
        retry = Executors.newSingleThreadScheduledExecutor(r -> thread(r, "apply-retry"));
    }

    private static Thread thread(Runnable r, String name) {
        Thread t = new Thread(r, "wuying-" + name);
        t.setDaemon(true);
        return t;
    }

    private static ThreadPoolExecutor pool(int count, int capacity, String name) {
        return new ThreadPoolExecutor(
                count,
                count,
                0,
                TimeUnit.MILLISECONDS,
                new ArrayBlockingQueue<>(capacity),
                r -> thread(r, name),
                new ThreadPoolExecutor.AbortPolicy());
    }

    public synchronized void start(CallContext ctx) {
        life.check(ctx);
        if (closed) {
            throw error("CLIENT_CLOSED");
        }
        if (groupLink != null) {
            return;
        }
        Authentication.Ticket ticket = credentials.apply(ctx);
        userId = ticket.userId;
        String account =
                "account/"
                        + Json.hash(
                                        (ticket.gateway.toString() + "\0" + userId)
                                                .getBytes(StandardCharsets.UTF_8))
                                .substring(7);
        state = new MessageState(database, account);
        String instance = database.instance(account);
        if (host.group) {
            DirectoryRequests directoryRequests =
                    new DirectoryRequests(
                            life,
                            () ->
                                    groupLink != null && groupLink.connected()
                                            ? groupLink.generation()
                                            : 0,
                            (c, operation, request, generation) -> {
                                ObjectNode frame =
                                        groupLink
                                                .envelope("call")
                                                .put("frameId", UUID.randomUUID().toString())
                                                .put("operation", operation);
                                frame.set("request", request);
                                JsonNode result =
                                        groupLink.requestOnGeneration(
                                                c, frame, generation, "call_result");
                                if (!result.path("operation").asText().equals(operation))
                                    throw error("PROTOCOL_ERROR");
                                return result.path("result");
                            });
            groupDirectory =
                    new GroupDirectory(
                            directoryRequests,
                            database,
                            state,
                            () ->
                                    groupLink != null && groupLink.connected()
                                            ? groupLink.generation()
                                            : 0,
                            life,
                            new GroupDirectory.Listener() {
                                public void cached(CallContext c, JsonNode group, long gen) {
                                    cache(c, group, gen);
                                }

                                public void removed(
                                        CallContext c, String id, BigInteger member, long gen) {
                                    revoke(c, id, member, gen);
                                }

                                public void synchronize(String id, long gen) {
                                    enqueue(id, true, gen);
                                }
                            },
                            config.getDirectoryReconcileInterval().toMillis());
        }
        if (config.isStreamingEnabled() && host.receive) {
            streams =
                    new StreamReceiver(
                            state::group,
                            activeGroups::contains,
                            () ->
                                    groupLink != null && groupLink.connected()
                                            ? groupLink.generation()
                                            : 0,
                            this::streamHistory,
                            (group, record) -> {
                                try (CallContext context = CallContext.defaults()) {
                                    handler.transientMessage(context, group, record);
                                }
                            },
                            handler::error);
        }
        if (host.group) {
            groupLink =
                    new FrameLink(
                            false,
                            credentials,
                            life,
                            t -> {
                                ObjectNode hello =
                                        Json.object()
                                                .put("t", "hello")
                                                .put("v", 1)
                                                .put("clientInstanceId", instance)
                                                .put("capability", "virtual_group_v1")
                                                .put("runForm", host.runForm)
                                                .put("identityKind", host.identity)
                                                .put("receiveGroupMessages", host.receive);
                                if (host.durableBatch) hello.put("durableBatchMode", "ordered_v1");
                                if (host.onDemand(config.isWaitForAllGroups())) {
                                    hello.put("groupSyncMode", "on_demand");
                                }
                                if (config.isStreamingEnabled()) {
                                    hello.put("streamMode", "replay_v1");
                                }
                                hello.set("auth", Json.object().put("token", t.token));
                                hello.set("clientInfo", SdkInfo.client(config.getClientId()));
                                return hello;
                            },
                            new FrameLink.Listener() {
                                public void validateWelcome(JsonNode welcome) {
                                    checkIdentity(welcome);
                                    if (host.durableBatch
                                            && (!welcome.path("identityKind")
                                                            .asText()
                                                            .equals("desktop")
                                                    || !welcome.path("durableBatchMode")
                                                            .asText()
                                                            .equals("ordered_v1")
                                                    || welcome.path("durableBatchOwnerUserId")
                                                            .asText()
                                                            .isEmpty()
                                                    || batchOwner != null
                                                            && !batchOwner.equals(
                                                                    welcome.path(
                                                                                    "durableBatchOwnerUserId")
                                                                            .asText()))) {
                                        batchUnsupported = true;
                                        throw error("UNSUPPORTED_VERSION");
                                    }
                                    if (host.onDemand(config.isWaitForAllGroups())
                                            && !welcome.path("groupSyncMode")
                                                    .asText()
                                                    .equals("on_demand")) {
                                        throw error("UNSUPPORTED_VERSION");
                                    }
                                    if (config.isStreamingEnabled()
                                            && !welcome.path("streamMode")
                                                    .asText()
                                                    .equals("replay_v1")) {
                                        throw error("UNSUPPORTED_VERSION");
                                    }
                                }

                                public void connected(long generation, JsonNode welcome) {
                                    status(false, "authenticated");
                                    groupSession = welcome.path("sessionId").asText();
                                    if (host.durableBatch) {
                                        batchUnsupported = false;
                                        batchOwner =
                                                welcome.path("durableBatchOwnerUserId").asText();
                                        batchConnection = generation;
                                        if (batches == null) {
                                            OrderedDurableSender sender =
                                                    new OrderedDurableSender(
                                                            database,
                                                            account
                                                                    + "/ordered/"
                                                                    + Json.hash(
                                                                            Json.tree(
                                                                                            Arrays
                                                                                                    .asList(
                                                                                                            userId,
                                                                                                            batchOwner))
                                                                                    .toString()
                                                                                    .getBytes(
                                                                                            StandardCharsets
                                                                                                    .UTF_8)),
                                                            life,
                                                            () -> current(batchConnection),
                                                            (c, request) ->
                                                                    management(
                                                                            c,
                                                                            "durable_batch_publish_v1",
                                                                            request),
                                                            handler::error,
                                                            host.durableBatchOptions);
                                            sender.start();
                                            batches = sender;
                                        } else batches.start();
                                    }
                                    if (!host.receive) {
                                        ready = true;
                                        status(false, "ready");
                                        handler.changed();
                                        return;
                                    }
                                    ready = false;
                                    status(false, "syncing");
                                    discoveryComplete = false;
                                    priorities.clear();
                                    for (CompletableFuture<GroupSyncState> task : tasks.values()) {
                                        task.completeExceptionally(error("CANCELLED"));
                                    }
                                    tasks.clear();
                                    submit(
                                            directory,
                                            () -> {
                                                initialize(
                                                        generation,
                                                        welcome.path("serverTimeMs").asLong());
                                                if (streams != null) {
                                                    streams.reconnect();
                                                }
                                            });
                                }

                                public void frame(long generation, JsonNode frame) {
                                    inbound(generation, frame);
                                }

                                public void disconnected(long generation) {
                                    if (groupLink != null && groupLink.generation() != 0
                                            && groupLink.generation() != generation) return;
                                    ready = false;
                                    status(false, "degraded");
                                    if (batches != null) batches.suspend();
                                    handler.changed();
                                }
                            },
                            dialer, config);
        }
        if (host.relay) {
            relayLink =
                    new FrameLink(
                            true,
                            credentials,
                            life,
                            t -> {
                                ObjectNode hello =
                                        Json.object()
                                                .put("version", 1)
                                                .put("type", "hello")
                                                .put("frameId", UUID.randomUUID().toString())
                                                .put("deliveryDedupMode", "server_once_v1")
                                                .put("requestFenceMode", "session_seq_v1")
                                                .put("peerKind", host.identity)
                                                .put("clientInstanceId", instance)
                                                .put("acceptSyncRequests", host.accept)
                                                .put("maxDataBytes", config.getRelayMaxDataBytes())
                                                .putNull("data");
                                hello.set("auth", Json.object().put("token", t.token));
                                hello.set("clientInfo", SdkInfo.client(config.getClientId()));
                                return hello;
                            },
                            new FrameLink.Listener() {
                                public void validateWelcome(JsonNode welcome) {
                                    checkIdentity(welcome);
                                }

                                public void connected(long generation, JsonNode welcome) {
                                    relayGeneration = generation;
                                    status(true, "authenticated");
                                    relayServerOnce =
                                            welcome.path("deliveryDedupMode")
                                                            .asText()
                                                            .equals("server_once_v1")
                                                    && welcome.path("requestFenceMode")
                                                            .asText()
                                                            .equals("session_seq_v1");
                                    relayEpoch = welcome.path("dedupEpoch").asText();
                                    relaySession = welcome.path("sessionId").asText();
                                    relayLimit =
                                            Math.min(
                                                    config.getRelayMaxDataBytes(),
                                                    welcome.path("limits")
                                                            .path("dataBytes")
                                                            .asInt());
                                    status(true, "ready");
                                    handler.changed();
                                }

                                public void frame(long generation, JsonNode frame) {
                                    try (CallContext ctx = CallContext.defaults()) {
                                        if (host.accept) {
                                            handler.relayFrame(ctx, frame.deepCopy());
                                        } else if (frame.path("type").asText().equals("delivery")) {
                                            rejectInboundRelay(frame);
                                        } else {
                                            handler.relayFrame(ctx, frame.deepCopy());
                                        }
                                    }
                                }

                                public void disconnected(long generation) {
                                    if (relayGeneration == generation) {
                                        relayEpoch = null;
                                        status(true, "degraded");
                                        handler.changed();
                                    }
                                }
                            },
                            dialer, config);
        }
        if (groupLink != null) {
            groupLink.start();
        }
        if (relayLink != null) {
            relayLink.start();
        }
        retry.scheduleWithFixedDelay(this::retryApplications, 1, 1, TimeUnit.SECONDS);
        if (host.receive && host.group) {
            retry.scheduleWithFixedDelay(
                    () -> {
                        if (groupLink == null || !groupLink.connected()) return;
                        submit(
                                directory,
                                () -> {
                                    try (CallContext c =
                                            CallContext.withTimeout(Duration.ofSeconds(25))) {
                                        groupDirectory.poll(c);
                                    } catch (BusinessException e) {
                                        handler.error(e);
                                    }
                                });
                    },
                    5,
                    5,
                    TimeUnit.SECONDS);
        }
    }

    private void checkIdentity(JsonNode welcome) {
        if (!welcome.path("userId").asText().equals(userId)) {
            throw error("UNAUTHENTICATED");
        }
    }

    private void status(boolean relay, String value) {
        if (closed || life.isClosed()) value = "closed";
        if (relay) {
            if (value.equals(controlStatus)) return;
            controlStatus = value;
        } else {
            if (value.equals(groupStatus)) return;
            groupStatus = value;
        }
        handler.linkStatus(relay ? "control_relay" : "group_message", value);
    }

    public String linkState(boolean relay) {
        return closed || life.isClosed() ? "closed" : relay ? controlStatus : groupStatus;
    }

    public long groupConnectionGeneration() { return groupLink == null ? 0 : groupLink.generation(); }

    public boolean groupConnected() { return groupLink != null && groupLink.connected(); }

    public boolean currentMembership(String id, BigInteger member, long connection) {
        if (state == null || member == null || member.signum() <= 0
                || member.compareTo(Json.SAFE_INTEGER) > 0 || !current(connection)) return false;
        JsonNode group = state.group(id);
        return group != null && group.path("visible").asBoolean()
                && group.path("status").asText().equals("ready")
                && MessageState.seq(group.get("membershipGeneration")).equals(member);
    }

    public MessageState state() {
        if (state == null) {
            throw error("SYNC_NOT_READY");
        }
        return state;
    }

    public boolean ready() {
        return host.group ? ready && groupLink != null && groupLink.connected() : relayConnected();
    }

    public boolean verified() {
        return everVerified;
    }

    public boolean discoveryComplete() {
        return discoveryComplete;
    }

    public boolean relayConnected() {
        return relayEpoch != null && relayLink != null && relayLink.current(relayGeneration);
    }

    public long controlGeneration() {
        return relayConnected() ? relayGeneration : 0;
    }

    private boolean current(long gen) {
        return !closed && !life.isClosed() && groupLink != null && groupLink.current(gen);
    }

    private void check(long gen) {
        life.check();
        if (!current(gen)) {
            throw error("CANCELLED");
        }
    }

    private void submit(Executor executor, Runnable task) {
        try {
            executor.execute(task);
        } catch (RejectedExecutionException e) {
            handler.error(error("OVERLOADED"));
        }
    }

    private void initialize(long generation, long serverTime) {
        try (CallContext ctx = CallContext.withTimeout(Duration.ofMinutes(2))) {
            check(generation);
            for (JsonNode group : state.groups().values()) {
                if (group.path("visible").asBoolean()) {
                    state.status(
                            group.path("groupId").asText(),
                            MessageState.seq(group.get("membershipGeneration")),
                            () -> current(generation),
                            "deferred",
                            BigInteger.ZERO,
                            "");
                }
            }
            if (host.onDemand(config.isWaitForAllGroups())) {
                JsonNode selection =
                        management(
                                ctx,
                                "list_recent_virtual_groups",
                                Json.object().put("limit", config.getReadyGroupLimit()));
                for (JsonNode group :
                        RecentGroups.validate(selection, config.getReadyGroupLimit())) {
                    cache(ctx, group, generation);
                    priorities.add(group.path("groupId").asText());
                    enqueue(group.path("groupId").asText(), false, generation);
                }
            }
            if (host.onDemand(config.isWaitForAllGroups())) {
                groupDirectory.poll(ctx);
                discoveryComplete = true;
            } else {
                refreshDirectory(ctx, generation, serverTime);
            }
            for (String id : new ArrayList<>(activeGroups)) {
                enqueue(id, false, generation);
            }
            markReady(generation);
        } catch (BusinessException e) {
            if (current(generation)) {
                status(false, "degraded");
                handler.error(e);
                handler.changed();
            }
        }
    }

    public JsonNode management(CallContext ctx, String operation, JsonNode request) {
        life.check(ctx);
        if (groupLink == null) {
            throw error("SYNC_NOT_READY");
        }
        ObjectNode frame =
                groupLink
                        .envelope("call")
                        .put("frameId", UUID.randomUUID().toString())
                        .put("operation", operation);
        frame.set("request", request);
        JsonNode result = groupLink.request(ctx, frame, "call_result");
        if (!result.path("operation").asText().equals(operation)) {
            throw error("CONFLICT");
        }
        return result.get("result").deepCopy();
    }

    public void refreshDirectory(CallContext ctx) {
        if (groupLink == null) {
            throw error("SYNC_NOT_READY");
        }
        refreshDirectory(ctx, groupLink.generation(), Long.MAX_VALUE);
    }

    private void refreshDirectory(CallContext ctx, long generation, long serverTime) {
        Await.lock(ctx, directoryGate, life);
        try {
            check(generation);
            Map<String, JsonNode> visible = new LinkedHashMap<>();
            Set<String> cursors = new HashSet<>();
            String cursor = "";
            for (int page = 0; page < 10000; page++) {
                ObjectNode request = Json.object().put("limit", 100);
                if (!cursor.isEmpty()) {
                    request.put("cursor", cursor);
                }
                JsonNode result = groupDirectory.page(ctx, request, true);
                check(generation);
                if (!result.path("groups").isArray() || result.path("groups").size() > 100) {
                    throw error("PROTOCOL_ERROR");
                }
                for (JsonNode group : result.path("groups")) {
                    String id = group.path("groupId").asText();
                    if (visible.put(id, group) != null) {
                        throw error("CONFLICT");
                    }
                    if (visible.size() > 10000) {
                        throw error("OVERLOADED");
                    }
                }
                if (!result.path("hasMore").asBoolean()) break;
                cursor = result.path("nextCursor").asText();
                if (cursor.isEmpty()) {
                    throw error("PROTOCOL_ERROR");
                }
                if (!cursors.add(cursor) || page == 9999) {
                    throw error("PROTOCOL_ERROR");
                }
            }
            JsonNode previous = database.get(state.scope, "directoryBaseline");
            for (JsonNode group : visible.values()) {
                String id = group.path("groupId").asText();
                cache(ctx, group, generation);
                JsonNode old = previous == null ? null : previous.get(id);
                boolean fresh =
                        previous != null
                                        && (old == null
                                                || MessageState.seq(
                                                                        group.get(
                                                                                "membershipGeneration"))
                                                                .compareTo(
                                                                        MessageState.seq(
                                                                                old.get(
                                                                                        "membershipGeneration")))
                                                        > 0)
                                || previous == null
                                        && group.path("joinedAtMs").asLong() >= serverTime;
                if (fresh || !host.onDemand(config.isWaitForAllGroups())) {
                    enqueue(id, fresh, generation);
                }
            }
            for (JsonNode old : state.groups().values()) {
                String id = old.path("groupId").asText();
                if (!visible.containsKey(id)) {
                    revoke(ctx, id, MessageState.seq(old.get("membershipGeneration")), generation);
                }
            }
            ObjectNode baseline = Json.object();
            visible.forEach(baseline::set);
            database.transaction(
                    ctx,
                    tx -> {
                        check(generation);
                        tx.put(state.scope, "directoryBaseline", baseline);
                        return null;
                    });
            discoveryComplete = true;
            handler.changed();
        } finally {
            directoryGate.unlock();
        }
    }

    private synchronized void cache(CallContext ctx, JsonNode group, long generation) {
        check(generation);
        state.cache(ctx, group, () -> current(generation));
        verifiedGroups.add(group.path("groupId").asText());
        verifiedGroupConnections.put(group.path("groupId").asText(), generation);
    }

    private synchronized void revoke(CallContext ctx, String id, BigInteger memberGeneration, long generation) {
        state.revoke(ctx, id, memberGeneration, () -> current(generation));
        JsonNode actual = state.group(id);
        if (actual != null && actual.path("visible").asBoolean()
                && MessageState.seq(actual.get("membershipGeneration")).compareTo(memberGeneration) > 0) return;
        verifiedGroupConnections.remove(id);
        activeGroups.remove(id);
        coldUpdates.remove(id);
        handler.changed();
    }

    /** Readiness of one verified membership on this exact live group connection. */
    public synchronized boolean conversationReady(String controller, String conversation, long connection) {
        if (state == null || controller == null || controller.isEmpty()
                || conversation == null || conversation.isEmpty() || !current(connection)) return false;
        int matches = 0;
        boolean ready = false;
        for (JsonNode group : state.groups().values()) {
            if (!group.path("visible").asBoolean()
                    || !group.path("controllerUserId").asText().equals(controller)
                    || !group.path("conversationId").asText().equals(conversation)) continue;
            matches++;
            String id = group.path("groupId").asText();
            Long verified = verifiedGroupConnections.get(id);
            BigInteger member = MessageState.seq(group.get("membershipGeneration"));
            BigInteger received = MessageState.seq(group.get("receivedSeq"));
            ready = verified != null && verified.longValue() == connection
                    && verifiedGroups.contains(id) && currentMembership(id, member, connection)
                    && group.path("visible").asBoolean()
                    && group.path("status").asText().equals("ready")
                    && group.path("state").asText().equals("ready")
                    && !coldUpdates.contains(id)
                    && received.compareTo(MessageState.seq(group.get("persistedSeq"))) >= 0
                    && received.compareTo(MessageState.seq(group.get("targetSeq"))) >= 0
                    && MessageState.seq(group.get("appliedSeq")).equals(received);
        }
        return matches == 1 && ready && current(connection);
    }

    public List<GroupSyncState> groupStates() {
        List<GroupSyncState> states = new ArrayList<>();
        if (state == null) {
            return states;
        }
        for (JsonNode group : state.groups().values()) {
            if (verifiedGroups.contains(group.path("groupId").asText())) {
                states.add(groupState(group));
            }
        }
        states.sort(Comparator.comparing(g -> g.groupId));
        return states;
    }

    public boolean visible(String id, String root) {
        if (!verifiedGroups.contains(id)) {
            return false;
        }
        ObjectNode group = state.group(id);
        return group != null
                && group.path("visible").asBoolean()
                && group.path("status").asText().equals("ready")
                && group.path("conversationId").asText().equals(root);
    }

    private GroupSyncState groupState(JsonNode g) {
        GroupSyncState result = Json.convert(g, GroupSyncState.class);
        result.hasUpdates = coldUpdates.contains(g.path("groupId").asText()) ||
                MessageState.seq(g.get("persistedSeq"))
                                .compareTo(MessageState.seq(g.get("receivedSeq")))
                        > 0;
        return result;
    }

    public GroupSyncState sync(CallContext ctx, String groupId) {
        life.check(ctx);
        if (!host.receive) {
            throw error("UNSUPPORTED");
        }
        if (!AgMessageCodec.group(groupId) || groupLink == null) {
            throw error("INVALID_ARGUMENT");
        }
        return Await.get(ctx, enqueue(groupId, true, groupLink.generation()), false);
    }

    private CompletableFuture<GroupSyncState> enqueue(
            String id, boolean foreground, long generation) {
        check(generation);
        CompletableFuture<GroupSyncState> existing = tasks.get(id);
        if (existing != null) {
            return existing;
        }
        if (tasks.size() >= 4096) {
            throw error("OVERLOADED");
        }
        activeGroups.add(id);
        CompletableFuture<GroupSyncState> result = new CompletableFuture<>();
        existing = tasks.putIfAbsent(id, result);
        if (existing != null) {
            return existing;
        }
        try {
            (foreground ? urgent : normal)
                    .execute(
                            () -> {
                                try (CallContext ctx =
                                        CallContext.withTimeout(Duration.ofMinutes(2))) {
                                    result.complete(download(ctx, id, generation));
                                } catch (BusinessException e) {
                                    result.completeExceptionally(e);
                                    if (current(generation)) {
                                        try {
                                            ObjectNode group = state.group(id);
                                            if (group == null || !group.path("visible").asBoolean()) return;
                                            state.status(
                                                    id,
                                                    MessageState.seq(
                                                            group.get("membershipGeneration")),
                                                    () -> current(generation),
                                                    "failed",
                                                    MessageState.seq(group.get("targetSeq")),
                                                    e.getCode());
                                            handler.error(e);
                                            handler.changed();
                                        } catch (BusinessException ignored) {
                                            // A host may close its Store as this task is fenced out.
                                        }
                                    }
                                } finally {
                                    tasks.remove(id, result);
                                    markReady(generation);
                                }
                            });
        } catch (RejectedExecutionException e) {
            tasks.remove(id, result);
            result.completeExceptionally(error("OVERLOADED"));
        }
        return result;
    }

    private GroupSyncState download(CallContext ctx, String id, long generation) {
        ReentrantLock gate = gates.computeIfAbsent(id, key -> new ReentrantLock());
        Await.lock(ctx, gate, life);
        try {
            check(generation);
            JsonNode metadata = getDirectoryGroup(ctx, id);
            if (!metadata.path("groupId").asText().equals(id)
                    || !metadata.path("status").asText().equals("ready")) {
                throw error("NOT_VIRTUAL_GROUP_MEMBER");
            }
            cache(ctx, metadata, generation);
            BigInteger member = MessageState.seq(metadata.get("membershipGeneration"));
            BigInteger cursor = MessageState.seq(state.group(id).get("receivedSeq")), target = null;
            state.status(id, member, () -> current(generation), "syncing", cursor, "");
            int limit = 100;
            for (int page = 0; page < 10000; page++) {
                ObjectNode request =
                        groupLink
                                .envelope("history_get")
                                .put("frameId", UUID.randomUUID().toString())
                                .put("groupId", id)
                                .put("afterSeq", cursor.toString())
                                .put("maxRecords", limit);
                JsonNode reply = groupLink.request(ctx, request, "history_page");
                check(generation);
                if (!reply.path("groupId").asText().equals(id)) {
                    throw error("CONFLICT");
                }
                if (target == null) {
                    target = MessageState.seq(reply.get("snapshotMaxSeq"));
                }
                BigInteger previous = cursor;
                int bytes = 0;
                for (JsonNode record : reply.path("records")) {
                    BigInteger next = MessageState.seq(record.get("seq"));
                    if (!next.equals(cursor.add(BigInteger.ONE))) {
                        throw error("CONFLICT");
                    }
                    ObjectNode normalized = normalize(record, id);
                    state.acceptNew(ctx, id, member, normalized, () -> current(generation), userId,
                            batchOrigin(id, normalized));
                    cursor = next;
                    bytes += Json.bytes(normalized).length;
                }
                drain(ctx, id, member, generation);
                if (reply.path("records").size() > 0
                        && !MessageState.seq(reply.get("nextAfterSeq")).equals(cursor)) {
                    throw error("CONFLICT");
                }
                if (cursor.compareTo(target) >= 0) {
                    break;
                }
                if (!reply.path("more").asBoolean()
                        || cursor.equals(previous)
                        || !MessageState.seq(reply.get("nextAfterSeq")).equals(cursor)
                        || page == 9999) {
                    throw error("SYNC_NOT_READY");
                }
                if (bytes > 0) {
                    limit =
                            Math.max(
                                    1,
                                    Math.min(
                                            500,
                                            (AgMessageCodec.MAX_FRAME_BYTES - 1024)
                                                    / Math.max(
                                                            1,
                                                            bytes / reply.path("records").size())));
                }
            }
            ObjectNode group = state.group(id);
            if (target == null
                    || MessageState.seq(group.get("receivedSeq")).compareTo(target) < 0
                    || host.onDemand(config.isWaitForAllGroups())
                            && MessageState.seq(group.get("appliedSeq")).compareTo(target) < 0) {
                throw error("SYNC_NOT_READY");
            }
            ObjectNode done =
                    state.status(id, member, () -> current(generation), "ready", target, "");
            database.transaction(
                    ctx,
                    tx -> {
                        JsonNode expected = tx.get(state.scope, "directory/v1/needsync/" + id);
                        if (expected != null && MessageState.seq(expected).equals(member))
                            tx.remove(state.scope, "directory/v1/needsync/" + id);
                        return null;
                    });
            everVerified = true;
            coldUpdates.remove(id);
            handler.changed();
            return groupState(done);
        } finally {
            gate.unlock();
        }
    }

    private static ObjectNode normalize(JsonNode record, String group) {
        ObjectNode result =
                Json.object()
                        .put("groupId", group)
                        .put("seq", record.path("seq").asText())
                        .put("messageId", record.path("messageId").asText())
                        .put("senderUserId", record.path("senderUserId").asText())
                        .put("clientMessageId", record.path("clientMessageId").asText());
        result.set("data", Json.parse(Json.canonical(record.get("data"))));
        return result;
    }

    private Predicate<JsonStore.Tx> batchOrigin(String group, JsonNode delivery) {
        OrderedDurableSender sender = batches;
        return tx -> host.durableBatch && sender != null && sender.matchesLocalEnvelope(tx, group,
                delivery.path("clientMessageId").asText(), delivery.get("data"));
    }

    private void drain(CallContext ctx, String id, BigInteger member, long generation) {
        for (int count = 0; count < 100000; count++) {
            check(generation);
            MessageState.PendingMessage pending = state.nextForApply(id, member);
            if (pending == null) {
                return;
            }
            JsonNode record = pending.record;
            state.checkMembership(ctx, id, member, () -> current(generation));
            if (!pending.localOrigin) {
                handler.durable(ctx, state.group(id), record.deepCopy());
            }
            state.applied(
                    ctx,
                    id,
                    member,
                    MessageState.seq(record.get("seq")),
                    () -> current(generation));
        }
        throw error("OVERLOADED");
    }

    private void inbound(long generation, JsonNode frame) {
        String type = frame.path("t").asText(), id = frame.path("groupId").asText();
        if (type.equals("group_changed")) {
            if (!frame.path("event").asText().equals("joined")) {
                revoke(null, id, MessageState.seq(frame.get("membershipGeneration")), generation);
            } else {
                submit(
                        directory,
                        () -> {
                            try {
                                enqueue(id, true, generation);
                            } catch (BusinessException e) {
                                handler.error(e);
                            }
                        });
            }
        } else if (type.equals("delivery")) {
            ObjectNode group = state.group(id);
            if (group == null
                    || !verifiedGroups.contains(id)
                    || !group.path("visible").asBoolean()) {
                return;
            }
            if (!host.receive) { handler.error(error("INVALID_ARGUMENT")); return; }
            if (host.onDemand(config.isWaitForAllGroups()) && !activeGroups.contains(id)) {
                coldUpdates.add(id);
                handler.coldGroupUpdate(id, MessageState.seq(group.get("membershipGeneration")), generation);
                handler.changed();
                return;
            }
            try (CallContext ctx = CallContext.defaults()) {
                if (frame.path("deliveryClass").asText().equals("transient")) {
                    if (frame.has("stream")) {
                        if (streams != null) {
                            streams.receive(group, frame.deepCopy());
                        }
                    } else {
                        handler.transientMessage(ctx, group, frame.deepCopy());
                    }
                    return;
                }
                BigInteger member = MessageState.seq(group.get("membershipGeneration"));
                JsonNode normalized = normalize(frame, id);
                boolean fresh = state.acceptNew(ctx, id, member, normalized,
                        () -> current(generation), userId, batchOrigin(id, normalized));
                if (fresh && currentMembership(id, member, generation)
                        && !state.localOrigin(id, MessageState.seq(frame.get("seq")))) {
                    handler.received(state.group(id), normalized.deepCopy(), generation);
                }
                if (activeGroups.contains(id)) {
                    enqueue(id, true, generation);
                }
                handler.changed();
            }
        }
    }

    private void markReady(long generation) {
        if (!current(generation)) {
            return;
        }
        boolean any = false, all = discoveryComplete;
        for (JsonNode g : state.groups().values()) {
            if (!g.path("visible").asBoolean()) {
                continue;
            }
            boolean done = g.path("state").asText().equals("ready");
            any |= priorities.contains(g.path("groupId").asText()) && done;
            all &= done;
        }
        boolean priorityReady = true;
        for (String id : priorities) {
            JsonNode g = state.group(id);
            priorityReady &=
                    g != null
                            && g.path("visible").asBoolean()
                            && g.path("state").asText().equals("ready");
        }
        ready =
                !host.onDemand(config.isWaitForAllGroups())
                        ? all
                        : priorityReady && discoveryComplete;
        if (ready) {
            everVerified = true;
            status(false, "ready");
        } else {
            boolean failed = false;
            for (JsonNode g : state.groups().values()) {
                if ((!host.onDemand(config.isWaitForAllGroups()) || priorities.contains(g.path("groupId").asText()))
                        && g.path("visible").asBoolean() && g.path("state").asText().equals("failed")) failed = true;
            }
            status(false, failed ? "degraded" : "syncing");
        }
        handler.changed();
    }

    public void retryApplications() {
        if (!host.receive
                || closed
                || life.isClosed()
                || groupLink == null
                || !groupLink.connected()
                || state == null) {
            return;
        }
        long gen = groupLink.generation();
        for (String id : new ArrayList<>(activeGroups)) {
            ObjectNode g = state.group(id);
            if (g == null || !g.path("visible").asBoolean()) {
                continue;
            }
            if (g.path("state").asText().equals("failed")
                    || MessageState.seq(g.get("appliedSeq"))
                                    .compareTo(MessageState.seq(g.get("receivedSeq")))
                            < 0) {
                try {
                    enqueue(id, false, gen);
                } catch (BusinessException e) {
                    handler.error(e);
                }
            }
        }
    }

    public String groupSession() {
        return groupSession;
    }

    public JsonNode progress() {
        int discovered = 0, synced = 0, priorityDone = 0;
        List<String> failed = new ArrayList<>();
        for (GroupSyncState state : groupStates()) {
            if (state.state.equals("revoked")) {
                continue;
            }
            discovered++;
            if (state.state.equals("ready")) {
                synced++;
                if (priorities.contains(state.groupId)) {
                    priorityDone++;
                }
            }
            if (state.state.equals("failed")) {
                failed.add(state.groupId);
            }
        }
        String phase =
                priorityDone == priorities.size() && discoveryComplete ? "complete" : "priority";
        return JsonValues.object(
                "phase",
                phase,
                "priorityTotal",
                priorities.size(),
                "priorityCompleted",
                priorityDone,
                "discoveredGroups",
                discovered,
                "syncedGroups",
                synced,
                "discoveryComplete",
                discoveryComplete,
                "failedGroups",
                failed,
                "generation",
                groupLink == null ? 0 : groupLink.generation());
    }

    /** One read-only page. Neither Inbox nor application cursors are changed. */
    public JsonNode readHistoryPage(CallContext ctx, String id, String after, int limit) {
        if (!AgMessageCodec.group(id) || after == null || !after.matches("[0-9]{1,20}")
                || new BigInteger(after).bitLength() > 64 || limit < 1 || limit > 500)
            throw error("INVALID_ARGUMENT");
        awaitDirectory(ctx);
        long generation = groupLink.generation();
        ObjectNode request = groupLink.envelope("history_get")
                .put("frameId", UUID.randomUUID().toString()).put("groupId", id)
                .put("afterSeq", after).put("maxRecords", limit);
        JsonNode response = groupLink.requestOnGeneration(ctx, request, generation, "history_page");
        check(generation);
        if (!response.path("groupId").asText().equals(id) || response.path("records").size() > limit)
            throw error("CONFLICT");
        ObjectNode result = Json.object().put("groupId", id);
        ArrayNode records = Json.array();
        for (JsonNode record : response.path("records")) {
            ObjectNode row = normalize(record, id);
            row.remove("groupId");
            records.add(row);
        }
        result.set("records", records);
        result.set("snapshotMaxSeq", response.get("snapshotMaxSeq"));
        result.set("nextAfterSeq", response.get("nextAfterSeq"));
        result.set("more", response.get("more"));
        return result;
    }

    private JsonNode visibleGroup(JsonNode group) {
        if (group == null || !group.path("visible").asBoolean()
                || !group.path("status").asText().equals("ready")) return null;
        ObjectNode result = Json.object();
        for (String key : new String[] {"groupId", "conversationId", "conversationIdIm", "status",
                "memberRevision", "membershipGeneration", "joinedAfterSeq", "persistedSeq",
                "groupName", "faceURL", "createdAtMs", "lastMessageAtMs", "activityAtMs", "controllerUserId"})
            if (group.has(key)) result.set(key, group.get(key).deepCopy());
        result.put("localState", "ok");
        return result;
    }

    /** Refresh errors are advisory; only this explicitly cached-list operation falls back locally. */
    public List<JsonNode> listGroups(CallContext ctx, boolean refresh) {
        if (refresh && groupConnected()) {
            try { refreshDirectory(ctx); }
            catch (BusinessException failure) { life.check(ctx); handler.error(failure); }
        }
        List<JsonNode> result = new ArrayList<>();
        for (JsonNode group : state().groups().values()) {
            JsonNode row = visibleGroup(group);
            if (row != null) result.add(row);
        }
        return result;
    }

    public JsonNode getGroup(CallContext ctx, String id, String conversation) {
        if (id == null) id = "";
        if (conversation == null) conversation = "";
        if (id.isEmpty() && conversation.isEmpty() || !id.isEmpty() && !AgMessageCodec.group(id)
                || conversation.length() > 512) throw error("INVALID_ARGUMENT");
        if (groupConnected()) {
            long generation = groupLink.generation();
            ObjectNode query = Json.object();
            if (!id.isEmpty()) query.put("groupId", id);
            if (!conversation.isEmpty()) query.put("conversationId", conversation);
            ObjectNode frame = groupLink.envelope("call").put("frameId", UUID.randomUUID().toString())
                    .put("operation", "get_virtual_group");
            frame.set("request", query);
            try {
                JsonNode response = groupLink.requestOnGeneration(ctx, frame, generation, "call_result");
                check(generation);
                if (!response.path("operation").asText().equals("get_virtual_group")) throw error("CONFLICT");
                JsonNode row = response.path("result");
                if (!row.isObject() || !AgMessageCodec.group(row.path("groupId").asText())
                        || !id.isEmpty() && !row.path("groupId").asText().equals(id)
                        || !conversation.isEmpty() && !row.path("conversationId").asText().equals(conversation))
                    throw error("CONFLICT");
                BigInteger member = MessageState.seq(row.get("membershipGeneration"));
                if (member.signum() <= 0 || member.compareTo(Json.SAFE_INTEGER) > 0
                        || !Arrays.asList("ready", "closing", "closed").contains(row.path("status").asText()))
                    throw error("PROTOCOL_ERROR");
                if (!row.path("status").asText().equals("ready")) {
                    revoke(ctx, row.path("groupId").asText(), member, generation);
                    return null;
                }
                cache(ctx, row, generation);
                return visibleGroup(state.group(row.path("groupId").asText()));
            } catch (BusinessException failure) {
                life.check(ctx);
                if (groupConnected() || !Arrays.asList("LOCAL_OFFLINE", "CONNECTION_LOST", "CANCELLED", "OUTCOME_UNKNOWN").contains(failure.getCode()))
                    throw failure;
                handler.error(failure);
            }
        }
        JsonNode found = null;
        for (JsonNode group : state().groups().values()) {
            JsonNode row = visibleGroup(group);
            if (row == null || !(id.isEmpty() ? row.path("conversationId").asText().equals(conversation)
                    : row.path("groupId").asText().equals(id))) continue;
            if (found != null) throw error("CONFLICT");
            found = row;
        }
        return found;
    }

    public JsonNode resolveConversationGroup(CallContext ctx, String conversation, String controller) {
        awaitDirectory(ctx);
        JsonNode row = groupDirectory.resolve(ctx, conversation, controller);
        return visibleGroup(state.group(row.path("groupId").asText()));
    }

    public JsonNode history(CallContext ctx, String id, String after, int limit) {
        if (groupLink == null || !AgMessageCodec.group(id)) {
            throw error("INVALID_ARGUMENT");
        }
        BigInteger cursor = MessageState.seq(Json.tree(after));
        int wanted = limit <= 0 ? 20 : Math.min(500, limit);
        com.fasterxml.jackson.databind.node.ArrayNode records = Json.array();
        ObjectNode combined = null;
        for (int pageNumber = 0; pageNumber < 10000; pageNumber++) {
            life.check(ctx);
            ObjectNode frame =
                    groupLink
                            .envelope("history_get")
                            .put("frameId", UUID.randomUUID().toString())
                            .put("groupId", id)
                            .put("afterSeq", cursor.toString())
                            .put("maxRecords", wanted - records.size());
            JsonNode page = groupLink.request(ctx, frame, "history_page");
            if (!page.path("groupId").asText().equals(id)
                    || page.path("records").size() > wanted - records.size()) {
                throw error("CONFLICT");
            }
            BigInteger before = cursor;
            for (JsonNode record : page.path("records")) {
                BigInteger next = MessageState.seq(record.get("seq"));
                if (!next.equals(cursor.add(BigInteger.ONE))) {
                    throw error("CONFLICT");
                }
                records.add(normalize(record, id));
                cursor = next;
            }
            if (!MessageState.seq(page.get("nextAfterSeq")).equals(cursor)) {
                throw error("CONFLICT");
            }
            combined = (ObjectNode) page.deepCopy();
            combined.set("records", records);
            if (!page.path("more").asBoolean() || records.size() >= wanted) {
                return combined;
            }
            if (cursor.equals(before)) {
                throw error("CONFLICT");
            }
        }
        throw error("OVERLOADED");
    }

    public void awaitDirectory(CallContext c) {
        if (groupDirectory == null) throw error("UNSUPPORTED");
        while (groupLink == null || !groupLink.connected()) {
            life.check(c);
            java.util.concurrent.locks.LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(5));
        }
    }

    public JsonNode listDirectoryPage(CallContext c, ObjectNode query) {
        awaitDirectory(c);
        return groupDirectory.page(c, query, false);
    }

    public JsonNode getDirectoryGroups(CallContext c, List<String> ids) {
        awaitDirectory(c);
        return groupDirectory.batch(c, ids, false);
    }

    public JsonNode listGroupChanges(CallContext c, ObjectNode query) {
        awaitDirectory(c);
        return groupDirectory.changes(c, query, false);
    }

    public JsonNode getDirectoryGroup(CallContext c, String id) {
        JsonNode batch = getDirectoryGroups(c, Collections.singletonList(id));
        if (batch.path("groups").size() != 1) throw error("FORBIDDEN");
        return batch.path("groups").get(0).deepCopy();
    }

    public JsonNode resolveConversation(CallContext c, String conversation, String controller) {
        Set<String> cursors = new HashSet<>();
        String cursor = null;
        JsonNode found = null;
        for (int page = 0; page < 10000; page++) {
            ObjectNode query = JsonValues.object("limit", 100);
            if (cursor != null) query.put("cursor", cursor);
            if (controller != null && !controller.isEmpty())
                query.put("controllerUserId", controller).put("conversationId", conversation);
            JsonNode response = listDirectoryPage(c, query);
            for (JsonNode group : response.path("groups")) {
                if (!group.path("conversationId").asText().equals(conversation)) continue;
                if (found != null
                        && !found.path("groupId").asText().equals(group.path("groupId").asText()))
                    throw error("CONFLICT");
                found = group;
            }
            if (!response.path("hasMore").asBoolean()) break;
            cursor = response.path("nextCursor").asText();
            if (!cursors.add(cursor) || page == 9999) throw error("PROTOCOL_ERROR");
        }
        if (found == null) throw error("NOT_FOUND");
        JsonNode checked = getDirectoryGroup(c, found.path("groupId").asText());
        if (!checked.path("conversationId").asText().equals(conversation)
                || controller != null
                        && !controller.isEmpty()
                        && !checked.path("controllerUserId").asText().equals(controller))
            throw error("FORBIDDEN");
        return checked;
    }

    public JsonNode loadDurable(CallContext ctx, String id, String sequence) {
        BigInteger seq = MessageState.seq(Json.tree(sequence));
        if (seq.signum() == 0) {
            return null;
        }
        return database.transaction(
                ctx,
                tx -> {
                    JsonNode group = tx.get(state.scope, "group/" + id);
                    if (!verifiedGroups.contains(id)
                            || group == null
                            || !group.path("visible").asBoolean()) {
                        throw error("NOT_VIRTUAL_GROUP_MEMBER");
                    }
                    return tx.get(state.scope, "inbox/" + id + "/" + MessageState.padded(seq));
                });
    }

    private JsonNode streamQuery(CallContext ctx, String operation, ObjectNode request) {
        if (!config.isStreamingEnabled()) throw error("UNSUPPORTED_VERSION");
        awaitDirectory(ctx);
        long generation = groupLink.generation();
        ObjectNode frame = groupLink.envelope("call").put("frameId", UUID.randomUUID().toString())
                .put("operation", operation);
        frame.set("request", request);
        JsonNode response = groupLink.requestOnGeneration(ctx, frame, generation, "call_result");
        check(generation);
        if (!response.path("operation").asText().equals(operation)) throw error("CONFLICT");
        return response.path("result").deepCopy();
    }

    private static void streamIdentity(String group, String sender, String stream) {
        if (!AgMessageCodec.group(group) || sender == null || sender.isEmpty() || sender.length() > 128
                || stream == null || !stream.matches("[A-Za-z0-9._:-]{1,128}")) throw error("INVALID_ARGUMENT");
    }

    private static JsonNode streamStateResult(JsonNode raw, String group, String sender, String stream) {
        if (!raw.isObject()) throw error("INVALID_ARGUMENT");
        ObjectNode state = Json.object();
        for (String key : new String[] {"groupId", "senderUserId", "streamId", "status"}) {
            JsonNode value = raw.path(key);
            if (!value.isTextual() || value.asText().isEmpty() || value.asText().length() > 128)
                throw error("INVALID_ARGUMENT");
            state.set(key, value);
        }
        if (!raw.path("groupId").asText().equals(group)
                || sender != null && !raw.path("senderUserId").asText().equals(sender)
                || stream != null && !raw.path("streamId").asText().equals(stream)) throw error("CONFLICT");
        if (!Arrays.asList("active", "closing", "closed", "truncated", "not_found")
                .contains(raw.path("status").asText())) throw error("INVALID_ARGUMENT");
        for (String key : new String[] {"minSeq", "maxSeq"}) {
            if (!raw.path(key).isTextual()) throw error("INVALID_ARGUMENT");
            StreamReceiver.safe(raw.get(key)); state.set(key, raw.get(key));
        }
        if (StreamReceiver.safe(state.get("maxSeq")) != 0
                && StreamReceiver.safe(state.get("minSeq")) > StreamReceiver.safe(state.get("maxSeq")))
            throw error("INVALID_ARGUMENT");
        for (String key : new String[] {"updatedAtMs", "expiresAtMs"}) {
            if (!raw.path(key).isIntegralNumber() || raw.path(key).bigIntegerValue().signum() < 0
                    || raw.path(key).bigIntegerValue().compareTo(Json.SAFE_INTEGER) > 0)
                throw error("INVALID_ARGUMENT");
            state.set(key, raw.get(key));
        }
        return state;
    }

    public JsonNode streamList(CallContext ctx, String group, String cursor, int limit) {
        if (!AgMessageCodec.group(group) || cursor != null && cursor.length() > 512 || limit < 1 || limit > 500)
            throw error("INVALID_ARGUMENT");
        ObjectNode request = JsonValues.object("groupId", group, "limit", limit);
        if (cursor != null) request.put("cursor", cursor);
        JsonNode raw = streamQuery(ctx, "stream_list", request);
        if (!raw.isObject() || !raw.path("streams").isArray() || !raw.path("nextCursor").isTextual()
                || raw.path("nextCursor").asText().length() > 1024) throw error("INVALID_ARGUMENT");
        ArrayNode states = Json.array();
        for (JsonNode row : raw.path("streams")) states.add(streamStateResult(row, group, null, null));
        if (streams != null) for (JsonNode state : states) streams.observeKnown(state);
        return JsonValues.object("streams", states, "nextCursor", raw.path("nextCursor"));
    }

    public JsonNode streamState(CallContext ctx, String group, String sender, String stream) {
        streamIdentity(group, sender, stream);
        JsonNode result = streamStateResult(streamQuery(ctx, "stream_state",
                JsonValues.object("groupId", group, "senderUserId", sender, "streamId", stream)), group, sender, stream);
        if (streams != null) streams.observe(result);
        return result;
    }

    /** Explicit host query observes its validated watermark; internal repair uses streamHistory directly. */
    public JsonNode streamHistoryQuery(CallContext ctx, String group, String sender, String stream, String after, int max) {
        JsonNode raw = streamHistory(ctx, group, sender, stream, after, Math.min(max, 500));
        JsonNode state = streamStateResult(raw, group, sender, stream);
        if (streams != null) streams.observe(state);
        return raw;
    }

    public JsonNode streamHistory(
            CallContext ctx, String group, String sender, String stream, String after, int max) {
        if (!config.isStreamingEnabled()) {
            throw error("UNSUPPORTED_VERSION");
        }
        if (!AgMessageCodec.group(group)
                || sender == null
                || sender.isEmpty()
                || sender.length() > 128
                || stream == null
                || !stream.matches("[A-Za-z0-9._:-]{1,128}")
                || max < 1
                || max > 500) {
            throw error("INVALID_ARGUMENT");
        }
        StreamReceiver.safe(Json.tree(after));
        JsonNode result =
                streamQuery(
                        ctx,
                        "stream_history",
                        JsonValues.object(
                                "groupId",
                                group,
                                "senderUserId",
                                sender,
                                "streamId",
                                stream,
                                "afterSeq",
                                after,
                                "maxRecords",
                                max));
        return StreamReceiver.validatePage(result, group, sender, stream, after, max);
    }

    public JsonNode relayExchange(CallContext ctx, ObjectNode frame, String... expected) {
        if (relayLink == null) {
            throw error("UNSUPPORTED");
        }
        return relayLink.request(ctx, frame, expected);
    }

    public void relaySendFrame(CallContext ctx, ObjectNode frame) {
        if (relayLink == null) {
            throw error("UNSUPPORTED");
        }
        relayLink.send(ctx, frame);
    }

    public JsonNode relayPrepared(
            CallContext c,
            ObjectNode frame,
            java.util.function.Consumer<ObjectNode> freeze,
            String... expected) {
        return relayLink.requestPrepared(c, frame, 0, freeze, expected);
    }

    public boolean relayServerOnce() {
        return relayConnected() && relayServerOnce;
    }

    public JsonNode relayOnGeneration(
            CallContext ctx, ObjectNode frame, long generation, String... expected) {
        return relayLink.requestOnGeneration(ctx, frame, generation, expected);
    }

    public void relaySendOnGeneration(CallContext ctx, ObjectNode frame, long generation) {
        relayLink.sendOnGeneration(ctx, frame, generation);
    }

    public int relayDataLimit() {
        return relayLimit;
    }

    public String relaySession() {
        return relaySession;
    }

    public String relayEpoch() {
        return relayEpoch;
    }

    public String userId() {
        return userId;
    }

    public ObjectNode relayFrame(String type) {
        if (relayLink == null) {
            throw error("UNSUPPORTED");
        }
        return relayLink.envelope(type);
    }

    private void awaitBatches(CallContext ctx) {
        if (groupLink == null) throw error("UNSUPPORTED");
        while (batches == null || !current(batchConnection)) {
            life.check(ctx);
            if (batchUnsupported) throw error("UNSUPPORTED_VERSION");
            java.util.concurrent.locks.LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(5));
        }
    }

    public JsonNode publishState(CallContext ctx, String group, String id) {
        if (host.durableBatch) {
            awaitBatches(ctx);
            return batches.state(group, id);
        }
        if (groupLink == null) {
            throw error("UNSUPPORTED");
        }
        JsonNode envelope = database.get(state().scope, "outbound/" + id);
        if (envelope == null) {
            return JsonValues.object(
                    "groupId",
                    group,
                    "clientMessageId",
                    id,
                    "state",
                    "not_accepted",
                    "persisted",
                    false);
        }
        if (group != null && !group.isEmpty() && !group.equals(envelope.path("groupId").asText())) {
            throw error("MESSAGE_CONFLICT");
        }
        JsonNode receipt = state.publishReceipt(ctx, (ObjectNode) envelope);
        if (receipt != null
                && (receipt.path("persisted").asBoolean()
                        || !envelope.path("deliveryClass").asText().equals("durable"))) {
            return receipt;
        }
        try {
            JsonNode result =
                    groupLink.request(
                            ctx,
                            groupLink
                                    .envelope("publish_state_get")
                                    .put("frameId", UUID.randomUUID().toString())
                                    .put("groupId", envelope.path("groupId").asText())
                                    .put("clientMessageId", id),
                            "publish_result");
            return confirmPublish(ctx, (ObjectNode) envelope.deepCopy(), result);
        } catch (BusinessException e) {
            if (receipt != null
                    && Arrays.asList(
                                    "PERSISTENCE_UNKNOWN",
                                    "TIMEOUT",
                                    "LOCAL_OFFLINE",
                                    "OUTCOME_UNKNOWN",
                                    "CONNECTION_LOST")
                            .contains(e.getCode())) {
                return receipt;
            }
            throw e;
        }
    }

    public void cacheManagement(CallContext ctx, JsonNode group) {
        if (groupLink == null) {
            throw error("UNSUPPORTED");
        }
        String id = group.path("groupId").asText();
        if (!group.path("status").asText().equals("ready")) {
            JsonNode old = state.group(id);
            BigInteger member = MessageState.seq(group.get("membershipGeneration"));
            if (old != null && member.signum() == 0) {
                member = MessageState.seq(old.get("membershipGeneration"));
            }
            revoke(ctx, id, member, groupLink.generation());
        } else if (MessageState.seq(group.get("membershipGeneration")).signum() > 0) {
            cache(ctx, group, groupLink.generation());
        }
    }

    public JsonNode relayRequest(CallContext ctx, String target, JsonNode data, String requestId) {
        return relayRequest(ctx, target, data, requestId, 0);
    }

    /** A nonzero generation must be checked by the connection owner at write admission. */
    public JsonNode relayRequest(CallContext ctx, String target, JsonNode data, String requestId, long expectedGeneration) {
        while (!relayConnected()) {
            life.check(ctx);
            java.util.concurrent.locks.LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(10));
        }
        life.check(ctx);
        // The caller supplies the effective business context, already capped by
        // SdkConfig. Preserve that remaining budget instead of truncating at 15s.
        long nanos = ctx.remainingNanos();
        long timeoutMs = Math.max(1000, Math.min(120000,
                nanos / 1000000 + (nanos % 1000000 == 0 ? 0 : 1)));
        RelayCodec.data(data, relayLimit, false);
        ObjectNode request =
                relayLink
                        .envelope("request")
                        .put("requestId", requestId)
                        .put("targetUserId", target)
                        .put("mode", "sync")
                        .put("timeoutMs", timeoutMs)
                        .put("timeoutPolicy", "continue")
                        .put("persist", false)
                        .put("allowHistoryPull", false)
                        .put("issuedAt", System.currentTimeMillis())
                        .put("dedupEpoch", relayEpoch);
        request.set("data", data);
        JsonNode response = relayLink.requestOnGeneration(ctx, request, expectedGeneration, "response");
        if (!response.path("senderUserId").asText().equals(target)
                || !response.path("requestId").asText().equals(requestId)) {
            throw error("PROTOCOL_ERROR");
        }
        if (!response.path("status").asText().equals("completed")) {
            throw new BusinessException(
                    response.path("error").path("code").asText("REMOTE_ERROR"), "confirmed");
        }
        return response.path("data").deepCopy();
    }

    private void rejectInboundRelay(JsonNode delivery) {
        try (CallContext ctx = CallContext.defaults()) {
            ObjectNode response =
                    relayLink
                            .envelope("response")
                            .put("requestId", delivery.path("requestId").asText())
                            .put("deliveryId", delivery.path("deliveryId").asText())
                            .put("groupId", delivery.path("groupId").asText())
                            .put("senderUserId", userId)
                            .put("status", "failed")
                            .put("persisted", false);
            response.set("error", Json.object().put("code", "REMOTE_HANDLER_NOT_FOUND"));
            relayLink.send(ctx, response);
            relayLink.send(
                    ctx,
                    relayLink
                            .envelope("delivery_release")
                            .put("deliveryId", delivery.path("deliveryId").asText()));
        }
    }

    public JsonNode publish(
            CallContext ctx,
            String group,
            String clientId,
            JsonNode data,
            String deliveryClass,
            String streamId,
            String phase) {
        life.check(ctx);
        AgMessageCodec.data(data);
        if (groupLink == null) {
            throw error("SYNC_NOT_READY");
        }
        if (host.durableBatch && deliveryClass.equals("durable")) {
            awaitBatches(ctx);
            return batches.publish(ctx, group, clientId, data);
        }
        if (streamId != null) {
            if (!config.isStreamingEnabled()) {
                throw error("UNSUPPORTED");
            }
            try (AutoCloseable gate =
                    streamLocks.acquire(
                            ctx,
                            JsonValues.hash(Json.tree(Arrays.asList(group, streamId))),
                            life)) {
                JsonNode old = database.get(state().scope, "outbound/" + clientId);
                ObjectNode envelope;
                if (old != null) {
                    if (!old.path("groupId").asText().equals(group)
                            || !old.path("stream").path("id").asText().equals(streamId)
                            || !old.path("stream").path("phase").asText().equals(phase)
                            || !Json.same(old.path("data"), data)) {
                        throw error("MESSAGE_CONFLICT");
                    }
                    envelope = (ObjectNode) old.deepCopy();
                } else {
                    envelope =
                            state.allocateStream(
                                    ctx,
                                    group,
                                    streamId,
                                    phase,
                                    data,
                                    clientId,
                                    () -> !closed && !life.isClosed());
                }
                return sendEnvelope(ctx, envelope);
            } catch (BusinessException e) {
                throw e;
            } catch (Exception e) {
                throw error("INTERNAL");
            }
        }
        ObjectNode envelope =
                JsonValues.object(
                        "groupId",
                        group,
                        "clientMessageId",
                        clientId,
                        "deliveryClass",
                        deliveryClass,
                        "data",
                        data);
        return sendEnvelope(ctx, state().freezePublish(ctx, envelope));
    }

    public void retryPendingDurableBatches(String group) {
        if (batches == null) throw error("INVALID_ARGUMENT");
        batches.retryPending(group);
    }

    public JsonNode retryPublish(CallContext ctx, String clientId) {
        if (host.durableBatch) {
            awaitBatches(ctx);
            return batches.retry(ctx, clientId);
        }
        JsonNode envelope = database.get(state().scope, "outbound/" + clientId);
        if (envelope == null) {
            throw error("NOT_FOUND");
        }
        if (envelope.has("stream")) {
            try (AutoCloseable gate =
                    streamLocks.acquire(
                            ctx,
                            JsonValues.hash(
                                    Json.tree(
                                            Arrays.asList(
                                                    envelope.path("groupId").asText(),
                                                    envelope.path("stream").path("id").asText()))),
                            life)) {
                return retryEnvelope(ctx, (ObjectNode) envelope.deepCopy());
            } catch (BusinessException e) {
                throw e;
            } catch (Exception e) {
                throw error("INTERNAL");
            }
        }
        return retryEnvelope(ctx, (ObjectNode) envelope.deepCopy());
    }

    private JsonNode retryEnvelope(CallContext ctx, ObjectNode envelope) {
        try {
            return publishState(
                    ctx,
                    envelope.path("groupId").asText(),
                    envelope.path("clientMessageId").asText());
        } catch (BusinessException e) {
            if (!e.getCode().equals("PERSISTENCE_UNKNOWN")
                    && !e.getCode().equals("TIMEOUT")
                    && !e.getCode().equals("OUTCOME_UNKNOWN")) {
                throw e;
            }
        }
        return sendEnvelope(ctx, envelope);
    }

    private JsonNode sendEnvelope(CallContext ctx, ObjectNode envelope) {
        String id = envelope.path("clientMessageId").asText();
        JsonNode confirmed = state().publishReceipt(ctx, envelope);
        if (confirmed != null) {
            return confirmed;
        }
        ObjectNode frame = envelope.deepCopy();
        frame.remove(Arrays.asList("outcome", "_outboxToken", "_membershipGeneration"));
        frame.put("t", "publish").put("frameId", UUID.randomUUID().toString());
        try {
            return confirmPublish(ctx, envelope, groupLink.request(ctx, frame, "publish_result"));
        } catch (BusinessException e) {
            if (envelope.has("stream")
                    && e.getOutcome().equals("confirmed")
                    && Arrays.asList(
                                    "INVALID_ARGUMENT",
                                    "DATA_TOO_LARGE",
                                    "NOT_VIRTUAL_GROUP_MEMBER",
                                    "VIRTUAL_GROUP_CLOSED",
                                    "MESSAGE_CONFLICT")
                            .contains(e.getCode())) {
                state.settleStream(ctx, envelope, false);
            }
            throw e;
        }
    }

    private JsonNode confirmPublish(CallContext ctx, ObjectNode envelope, JsonNode result) {
        if (!result.path("groupId").asText().equals(envelope.path("groupId").asText())
                || !result.path("clientMessageId")
                        .asText()
                        .equals(envelope.path("clientMessageId").asText())
                || !result.path("deliveryClass")
                        .asText()
                        .equals(envelope.path("deliveryClass").asText())
                || result.has("stream")
                        && !Json.same(result.get("stream"), envelope.get("stream"))) {
            throw new BusinessException("CONFLICT", "unknown");
        }
        String stateName = result.path("state").asText();
        boolean persisted = result.path("persisted").asBoolean() && !result.path("seq").isNull();
        if (envelope.has("stream") && (persisted || !result.path("seq").isNull())) {
            throw new BusinessException("CONFLICT", "unknown");
        }
        if (!stateName.equals("accepted")
                && !persisted
                && !(stateName.equals("internal")
                        && envelope.path("deliveryClass").asText().equals("transient")
                        && !envelope.has("stream"))) {
            throw new BusinessException("PERSISTENCE_UNKNOWN", "unknown");
        }
        if (envelope.has("stream")) {
            state.settleStream(ctx, envelope, true, result);
        } else {
            try {
                String group = envelope.path("groupId").asText();
                boolean own =
                        persisted
                                && envelope.path("deliveryClass").asText().equals("durable")
                                && host.receive
                                && verifiedGroups.contains(group)
                                && activeGroups.contains(group);
                result = state.confirmReceipt(ctx, envelope, result, own, userId);
                if (own) {
                    enqueue(group, true, groupLink.generation());
                }
            } catch (BusinessException e) {
                throw new BusinessException(e.getCode(), "unknown");
            }
        }
        return result.deepCopy();
    }

    private static BusinessException error(String code) {
        return new BusinessException(code, "not_started");
    }

    @Override
    public synchronized void close() {
        if (closed) {
            return;
        }
        closed = true;
        status(false, "closed");
        status(true, "closed");
        ready = false;
        verifiedGroupConnections.clear();
        if (batches != null) batches.close();
        if (groupDirectory != null) {
            groupDirectory.close();
        }
        if (streams != null) {
            streams.close();
        }
        if (groupLink != null) {
            groupLink.close();
        }
        if (relayLink != null) {
            relayLink.close();
        }
        normal.shutdownNow();
        urgent.shutdownNow();
        directory.shutdownNow();
        retry.shutdownNow();
        for (CompletableFuture<GroupSyncState> task : tasks.values()) {
            task.completeExceptionally(error("CLIENT_CLOSED"));
        }
        tasks.clear();
    }
}
