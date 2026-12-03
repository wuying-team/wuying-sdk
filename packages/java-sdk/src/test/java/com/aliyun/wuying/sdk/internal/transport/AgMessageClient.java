package com.aliyun.wuying.sdk.internal.transport;

import static com.aliyun.wuying.sdk.internal.protocol.JsonValues.*;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.*;
import com.aliyun.wuying.sdk.internal.auth.Authentication;
import com.aliyun.wuying.sdk.internal.protocol.*;
import com.aliyun.wuying.sdk.internal.protocol.JsonValues;
import com.aliyun.wuying.sdk.internal.store.*;
import com.aliyun.wuying.sdk.internal.transport.*;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import java.util.function.*;

/**
 * Sole host transport. Uses the root Client's internal link/sync/store implementation. Maps use the
 * frozen wire field names and retain uint64 cursors as decimal strings. Injected stores belong to
 * the host and are never closed by this client.
 */
public final class AgMessageClient implements AutoCloseable {
    public static final class Credential {
        public final String userId, token;

        public Credential(String userId, String token) {
            if (userId == null || userId.isEmpty() || token == null || token.isEmpty()) {
                throw error("INVALID_ARGUMENT");
            }
            this.userId = userId;
            this.token = token;
        }

        @Override
        public String toString() {
            return "Credential[redacted]";
        }
    }

    @FunctionalInterface
    public interface CredentialProvider {
        Credential get(CallContext context);
    }

    @FunctionalInterface
    public interface MessageHandler {
        void handle(CallContext context, Map<String, Object> message);
    }

    @FunctionalInterface
    public interface RequestHandler {
        Object handle(CallContext context, Map<String, Object> request);
    }

    private final AgMessageConfig config;
    private final HostStore store;
    private final Lifetime life = new Lifetime();
    private final Messaging messaging;
    private final ThreadPoolExecutor calls, callbacks, inbound;
    private final ScheduledThreadPoolExecutor timer;
    private final Set<Consumer<BusinessException>> errors = ConcurrentHashMap.newKeySet();
    private final Set<Consumer<Map<String, Object>>> states = ConcurrentHashMap.newKeySet(),
            lateResponses = ConcurrentHashMap.newKeySet();
    private final AtomicReference<MessageHandler> durable = new AtomicReference<>(),
            transientHandler = new AtomicReference<>(),
            relayMessages = new AtomicReference<>();
    private final Set<StreamObserver> streamObservers = ConcurrentHashMap.newKeySet();
    private final Set<Consumer<Map<String, Object>>> receivedHandlers = ConcurrentHashMap.newKeySet(),
            statusHandlers = ConcurrentHashMap.newKeySet();
    private final Set<Consumer<String>> coldHandlers = ConcurrentHashMap.newKeySet();
    private final AtomicReference<RequestHandler> requests = new AtomicReference<>();

    /** A blocked observer consumes only its own bounded queue and worker. */
    private final class StreamObserver implements Subscription {
        final MessageHandler handler;
        final ThreadPoolExecutor worker = pool(1, 128, "stream-observer");
        final AtomicBoolean closed = new AtomicBoolean();
        final AtomicLong bytes = new AtomicLong();
        StreamObserver(MessageHandler handler) { this.handler = handler; }
        void emit(JsonNode group, JsonNode event, long connection) {
            String id = group.path("groupId").asText();
            java.math.BigInteger member = MessageState.seq(group.get("membershipGeneration"));
            JsonNode frozen = event.deepCopy();
            int size = Json.bytes(frozen).length;
            if (bytes.addAndGet(size) > 1048576) {
                bytes.addAndGet(-size); close(); report(error("OVERLOADED")); return;
            }
            try {
                worker.execute(() -> {
                    try {
                        if (closed.get() || !messaging.currentMembership(id, member, connection)) return;
                        try (CallContext ctx = CallContext.defaults()) { handler.handle(ctx, map(frozen)); }
                        catch (Throwable ignored) { /* SubscriptionListener failure cannot affect another outlet. */ }
                    } finally { bytes.addAndGet(-size); }
                });
            } catch (RejectedExecutionException ignored) {
                bytes.addAndGet(-size);
                close();
                report(error("OVERLOADED"));
            }
        }
        @Override public void unsubscribe() {
            if (closed.compareAndSet(false, true)) {
                streamObservers.remove(this);
                worker.shutdownNow();
            }
        }
    }

    private static final class InboundExecution {
        final String hash;
        final AtomicBoolean cancelled = new AtomicBoolean();
        volatile CallContext context;

        InboundExecution(String hash) {
            this.hash = hash;
        }
    }

    private final ConcurrentHashMap<String, InboundExecution> executing = new ConcurrentHashMap<>();
    private final AtomicLong inboundBytes = new AtomicLong();
    private final ConcurrentHashMap<String, Long> lateSeen = new ConcurrentHashMap<>();
    private final String boot = UUID.randomUUID().toString();
    private volatile boolean started;
    private final Set<Consumer<Map<String, Object>>>
            progressHandlers = ConcurrentHashMap.newKeySet(),
            broadcastHandlers = ConcurrentHashMap.newKeySet();
    private final Set<Consumer<GroupSyncState>> groupStateHandlers = ConcurrentHashMap.newKeySet();
    private final Map<String, String> groupVersions = new ConcurrentHashMap<>();
    private final AtomicReference<String> lastProgress = new AtomicReference<>(""),
            lastLinks = new AtomicReference<>("");
    private final DeviceMonitor devices;
    private String owner;

    public AgMessageClient(
            AgMessageConfig config, CredentialProvider credentials, TransportStore store) {
        this(config, credentials, store, new ClientEnvironment());
    }

    AgMessageClient(
            AgMessageConfig config,
            CredentialProvider credentials,
            TransportStore store,
            ClientEnvironment environment) {
        if (config == null || credentials == null || store == null) {
            throw error("INVALID_ARGUMENT");
        }
        this.config = config;
        this.store = new HostStore(store);
        calls = pool(8, 128, "api");
        callbacks = pool(2, 128, "events");
        inbound = pool(8, 128, "inbound");
        timer = new ScheduledThreadPoolExecutor(1, r -> thread(r, "timer"));
        timer.setRemoveOnCancelPolicy(true);
        messaging =
                new Messaging(
                        config.sdk,
                        ctx -> {
                            Credential credential = credentials.get(ctx);
                            synchronized (this) {
                                if (owner != null && !owner.equals(credential.userId)) {
                                    life.close();
                                    throw error("UNAUTHENTICATED");
                                }
                                owner = credential.userId;
                            }
                            return new Authentication.Ticket(
                                    credential.userId, credential.token, config.gateway);
                        },
                        this.store,
                        life,
                        new Messaging.Handler() {
                            public void durable(CallContext c, JsonNode group, JsonNode record) {
                                MessageHandler handler = durable.get();
                                if (handler == null) {
                                    throw JsonValues.error("SYNC_NOT_READY");
                                }
                                try {
                                    handler.handle(c, map(record));
                                } catch (BusinessException e) {
                                    throw e;
                                } catch (Throwable e) {
                                    throw JsonValues.error("REMOTE_ERROR");
                                }
                            }

                            public void transientMessage(
                                    CallContext c, JsonNode group, JsonNode record) {
                                MessageHandler handler = transientHandler.get();
                                if (handler != null) {
                                    try { handler.handle(c, map(record)); }
                                    catch (Throwable ignored) { report(JsonValues.error("REMOTE_ERROR")); }
                                }
                                if (record.has("stream")
                                        || text(record, "type").equals("lifecycle")) {
                                    JsonNode event = streamEvent(record);
                                    long generation = messaging.groupConnectionGeneration();
                                    for (StreamObserver stream : streamObservers)
                                        stream.emit(group, event, generation);
                                }
                            }

                            public void changed() { emitStates(); }

                            public void received(JsonNode group, JsonNode record, long connection) {
                                String id = group.path("groupId").asText();
                                java.math.BigInteger member = MessageState.seq(group.get("membershipGeneration"));
                                ObjectNode notification = (ObjectNode) record.deepCopy();
                                notification.put("deliveryClass", "durable");
                                notification.put("verifiedConversationId", group.path("conversationId").asText());
                                for (Consumer<Map<String, Object>> observer : receivedHandlers)
                                    callback(() -> {
                                        if (receivedHandlers.contains(observer)
                                                && messaging.currentMembership(id, member, connection))
                                            observer.accept(map(notification));
                                    });
                            }

                            public void coldGroupUpdate(String id, java.math.BigInteger member, long connection) {
                                for (Consumer<String> observer : coldHandlers)
                                    callback(() -> {
                                        if (coldHandlers.contains(observer)
                                                && messaging.currentMembership(id, member, connection)) observer.accept(id);
                                    });
                            }

                            public void linkStatus(String link, String state) {
                                for (Consumer<Map<String, Object>> observer : statusHandlers)
                                    callback(() -> {
                                        if (statusHandlers.contains(observer))
                                            observer.accept(map(object("link", link, "state", state)));
                                    });
                                emitStates();
                            }

                            public void error(BusinessException error) {
                                report(error);
                            }

                            public void relayFrame(CallContext c, JsonNode frame) {
                                relayInbound(frame);
                            }
                        },
                        environment.dialer(),
                        new HostSettings(config));
        devices = new DeviceMonitor(this::queryPresence, this::callback, calls, timer);
        life.register(devices);
        life.register(messaging);
        life.register(
                () -> {
                    executing
                            .values()
                            .forEach(
                                    e -> {
                                        e.cancelled.set(true);
                                        if (e.context != null) {
                                            e.context.cancel();
                                        }
                                    });
                    for (StreamObserver observer : streamObservers) observer.unsubscribe();
                    calls.shutdownNow();
                    callbacks.shutdownNow();
                    inbound.shutdownNow();
                    timer.shutdownNow();
                });
    }

    private static Thread thread(Runnable r, String suffix) {
        Thread t = new Thread(r, "wuying-host-" + suffix);
        t.setDaemon(true);
        return t;
    }

    private static ThreadPoolExecutor pool(int n, int capacity, String name) {
        return new ThreadPoolExecutor(
                n,
                n,
                0,
                TimeUnit.SECONDS,
                new ArrayBlockingQueue<>(capacity),
                r -> thread(r, name),
                new ThreadPoolExecutor.AbortPolicy());
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> map(JsonNode value) {
        return Json.convert(value, Map.class);
    }

    private <T> CompletionStage<T> submit(CallContext context, Function<CallContext, T> work) {
        return submit(context, false, work);
    }

    private <T> CompletionStage<T> submit(CallContext context, boolean settleCancellation,
            Function<CallContext, T> work) {
        CompletableFuture<T> result = new CompletableFuture<>();
        final CallContext child;
        try {
            life.check(context);
            child = context.child(config.sdk.getTimeout());
        } catch (BusinessException e) {
            result.completeExceptionally(e);
            return result;
        }
        try {
            AutoCloseable registration =
                    life.register(
                            () -> {
                                result.completeExceptionally(error("CLIENT_CLOSED"));
                                child.cancel();
                            });
            AutoCloseable cancellation =
                    child.onCancel(() -> {
                        if (!settleCancellation) result.completeExceptionally(new BusinessException(
                                life.isClosed() ? "CLIENT_CLOSED" : child.remainingNanos() == 0
                                        ? "TIMEOUT" : "CANCELLED", "unknown"));
                    });
            result.whenComplete(
                    (v, e) -> {
                        try {
                            registration.close();
                            cancellation.close();
                        } catch (Exception ignored) {
                        }
                    });
            ScheduledFuture<?> timeout =
                    timer.schedule(
                            () -> {
                                if (!settleCancellation) result.completeExceptionally(
                                        new BusinessException("TIMEOUT", "unknown"));
                                child.cancel();
                            },
                            child.remainingNanos(),
                            TimeUnit.NANOSECONDS);
            result.whenComplete(
                    (v, e) -> {
                        timeout.cancel(false);
                        if (result.isCancelled()) {
                            child.cancel();
                        }
                        try {
                            registration.close();
                        } catch (Exception ignored) {
                        }
                    });
            calls.execute(
                    () -> {
                        try {
                            if (result.isDone()) {
                                return;
                            }
                            life.check(child);
                            result.complete(work.apply(child));
                        } catch (BusinessException e) {
                            result.completeExceptionally(e);
                        } catch (RuntimeException e) {
                            result.completeExceptionally(error("PROTOCOL_ERROR"));
                        } finally {
                            try {
                                cancellation.close();
                            } catch (Exception ignored) {
                            }
                            child.close();
                        }
                    });
        } catch (RejectedExecutionException e) {
            result.completeExceptionally(error(life.isClosed() ? "CLIENT_CLOSED" : "OVERLOADED"));
            child.close();
        } catch (BusinessException e) {
            result.completeExceptionally(e);
            child.close();
        }
        return result;
    }

    public CompletionStage<Void> connect(CallContext context) {
        return submit(
                context,
                c -> {
                    synchronized (this) {
                        if (!started) {
                            messaging.start(c);
                            started = true;
                        }
                    }
                    return null;
                });
    }

    private void connected(CallContext c) {
        life.check(c);
        if (!started) {
            throw error("LOCAL_OFFLINE");
        }
    }

    public CompletionStage<Void> waitReady(CallContext context) {
        return submit(
                context,
                c -> {
                    connected(c);
                    waitFor(c, messaging::ready);
                    return null;
                });
    }

    public CompletionStage<Void> waitRelayReady(CallContext context) {
        return submit(
                context,
                c -> {
                    connected(c);
                    if (config.disableControlRelay) {
                        throw error("UNSUPPORTED");
                    }
                    waitFor(c, messaging::relayConnected);
                    return null;
                });
    }

    private void waitFor(CallContext ctx, BooleanSupplier ready) {
        while (!ready.getAsBoolean()) {
            life.check(ctx);
            java.util.concurrent.locks.LockSupport.parkNanos(
                    Math.min(ctx.remainingNanos(), TimeUnit.MILLISECONDS.toNanos(10)));
            if (Thread.currentThread().isInterrupted()) {
                throw error("CANCELLED");
            }
        }
    }

    public String userId() {
        life.check();
        return messaging.userId();
    }

    public String clientInstanceId() {
        life.check();
        return started ? store.instance(messaging.state().scope) : "";
    }

    public Map<String, Object> linkState() {
        return map(object("groupMessage", messaging.linkState(false),
                "controlRelay", messaging.linkState(true)));
    }

    /** Per-link Node binding; existing map-based linkState remains available. */
    public String linkState(String link) {
        if (!Arrays.asList("group_message", "control_relay").contains(link)) throw error("INVALID_ARGUMENT");
        return messaging.linkState(link.equals("control_relay"));
    }

    public Subscription onStatus(Consumer<Map<String, Object>> handler) {
        life.check();
        bounded(statusHandlers, handler);
        return () -> statusHandlers.remove(handler);
    }

    public Subscription onLinkState(Consumer<Map<String, Object>> handler) {
        life.check();
        bounded(states, handler);
        callback(() -> handler.accept(linkState()));
        return () -> states.remove(handler);
    }

    public Subscription onError(Consumer<BusinessException> handler) {
        life.check();
        bounded(errors, handler);
        return () -> errors.remove(handler);
    }

    private static <T> void bounded(Set<T> set, T value) {
        if (value == null) {
            throw error("INVALID_ARGUMENT");
        }
        synchronized (set) {
            if (set.size() >= 128) throw error("OVERLOADED");
            set.add(value);
        }
    }

    private <T> Subscription single(AtomicReference<T> reference, T handler) {
        life.check();
        if (handler == null) {
            throw error("INVALID_ARGUMENT");
        }
        if (!reference.compareAndSet(null, handler)) {
            throw error("CONFLICT");
        }
        return () -> reference.compareAndSet(handler, null);
    }

    public Subscription onDurable(MessageHandler handler) {
        Subscription subscription = single(durable, handler);
        messaging.retryApplications();
        return subscription;
    }

    public Subscription onTransient(MessageHandler handler) {
        return single(transientHandler, handler);
    }

    public Subscription subscribeStreamEvents(MessageHandler handler) {
        if (!config.sdk.isStreamingEnabled()) {
            throw error("UNSUPPORTED_VERSION");
        }
        life.check();
        if (handler == null) throw error("INVALID_ARGUMENT");
        StreamObserver observer = new StreamObserver(handler);
        try { bounded(streamObservers, observer); }
        catch (RuntimeException failure) { observer.close(); throw failure; }
        if (life.isClosed()) { observer.unsubscribe(); throw error("CLIENT_CLOSED"); }
        return observer;
    }

    public Subscription subscribeStreamEvents(Consumer<Map<String, Object>> handler) {
        if (handler == null) throw error("INVALID_ARGUMENT");
        return subscribeStreamEvents((context, event) -> handler.accept(event));
    }

    /** Live Inbox admission notification; does not register an application ACK handler. */
    public Subscription onReceived(Consumer<Map<String, Object>> handler) {
        life.check(); bounded(receivedHandlers, handler);
        return () -> receivedHandlers.remove(handler);
    }

    /** Metadata-only cold group hint, independent of history activation and cursors. */
    public Subscription onColdGroupUpdate(Consumer<String> handler) {
        life.check(); bounded(coldHandlers, handler);
        return () -> coldHandlers.remove(handler);
    }

    private static JsonNode streamEvent(JsonNode record) {
        if (record.path("type").asText().equals("lifecycle")) return record.deepCopy();
        JsonNode meta = record.path("stream");
        ObjectNode packet = object("groupId", record.path("groupId"),
                "senderUserId", record.path("senderUserId"), "streamId", meta.path("id"),
                "seq", meta.path("seq").asText(), "messageId", record.path("messageId"),
                "clientMessageId", record.path("clientMessageId"), "data", record.path("data"),
                "replayed", record.path("replayed").asBoolean());
        if (meta.has("phase")) packet.set("phase", meta.get("phase"));
        if (meta.has("issuedAtMs")) packet.set("issuedAtMs", meta.get("issuedAtMs"));
        return object("type", "packet", "packet", packet);
    }

    public Subscription onRelayRequest(RequestHandler handler) {
        if (!config.acceptSyncRequests) {
            throw error("FORBIDDEN");
        }
        return single(requests, handler);
    }

    public Subscription onRelayMessage(MessageHandler handler) {
        return single(relayMessages, handler);
    }

    public Subscription onRelayLateResponse(Consumer<Map<String, Object>> handler) {
        life.check();
        bounded(lateResponses, handler);
        return () -> lateResponses.remove(handler);
    }

    private void callback(Runnable task) {
        try {
            callbacks.execute(
                    () -> {
                        if (!life.isClosed()) {
                            try {
                                task.run();
                            } catch (RuntimeException ignored) {
                            }
                        }
                    });
        } catch (RejectedExecutionException ignored) {
        }
    }

    private void emitStates() {
        if (life.isClosed()) {
            return;
        }
        Map<String, Object> state = linkState();
        String current = hash(Json.tree(state));
        if (!current.equals(lastLinks.getAndSet(current))) {
            for (Consumer<Map<String, Object>> handler : states) {
                callback(() -> handler.accept(new LinkedHashMap<>(state)));
            }
        }
        DeviceMonitor monitor = devices;
        if (monitor != null) {
            monitor.connected(messaging.relayConnected());
        }
        for (GroupSyncState group : messaging.groupStates()) {
            String version = hash(Json.tree(group));
            if (!version.equals(groupVersions.put(group.groupId, version))) {
                for (Consumer<GroupSyncState> handler : groupStateHandlers) {
                    callback(
                            () ->
                                    handler.accept(
                                            Json.convert(Json.tree(group), GroupSyncState.class)));
                }
            }
        }
        JsonNode progress = messaging.progress();
        current = hash(progress);
        if (!current.equals(lastProgress.getAndSet(current))) {
            for (Consumer<Map<String, Object>> handler : progressHandlers) {
                callback(() -> handler.accept(map(progress)));
            }
        }
    }

    private void report(BusinessException e) {
        for (Consumer<BusinessException> handler : errors) {
            callback(() -> handler.accept(e));
        }
    }

    private CompletionStage<Map<String, Object>> management(
            String operation, Map<String, Object> request, CallContext context, boolean cache) {
        final JsonNode frozen;
        try {
            frozen = Json.tree(request);
            Json.canonical(frozen);
        } catch (RuntimeException e) {
            CompletableFuture<Map<String, Object>> failed = new CompletableFuture<>();
            failed.completeExceptionally(error("INVALID_ARGUMENT"));
            return failed;
        }
        return submit(
                context,
                c -> {
                    connected(c);
                    JsonNode result = messaging.management(c, operation, frozen);
                    if (cache) {
                        messaging.cacheManagement(c, result);
                    }
                    return map(result);
                });
    }

    public CompletionStage<Map<String, Object>> createVirtualGroup(
            Map<String, Object> request, CallContext c) {
        return management("create_virtual_group", request, c, true);
    }

    public CompletionStage<Map<String, Object>> getVirtualGroup(String group, CallContext c) {
        return management("get_virtual_group", map(object("groupId", group)), c, true);
    }

    public CompletionStage<Map<String, Object>> listVirtualGroups(
            String cursor, int limit, CallContext c) {
        return management(
                "list_virtual_groups", map(object("cursor", cursor, "limit", limit)), c, false);
    }

    public CompletionStage<Map<String, Object>> listRecentVirtualGroups(int limit, CallContext c) {
        return management("list_recent_virtual_groups", map(object("limit", limit)), c, false);
    }

    public CompletionStage<Map<String, Object>> addVirtualGroupMembers(
            String group, long revision, List<String> users, CallContext c) {
        return management(
                "add_members",
                map(object("groupId", group, "memberRevision", revision, "userIds", users)),
                c,
                false);
    }

    public CompletionStage<Map<String, Object>> removeVirtualGroupMembers(
            String group, long revision, List<String> users, CallContext c) {
        return management(
                "remove_members",
                map(object("groupId", group, "memberRevision", revision, "userIds", users)),
                c,
                false);
    }

    public CompletionStage<Map<String, Object>> listVirtualGroupMembers(
            String group, String cursor, int limit, CallContext c) {
        return management(
                "list_members",
                map(object("groupId", group, "cursor", cursor, "limit", limit)),
                c,
                false);
    }

    public CompletionStage<Map<String, Object>> updateVirtualGroupProfile(
            String group, long revision, Map<String, Object> update, CallContext c) {
        ObjectNode request = object("groupId", group, "profileRevision", revision);
        request.setAll((ObjectNode) Json.tree(update));
        return management("update_profile", map(request), c, true);
    }

    public CompletionStage<Map<String, Object>> closeVirtualGroup(
            String group, long revision, CallContext c) {
        return management(
                "close", map(object("groupId", group, "groupRevision", revision)), c, true);
    }

    public CompletionStage<Map<String, Object>> auditClosedHistory(
            String group, String after, int limit, CallContext c) {
        return management(
                "audit_closed_history",
                map(object("groupId", group, "afterSeq", after, "limit", limit)),
                c,
                false);
    }

    public CompletionStage<List<GroupSyncState>> listGroupSyncStates(CallContext context) {
        return submit(
                context,
                c -> {
                    connected(c);
                    return messaging.groupStates();
                });
    }

    public CompletionStage<GroupSyncState> syncGroup(String group, CallContext context) {
        return submit(
                context,
                c -> {
                    connected(c);
                    return messaging.sync(c, group);
                });
    }

    public CompletionStage<Map<String, Object>> publish(
            String group,
            String id,
            Map<String, Object> data,
            String deliveryClass,
            CallContext context) {
        JsonNode frozen = Json.tree(data);
        return submit(
                context, config.durableBatch && "durable".equals(deliveryClass),
                c -> {
                    connected(c);
                    return map(messaging.publish(c, group, id, frozen, deliveryClass, null, null));
                });
    }

    public CompletionStage<Map<String, Object>> publishStream(
            String group,
            String id,
            String stream,
            String phase,
            Map<String, Object> data,
            CallContext context) {
        JsonNode frozen = Json.tree(data);
        return submit(
                context,
                c -> {
                    connected(c);
                    return map(messaging.publish(c, group, id, frozen, "transient", stream, phase));
                });
    }

    public CompletionStage<Map<String, Object>> retryPublish(String id, CallContext c) {
        return submit(c, config.durableBatch, ctx -> map(messaging.retryPublish(ctx, id)));
    }

    public CompletionStage<Map<String, Object>> getPublishState(
            String group, String id, CallContext c) {
        return submit(c, ctx -> map(messaging.publishState(ctx, group, id)));
    }

    public CompletionStage<Map<String, Object>> streamList(
            String group, String cursor, int limit, CallContext c) {
        return submit(c, ctx -> { connected(ctx); return map(messaging.streamList(ctx, group, cursor, limit)); });
    }

    public CompletionStage<Map<String, Object>> streamState(
            String group, String sender, String stream, CallContext c) {
        return submit(c, ctx -> { connected(ctx); return map(messaging.streamState(ctx, group, sender, stream)); });
    }

    public CompletionStage<Map<String, Object>> streamHistory(
            String group, String sender, String stream, String after, int max, CallContext c) {
        return submit(c, ctx -> {
            connected(ctx);
            JsonNode page = messaging.streamHistoryQuery(ctx, group, sender, stream, after, max);
            return map(page);
        });
    }

    /** Typed Node history binding. The older streamHistory raw-frame map remains available. */
    public CompletionStage<StreamHistoryPage> readStreamHistoryPage(String group, String sender,
            String stream, String after, int max, CallContext context) {
        return submit(context, ctx -> {
            connected(ctx);
            JsonNode raw = messaging.streamHistoryQuery(ctx, group, sender, stream, after, max);
            StreamHistoryPage page = new StreamHistoryPage();
            page.state = Json.convert(raw, StreamState.class);
            page.nextAfterSeq = raw.path("nextAfterSeq").asText("0");
            page.more = raw.path("more").asBoolean();
            for (JsonNode record : raw.path("records")) {
                StreamDeliveryPacket packet = Json.convert(streamEvent(record).path("packet"), StreamDeliveryPacket.class);
                packet.replayed = true;
                page.records.add(packet);
            }
            return page;
        });
    }

    /**
     * Required fields targetUserId and data; optional requestId, persist, allowHistoryPull,
     * timeoutMs, timeoutPolicy.
     */
    public CompletionStage<Map<String, Object>> relayRequest(
            Map<String, Object> options, CallContext context) {
        return relay(options, context, true, false);
    }

    public CompletionStage<Map<String, Object>> relaySend(
            Map<String, Object> options, CallContext context) {
        return relay(options, context, false, false);
    }

    private CompletionStage<Map<String, Object>> relay(
            Map<String, Object> options, CallContext context, boolean sync, boolean broadcast) {
        JsonNode frozen = Json.tree(options);
        return submit(
                context,
                c -> {
                    connected(c);
                    waitFor(c, messaging::relayConnected);
                    if (!frozen.isObject() || !frozen.has("data")) {
                        throw error("INVALID_ARGUMENT");
                    }
                    ObjectNode frame = messaging.relayFrame("request");
                    frame.put(
                                    "requestId",
                                    fallback(
                                            text(frozen, "requestId"),
                                            UUID.randomUUID().toString()))
                            .put("targetUserId", text(frozen, "targetUserId"))
                            .put("mode", sync ? "sync" : "async")
                            .put("persist", frozen.path("persist").asBoolean())
                            .put("allowHistoryPull", frozen.path("allowHistoryPull").asBoolean())
                            .put("issuedAt", System.currentTimeMillis())
                            .put("dedupEpoch", messaging.relayEpoch());
                    frame.set("data", frozen.get("data"));
                    if (sync) {
                        frame.put("timeoutMs", frozen.path("timeoutMs").asLong(30000))
                                .put(
                                        "timeoutPolicy",
                                        fallback(text(frozen, "timeoutPolicy"), "cancel"));
                    }
                    RelayCodec.data(
                            frame.get("data"),
                            config.sdk.getRelayMaxDataBytes(),
                            frame.path("persist").asBoolean());
                    RelayCodec.encode(frame);
                    String id = text(frame, "requestId");
                    java.util.function.Consumer<ObjectNode> freeze =
                            prepared ->
                                    store.transaction(
                                            c,
                                            tx -> {
                                                JsonNode old =
                                                        tx.get(
                                                                messaging.state().scope,
                                                                "relayOutbound/" + id);
                                                if (old != null && !Json.same(old, prepared))
                                                    throw error("REQUEST_CONFLICT");
                                                if (broadcast)
                                                    RecentBroadcasts.reserve(
                                                            tx,
                                                            messaging.state().scope,
                                                            id,
                                                            System.currentTimeMillis());
                                                tx.put(
                                                        messaging.state().scope,
                                                        "relayOutbound/" + id,
                                                        prepared);
                                                return null;
                                            });
                    return relayFrozen(c, frame, sync, freeze);
                });
    }

    private Map<String, Object> relayFrozen(CallContext ctx, ObjectNode frame, boolean sync) {
        return relayFrozen(ctx, frame, sync, null);
    }

    private Map<String, Object> relayFrozen(
            CallContext ctx,
            ObjectNode frame,
            boolean sync,
            java.util.function.Consumer<ObjectNode> freeze) {
        JsonNode result = messaging.relayPrepared(ctx, frame, freeze, sync ? "response" : "ack");
        if (!text(result, "requestId").equals(text(frame, "requestId"))
                || sync && !text(result, "senderUserId").equals(text(frame, "targetUserId"))) {
            throw new BusinessException("PROTOCOL_ERROR", "unknown");
        }
        if (sync) {
            response(result, false);
        }
        return map(result);
    }

    public CompletionStage<Map<String, Object>> relayRetry(String requestId, CallContext context) {
        return submit(
                context,
                c -> {
                    connected(c);
                    JsonNode old = store.get(messaging.state().scope, "relayOutbound/" + requestId);
                    if (old == null) {
                        throw error("NOT_FOUND");
                    }
                    return relayFrozen(
                            c, (ObjectNode) old.deepCopy(), text(old, "mode").equals("sync"));
                });
    }

    public CompletionStage<Map<String, Object>> relayCancel(String requestId, CallContext context) {
        return submit(
                context,
                c ->
                        map(
                                messaging.relayExchange(
                                        c,
                                        messaging
                                                .relayFrame("cancel")
                                                .put("frameId", UUID.randomUUID().toString())
                                                .put("requestId", requestId)
                                                .put("reason", "caller"),
                                        "cancel_ack")));
    }

    public CompletionStage<Map<String, Object>> relayGetRequest(
            String requestId, CallContext context) {
        return submit(
                context,
                c ->
                        map(
                                messaging.relayExchange(
                                        c,
                                        messaging
                                                .relayFrame("request_get")
                                                .put("frameId", UUID.randomUUID().toString())
                                                .put("requestId", requestId),
                                        "request_state")));
    }

    public CompletionStage<Map<String, Object>> relayGetHistory(
            String group, String cursor, int limit, CallContext context) {
        return submit(
                context,
                c ->
                        map(
                                messaging.relayExchange(
                                        c,
                                        messaging
                                                .relayFrame("history_get")
                                                .put("frameId", UUID.randomUUID().toString())
                                                .put("groupId", group)
                                                .put("cursor", cursor)
                                                .put("limit", limit),
                                        "history_page")));
    }

    public CompletionStage<Map<String, Object>> relayPresence(
            List<String> users, CallContext context) {
        JsonNode frozen = Json.tree(users);
        return submit(
                context,
                c -> {
                    ObjectNode frame =
                            messaging
                                    .relayFrame("presence_get")
                                    .put("frameId", UUID.randomUUID().toString());
                    frame.set("targetUserIds", frozen);
                    return map(messaging.relayExchange(c, frame, "presence_state"));
                });
    }

    public Subscription subscribeGroupSyncStates(Consumer<GroupSyncState> handler) {
        life.check();
        bounded(groupStateHandlers, handler);
        for (GroupSyncState group : messaging.groupStates()) {
            callback(() -> handler.accept(Json.convert(Json.tree(group), GroupSyncState.class)));
        }
        return () -> groupStateHandlers.remove(handler);
    }

    public String sessionId() {
        life.check();
        return fallback(messaging.groupSession(), "");
    }

    public static boolean isVirtualGroupId(String id) {
        return AgMessageCodec.group(id);
    }

    public static boolean isVirtualConversationId(String id) {
        return AgMessageCodec.conversation(id);
    }

    public Subscription onDurableMessage(MessageHandler handler) {
        return onDurable(handler);
    }

    public Subscription onTransientMessage(MessageHandler handler) {
        return onTransient(handler);
    }

    public Subscription onRelayError(Consumer<BusinessException> handler) {
        return onError(handler);
    }

    public Map<String, Object> initialSyncProgress() {
        life.check();
        return map(messaging.progress());
    }

    public Subscription onInitialSyncProgress(Consumer<Map<String, Object>> handler) {
        life.check();
        bounded(progressHandlers, handler);
        callback(() -> handler.accept(initialSyncProgress()));
        return () -> progressHandlers.remove(handler);
    }

    public CompletionStage<Map<String, Object>> listDirectoryPage(
            Map<String, Object> request, CallContext context) {
        return listDirectoryGroups(request, context);
    }

    public CompletionStage<Map<String, Object>> listDirectoryGroups(
            Map<String, Object> request, CallContext context) {
        ObjectNode frozen = (ObjectNode) Json.tree(request);
        return submit(
                context,
                c -> {
                    connected(c);
                    return map(messaging.listDirectoryPage(c, frozen));
                });
    }

    public CompletionStage<Map<String, Object>> getDirectoryGroups(
            List<String> ids, CallContext context) {
        List<String> frozen = new ArrayList<>(ids);
        return submit(
                context,
                c -> {
                    connected(c);
                    return map(messaging.getDirectoryGroups(c, frozen));
                });
    }

    public CompletionStage<Map<String, Object>> listDirectoryChanges(
            Map<String, Object> request, CallContext context) {
        return listGroupChanges(request, context);
    }

    public CompletionStage<Map<String, Object>> listGroupChanges(
            Map<String, Object> request, CallContext context) {
        ObjectNode frozen = (ObjectNode) Json.tree(request);
        return submit(
                context,
                c -> {
                    connected(c);
                    return map(messaging.listGroupChanges(c, frozen));
                });
    }

    public CompletionStage<Void> retryPendingDurableBatches(String group, CallContext context) {
        return submit(
                context,
                c -> {
                    connected(c);
                    messaging.retryPendingDurableBatches(group);
                    return null;
                });
    }

    public CompletionStage<Map<String, Object>> publishDurable(
            String group, String id, Map<String, Object> data, CallContext context) {
        return publish(group, id, data, "durable", context);
    }

    public CompletionStage<Map<String, Object>> publishTransient(
            String group, String id, Map<String, Object> data, CallContext context) {
        return publish(group, id, data, "transient", context);
    }

    public CompletionStage<Map<String, Object>> publishStreamTransient(
            String group,
            String id,
            String stream,
            String phase,
            Map<String, Object> data,
            CallContext context) {
        return publishStream(group, id, stream, phase, data, context);
    }

    public CompletionStage<Map<String, Object>> getHistory(
            String group, String after, int limit, CallContext context) {
        return submit(context, c -> map(messaging.history(c, group, after, limit)));
    }

    public CompletionStage<Map<String, Object>> loadDurableMessage(
            String group, String seq, CallContext context) {
        return submit(
                context,
                c -> {
                    JsonNode value = messaging.loadDurable(c, group, seq);
                    return value == null ? null : map(value);
                });
    }

    public CompletionStage<GroupSyncState> getGroupSyncState(String group, CallContext context) {
        return submit(
                context,
                c -> {
                    for (GroupSyncState state : messaging.groupStates()) {
                        if (state.groupId.equals(group)) {
                            return state;
                        }
                    }
                    throw error("NOT_FOUND");
                });
    }

    public CompletionStage<Void> waitForGroupDirectory(CallContext context) {
        return submit(context, c -> { connected(c); messaging.awaitDirectory(c); return null; });
    }

    public CompletionStage<List<Map<String, Object>>> listGroups(CallContext context) {
        return listGroups(true, context);
    }

    public CompletionStage<List<Map<String, Object>>> listGroups(boolean refresh, CallContext context) {
        return submit(context, c -> {
            connected(c);
            List<Map<String, Object>> rows = new ArrayList<>();
            for (JsonNode row : messaging.listGroups(c, refresh)) rows.add(map(row));
            return rows;
        });
    }

    /** Null denotes no visible group; ambiguous local conversation IDs fail with CONFLICT. */
    public CompletionStage<Map<String, Object>> getGroup(String groupId, String conversationId, CallContext context) {
        return submit(context, c -> {
            connected(c);
            JsonNode row = messaging.getGroup(c, groupId, conversationId);
            return row == null ? null : map(row);
        });
    }

    public CompletionStage<Map<String, Object>> getGroup(String groupId, CallContext context) {
        return getGroup(groupId, null, context);
    }

    public CompletionStage<Map<String, Object>> resolveConversationGroup(String conversationId,
            String controllerUserId, CallContext context) {
        return submit(context, c -> {
            connected(c);
            JsonNode row = messaging.resolveConversationGroup(c, conversationId, controllerUserId);
            if (row == null) throw error("NOT_VIRTUAL_GROUP_MEMBER");
            return map(row);
        });
    }

    public CompletionStage<Map<String, Object>> resolveConversationGroup(String conversationId, CallContext context) {
        return resolveConversationGroup(conversationId, null, context);
    }

    public CompletionStage<Map<String, Object>> readHistoryPage(String groupId, String afterSeq,
            int limit, CallContext context) {
        return submit(context, c -> { connected(c);
            return map(messaging.readHistoryPage(c, groupId, afterSeq, limit)); });
    }

    public CompletionStage<Map<String, Object>> readHistoryPage(String groupId, CallContext context) {
        return readHistoryPage(groupId, "0", 20, context);
    }

    public CompletionStage<Void> refreshGroupDirectory(CallContext context) {
        return submit(
                context,
                c -> {
                    connected(c);
                    messaging.awaitDirectory(c);
                    messaging.refreshDirectory(c);
                    return null;
                });
    }

    public CompletionStage<Void> sync(CallContext context) {
        return submit(
                context,
                c -> {
                    messaging.refreshDirectory(c);
                    for (GroupSyncState group : messaging.groupStates()) {
                        if (!group.state.equals("revoked")) {
                            messaging.sync(c, group.groupId);
                        }
                    }
                    return null;
                });
    }

    public CompletionStage<Map<String, Object>> relayBroadcastRequest(
            Map<String, Object> options, CallContext context) {
        if (config.role != AgMessageConfig.Role.MACHINE || options == null) {
            return failedArgument();
        }
        return relay(options, context, true, true);
    }

    private static <T> CompletionStage<T> failedArgument() {
        CompletableFuture<T> result = new CompletableFuture<>();
        result.completeExceptionally(error("INVALID_ARGUMENT"));
        return result;
    }

    public Subscription onRelayBroadcastResponse(Consumer<Map<String, Object>> handler) {
        life.check();
        bounded(broadcastHandlers, handler);
        return () -> broadcastHandlers.remove(handler);
    }

    private JsonNode queryPresence(CallContext context, List<String> ids) {
        if (config.role != AgMessageConfig.Role.HUMAN) {
            throw error("FORBIDDEN");
        }
        DeviceMonitor.valid(ids);
        connected(context);
        waitFor(context, messaging::relayConnected);
        ObjectNode frame =
                messaging.relayFrame("presence_get").put("frameId", UUID.randomUUID().toString());
        frame.set("targetUserIds", Json.tree(ids));
        return messaging.relayExchange(context, frame, "presence_state");
    }

    public CompletionStage<Map<String, Object>> getDevicePresence(
            String user, CallContext context) {
        return submit(
                context,
                c ->
                        map(
                                DeviceMonitor.checked(
                                                queryPresence(c, Collections.singletonList(user)),
                                                Collections.singletonList(user))
                                        .get(0)));
    }

    public CompletionStage<List<Map<String, Object>>> updateDevices(
            List<String> users, CallContext context) {
        if (users == null) {
            return failedArgument();
        }
        List<String> frozen = new ArrayList<>(users);
        return submit(
                context,
                c -> {
                    if (config.role != AgMessageConfig.Role.HUMAN) {
                        throw error("FORBIDDEN");
                    }
                    return devices.update(c, frozen);
                });
    }

    public Subscription onDevicePresence(Consumer<Map<String, Object>> handler) {
        life.check();
        if (config.role != AgMessageConfig.Role.HUMAN) {
            throw error("FORBIDDEN");
        }
        AutoCloseable subscription = devices.subscribe(handler);
        return () -> {
            try {
                subscription.close();
            } catch (Exception ignored) {
            }
        };
    }

    private void relayInbound(JsonNode frame) {
        String type = text(frame, "type");
        if (type.equals("response")) {
            response(frame, true);
            return;
        }
        if (type.equals("cancel")) {
            String delivery = text(frame, "deliveryId");
            InboundExecution entry = executing.get(delivery);
            if (entry != null) {
                entry.cancelled.set(true);
                CallContext context = entry.context;
                if (context != null) {
                    context.cancel();
                }
            } else {
                cancelResult(frame, messaging.controlGeneration(), "unknown");
            }
            return;
        }
        if (!type.equals("delivery")) {
            return;
        }
        ObjectNode identity = ((ObjectNode) frame).deepCopy();
        identity.remove(Arrays.asList("acceptedAt", "deadlineAt"));
        String hash = JsonValues.hash(identity);
        InboundExecution entry = new InboundExecution(hash);
        String delivery = text(frame, "deliveryId");
        InboundExecution prior = executing.putIfAbsent(delivery, entry);
        if (prior != null) {
            if (!prior.hash.equals(hash)) {
                report(error("PROTOCOL_ERROR"));
            }
            return;
        }

        int bytes = Json.bytes(frame).length;
        if (inboundBytes.addAndGet(bytes) > 2L * RelayCodec.MAX_FRAME_BYTES) {
            inboundBytes.addAndGet(-bytes);
            executing.remove(delivery, entry);
            report(error("BUSY"));
            return;
        }
        String session = messaging.relaySession();
        long generation = messaging.controlGeneration();
        try {
            inbound.execute(
                    () -> {
                        try {
                            handleDelivery(frame, session, generation, entry);
                        } finally {
                            inboundBytes.addAndGet(-bytes);
                            executing.remove(delivery, entry);
                        }
                    });
        } catch (RejectedExecutionException e) {
            inboundBytes.addAndGet(-bytes);
            executing.remove(delivery, entry);
            report(error("BUSY"));
        }
    }

    private void response(JsonNode frame, boolean notify) {
        JsonNode outbound =
                store.get(messaging.state().scope, "relayOutbound/" + text(frame, "requestId"));
        if (outbound == null) {
            return;
        }
        if (!text(outbound, "targetUserId").equals(text(frame, "senderUserId"))) {
            report(error("PROTOCOL_ERROR"));
            return;
        }
        long now = System.currentTimeMillis();
        lateSeen.entrySet().removeIf(e -> now - e.getValue() > TimeUnit.HOURS.toMillis(24));
        String identity =
                hash(
                        Json.tree(
                                Arrays.asList(
                                        text(frame, "requestId"),
                                        text(frame, "deliveryId"),
                                        text(frame, "senderUserId"))));
        if (lateSeen.containsKey(identity)) {
            return;
        }
        if (lateSeen.size() >= 4096) {
            report(error("OVERLOADED"));
            return;
        }
        if (lateSeen.putIfAbsent(identity, now) != null) {
            return;
        }
        boolean broadcast =
                RecentBroadcasts.contains(
                        store, messaging.state().scope, text(frame, "requestId"), now);
        if (!broadcast && !notify) {
            return;
        }
        for (Consumer<Map<String, Object>> handler :
                broadcast ? broadcastHandlers : lateResponses) {
            callback(() -> handler.accept(map(frame)));
        }
        return;
    }

    private void handleDelivery(
            JsonNode frame, String session, long generation, InboundExecution execution) {
        String delivery = text(frame, "deliveryId"),
                key =
                        Json.hash(
                                        (messaging.userId()
                                                        + "\0"
                                                        + text(frame, "senderUserId")
                                                        + "\0"
                                                        + delivery)
                                                .getBytes(StandardCharsets.UTF_8))
                                .substring(7);
        ObjectNode identity = ((ObjectNode) frame).deepCopy();
        identity.remove(Arrays.asList("acceptedAt", "deadlineAt"));
        String hash = JsonValues.hash(identity), claim = boot + ":" + UUID.randomUUID();
        RelayLedger ledger = new RelayLedger(store, messaging.state().scope);
        try (CallContext context = CallContext.withTimeout(Duration.ofSeconds(120))) {
            if (generation == 0
                    || generation != messaging.controlGeneration()
                    || !text(frame, "targetUserId").equals(messaging.userId())) {
                throw error("FORBIDDEN");
            }
            JsonNode prior =
                    ledger.claim(
                            context,
                            key,
                            hash,
                            session,
                            claim,
                            System.currentTimeMillis() + TimeUnit.HOURS.toMillis(24));
            if (!text(prior, "claimId").equals(claim)) {
                if (prior.path("completed").asBoolean()
                        && text(prior, "sessionId").equals(session)
                        && prior.path("response").isObject()
                        && generation == messaging.controlGeneration()) {
                    messaging.relaySendOnGeneration(
                            context, (ObjectNode) prior.path("response").deepCopy(), generation);
                } else if (!prior.path("completed").asBoolean()) {
                    report(error("REQUEST_STATE_LOST"));
                }
                return;
            }
            if (generation != messaging.controlGeneration() || life.isClosed()) {
                throw error("CONNECTION_LOST");
            }
            ObjectNode response =
                    messaging
                            .relayFrame("response")
                            .put("requestId", text(frame, "requestId"))
                            .put("deliveryId", delivery)
                            .put("groupId", text(frame, "groupId"))
                            .put("senderUserId", messaging.userId())
                            .put("persisted", frame.path("persist").asBoolean());
            execution.context = context;
            if (execution.cancelled.get()) {
                context.cancel();
            }
            ScheduledFuture<?> generationWatch =
                    timer.scheduleWithFixedDelay(
                            () -> {
                                if (life.isClosed()
                                        || generation != messaging.controlGeneration()) {
                                    context.cancel();
                                }
                            },
                            0,
                            25,
                            TimeUnit.MILLISECONDS);
            boolean sync = text(frame, "mode").equals("sync"), cancelled = false;
            try {
                if (generation != messaging.controlGeneration() || life.isClosed()) {
                    throw error("CONNECTION_LOST");
                }
                if (execution.cancelled.get()) {
                    throw error("CANCELLED");
                }
                if (sync) {
                    RequestHandler handler = requests.get();
                    if (handler == null) {
                        throw error("REMOTE_HANDLER_NOT_FOUND");
                    }
                    response.set("data", Json.tree(handler.handle(context, map(frame))));
                } else {
                    MessageHandler handler = relayMessages.get();
                    if (handler == null) {
                        throw error("REMOTE_HANDLER_NOT_FOUND");
                    }
                    handler.handle(context, map(frame));
                    response.putNull("data");
                }
                RelayCodec.data(
                        response.get("data"),
                        messaging.relayDataLimit(),
                        frame.path("persist").asBoolean());
                response.put("status", "completed");
            } catch (Throwable e) {
                cancelled = execution.cancelled.get() && context.isCancelled();
                response.put("status", "failed").putNull("data");
                String code =
                        e instanceof BusinessException
                                        && Arrays.asList(
                                                        "REMOTE_HANDLER_NOT_FOUND",
                                                        "CANCELLED",
                                                        "DATA_TOO_LARGE")
                                                .contains(((BusinessException) e).getCode())
                                ? ((BusinessException) e).getCode()
                                : "REMOTE_ERROR";
                response.set("error", object("code", code));
            } finally {
                execution.context = null;
                generationWatch.cancel(false);
            }
            if (generation != messaging.controlGeneration() || life.isClosed()) {
                throw error("CONNECTION_LOST");
            }
            RelayCodec.data(
                    response.get("data"),
                    messaging.relayDataLimit(),
                    frame.path("persist").asBoolean());
            RelayCodec.encode(response);
            try (CallContext cleanup = CallContext.withTimeout(Duration.ofSeconds(5))) {
                ledger.complete(
                        cleanup, key, claim, hash, sync && !cancelled ? response : Json.tree(null));
                ledger.prune(cleanup, System.currentTimeMillis(), 256);
            }
            if (generation == messaging.controlGeneration()) {
                try {
                    if (sync && !cancelled) {
                        responseWithAck(response, generation);
                    }
                    if (execution.cancelled.get()) {
                        cancelResult(frame, generation, cancelled ? "cancelled" : "too_late");
                    }
                    if (!sync && response.path("status").asText().equals("failed") && !cancelled) {
                        report(error(response.path("error").path("code").asText()));
                    }
                } finally {
                    release(delivery, generation);
                    if (messaging.relayServerOnce() && frame.has("requestFence")) {
                        try (CallContext cleanup = CallContext.withTimeout(Duration.ofSeconds(5))) {
                            ledger.forgetCompleted(cleanup, key, claim, hash);
                        }
                    }
                }
            }

        } catch (BusinessException e) {
            report(e);
        }
    }

    private void release(String delivery, long generation) {
        try (CallContext context = CallContext.withTimeout(Duration.ofSeconds(5))) {
            messaging.relaySendOnGeneration(
                    context,
                    messaging.relayFrame("delivery_release").put("deliveryId", delivery),
                    generation);
        } catch (BusinessException e) {
            report(e);
        }
    }

    private void responseWithAck(ObjectNode response, long generation) {
        BusinessException last = null;
        for (int attempt = 0; attempt < 3; attempt++) {
            try (CallContext context = CallContext.withTimeout(Duration.ofSeconds(2))) {
                messaging.relayOnGeneration(context, response, generation, "response_ack");
                return;
            } catch (BusinessException e) {
                last = e;
                if (life.isClosed() || generation != messaging.controlGeneration()) {
                    throw e;
                }
            }
        }
        if (last != null) {
            report(last);
        }
    }

    private void cancelResult(JsonNode frame, long generation, String state) {
        try (CallContext context = CallContext.withTimeout(Duration.ofSeconds(5))) {
            if (generation == 0) {
                return;
            }
            ObjectNode result =
                    messaging
                            .relayFrame("cancel_result")
                            .put("deliveryId", text(frame, "deliveryId"))
                            .put("cancelState", state);
            if (!text(frame, "requestId").isEmpty()) {
                result.put("requestId", text(frame, "requestId"));
            }
            messaging.relaySendOnGeneration(context, result, generation);
        } catch (BusinessException e) {
            report(e);
        }
    }

    @Override
    public void close() {
        life.close();
        durable.set(null);
        transientHandler.set(null);
        for (StreamObserver observer : streamObservers) observer.close();
        receivedHandlers.clear();
        coldHandlers.clear();
        statusHandlers.clear();
        requests.set(null);
        relayMessages.set(null);
        states.clear();
        errors.clear();
        lateResponses.clear();
        progressHandlers.clear();
        broadcastHandlers.clear();
        groupStateHandlers.clear();
    }
}
