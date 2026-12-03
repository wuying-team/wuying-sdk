package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;

import java.io.ByteArrayOutputStream;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;

/** Shared per-root live projections, bounded recovery and deterministic subscription cleanup. */
public final class LiveProcesses implements AutoCloseable {
    private final BusinessService service;
    private final Map<String, Root> roots = new HashMap<>();
    private final ThreadPoolExecutor recovery;
    private final Map<String, Chunk> chunks = new HashMap<>();
    private int chunkBytes;
    private boolean closed;
    private final Semaphore detailSlots = new Semaphore(128), detailGate = new Semaphore(4);

    public JsonNode detail(CallContext c, java.util.function.Supplier<JsonNode> read) {
        if (!detailSlots.tryAcquire()) throw error("OVERLOADED");
        boolean entered = false;
        try {
            while (!detailGate.tryAcquire()) {
                service.life.check(c);
                java.util.concurrent.locks.LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(5));
            }
            entered = true;
            return read.get();
        } finally {
            if (entered) detailGate.release();
            detailSlots.release();
        }
    }

    private static final class Chunk {
        long touched;
        String group, root, member;
        int count;
        String[] parts;
    }

    public LiveProcesses(BusinessService service) {
        this.service = service;
        recovery =
                new ThreadPoolExecutor(
                        4,
                        4,
                        0,
                        TimeUnit.SECONDS,
                        new ArrayBlockingQueue<>(128),
                        r -> {
                            Thread t = new Thread(r, "wuying-process-recovery");
                            t.setDaemon(true);
                            return t;
                        },
                        new ThreadPoolExecutor.AbortPolicy());
    }

    private final class Root implements AutoCloseable {
        final ConversationRef ref;
        final LiveProcessProjection projection;
        final CallContext context = CallContext.withTimeout(Duration.ofDays(36500));
        final Set<String> readVersions = new HashSet<>();
        final Map<String, Long> readAt = new HashMap<>();
        final Set<String> pending = new HashSet<>();
        final ArrayDeque<Long> budget = new ArrayDeque<>();
        final Map<String, String> members = new HashMap<>();
        String installation;
        int users;
        boolean stopped;
        Subscription raw, watch;

        Root(ConversationRef request) {
            ref = Json.convert(Json.tree(request), ConversationRef.class);
            projection = new LiveProcessProjection(ref.runtimeId, ref.conversationId);
        }

        void start() {
            raw = service.streams((group, packet) -> stream(group, packet));
            try {
                watch =
                        service.observe(
                                context,
                                c -> {
                                    Projector.View view = service.view(c, ref.runtimeId);
                                    return BusinessService.snapshot(view, view.projection);
                                },
                                new com.aliyun.wuying.sdk.model.SubscriptionListener<Projector.View>() {
                                    public void onSnapshot(Snapshot<Projector.View> value) {
                                        update(value.data);
                                    }

                                    public void onError(BusinessException error) {
                                        if (Arrays.asList(
                                                        "FORBIDDEN",
                                                        "NOT_FOUND",
                                                        "UNAUTHENTICATED",
                                                        "CLIENT_CLOSED")
                                                .contains(error.getCode())) projection.withdraw();
                                        else projection.gap();
                                        service.changed();
                                    }
                                });
            } catch (RuntimeException e) {
                raw.unsubscribe();
                throw e;
            }
        }

        synchronized void update(Projector.View view) {
            if (stopped) return;
            if (installation != null && !installation.equals(view.projection.generation)) {
                projection.reset();
                readVersions.clear();
                readAt.clear();
                members.clear();
            }
            installation = view.projection.generation;
            for (Projector.Entry entry : view.securityEntries)
                if (entry.source().equals("store")
                        && text(entry.row, "RootConversationID").equals(ref.conversationId))
                    projection.accept(entry.row, false);
            for (Projector.Entry entry : view.entries)
                if (!entry.source().equals("store")
                        && text(entry.row, "RootConversationID").equals(ref.conversationId))
                    projection.accept(entry.row, false);
            for (Message message : view.messages)
                if (message.conversationId.equals(ref.conversationId) && !message.turnId.isEmpty())
                    recover(message);
        }

        synchronized void recover(Message message) {
            String version = message.messageId + ":" + message.revision;
            if (stopped || readVersions.contains(version) || pending.contains(message.messageId))
                return;
            long now = System.currentTimeMillis();
            while (!budget.isEmpty() && now - budget.peek() > 60000) budget.remove();
            if (budget.size() >= 12 || now - readAt.getOrDefault(message.messageId, 0L) < 5000)
                return;
            if (readVersions.size() >= 4096) readVersions.clear();
            readVersions.add(version);
            pending.add(message.messageId);
            if (readAt.size() >= 2048) readAt.clear();
            readAt.put(message.messageId, now);
            budget.add(now);
            String generationAt = installation;
            try {
                recovery.execute(
                        () -> {
                            try (CallContext c = context.child(Duration.ofSeconds(30))) {
                                synchronized (Root.this) {
                                    if (stopped) return;
                                }
                                JsonNode value =
                                        service.queries.read(
                                                c,
                                                ref.runtimeId,
                                                "presentation",
                                                object(
                                                        "conversationId",
                                                        ref.conversationId,
                                                        "messageId",
                                                        message.messageId));
                                synchronized (Root.this) {
                                    if (!stopped && Objects.equals(generationAt, installation))
                                        projection.presentation(value);
                                }
                                service.changed();
                            } catch (BusinessException ignored) {
                            } finally {
                                synchronized (Root.this) {
                                    pending.remove(message.messageId);
                                }
                            }
                        });
            } catch (RejectedExecutionException e) {
                pending.remove(message.messageId);
                readVersions.remove(version);
            }
        }

        void stream(JsonNode group, JsonNode packet) {
            synchronized (this) {
                if (stopped) return;
            }
            if (!text(group, "conversationId").equals(ref.conversationId)
                    || !group.path("visible").asBoolean()) return;
            BusinessService.Target target = service.knownTarget(ref.runtimeId);
            if (target == null) {
                projection.gap();
                return;
            }
            if (!text(group, "controllerUserId").equals(target.machine)
                    || packet.has("senderUserId")
                            && !text(packet, "senderUserId").equals(target.machine)) return;
            String member = text(group, "membershipGeneration");
            synchronized (this) {
                if (members.size() >= 128 && !members.containsKey(text(group, "groupId"))) {
                    projection.gap();
                    return;
                }
                String prior = members.put(text(group, "groupId"), member);
                if (prior != null && !prior.equals(member)) {
                    projection.gap();
                    readVersions.clear();
                }
                if (text(packet, "type").equals("lifecycle")) {
                    if (text(packet, "event").equals("gap")
                            || text(packet, "state").equals("gap")) {
                        projection.gap();
                        readVersions.clear();
                        service.changed();
                    }
                    return;
                }
            }
            JsonNode data = packet.path("data");
            try {
                if (text(data, "type").equals(Replica.OUTBOX + ".chunk"))
                    data = assemble(group, data);
                if (data == null) return;
                if (!text(data, "machineId").equals(target.machine)
                        || !text(data, "rootConversationId").equals(ref.conversationId)) return;
                boolean accepted = false;
                if (text(data, "type").equals(Replica.OUTBOX)) {
                    projection.accept(data.path("row"), true);
                    accepted = true;
                } else if (text(data, "type").equals(Replica.OUTBOX + ".batch")) {
                    if (!data.path("rows").isArray() || data.path("rows").size() > 50)
                        throw error("PROTOCOL_ERROR");
                    for (JsonNode row : data.path("rows")) projection.accept(row, true);
                    accepted = true;
                }
                if (accepted) service.timer.schedule(service::changed, 50, TimeUnit.MILLISECONDS);
            } catch (RuntimeException ignored) {
                projection.gap();
                service.changed();
            }
        }

        public synchronized void close() {
            if (stopped) return;
            stopped = true;
            context.close();
            if (raw != null) raw.unsubscribe();
            if (watch != null) watch.unsubscribe();
            readAt.clear();
            readVersions.clear();
            members.clear();
        }
    }

    public Subscription observe(
            CallContext ctx,
            ConversationRef request,
            com.aliyun.wuying.sdk.model.SubscriptionListener<LiveProcessSnapshot> observer) {
        service.life.check(ctx);
        if (!service.config.isStreamingEnabled()) throw error("UNSUPPORTED");
        if (observer == null) throw error("INVALID_ARGUMENT");
        String key = hash(Json.tree(Arrays.asList(request.runtimeId, request.conversationId)));
        Root root;
        synchronized (this) {
            if (closed) throw error("CLIENT_CLOSED");
            root = roots.get(key);
            if (root == null) {
                if (roots.size() >= 4) throw error("OVERLOADED");
                root = new Root(request);
                roots.put(key, root);
                try {
                    root.start();
                } catch (RuntimeException e) {
                    roots.remove(key);
                    root.close();
                    throw e;
                }
            }
            root.users++;
        }
        Root selected = root;
        AtomicBoolean done = new AtomicBoolean();
        AtomicReference<Subscription> watch = new AtomicReference<>();
        AtomicReference<AutoCloseable> cancel = new AtomicReference<>();
        AtomicReference<ScheduledFuture<?>> deadline = new AtomicReference<>();
        Subscription subscription =
                () -> {
                    if (!done.compareAndSet(false, true)) return;
                    Subscription w = watch.get();
                    if (w != null) w.unsubscribe();
                    AutoCloseable registration = cancel.get();
                    if (registration != null)
                        try {
                            registration.close();
                        } catch (Exception ignored) {
                        }
                    ScheduledFuture<?> expiry = deadline.get();
                    if (expiry != null) expiry.cancel(false);
                    synchronized (LiveProcesses.this) {
                        if (--selected.users == 0) {
                            roots.remove(key, selected);
                            selected.close();
                        }
                    }
                };
        try {
            Subscription created =
                    service.observe(
                            ctx,
                            c -> {
                                service.controller(c, request.runtimeId);
                                LiveProcessSnapshot value = selected.projection.snapshot();
                                return BusinessService.snapshot(
                                        value,
                                        BusinessService.projection(
                                                "ready", "partial", key, value.revision));
                            },
                            observer);
            watch.set(created);
            if (done.get()) created.unsubscribe();
            AutoCloseable registration = ctx.onCancel(subscription::unsubscribe);
            cancel.set(registration);
            if (done.get())
                try {
                    registration.close();
                } catch (Exception ignored) {
                }
            ScheduledFuture<?> expiry =
                    service.timer.schedule(
                            subscription::unsubscribe, ctx.remainingNanos(), TimeUnit.NANOSECONDS);
            deadline.set(expiry);
            if (done.get()) expiry.cancel(false);
            return subscription;
        } catch (RuntimeException e) {
            subscription.unsubscribe();
            throw e;
        }
    }

    private synchronized JsonNode assemble(JsonNode group, JsonNode envelope) {
        long now = System.currentTimeMillis();
        for (Iterator<Map.Entry<String, Chunk>> it = chunks.entrySet().iterator(); it.hasNext(); ) {
            Chunk old = it.next().getValue();
            if (now - old.touched > 30000) {
                for (String part : old.parts) if (part != null) chunkBytes -= part.length();
                it.remove();
            }
        }
        int count = envelope.path("count").asInt(), index = envelope.path("index").asInt(-1);
        String sha = text(envelope, "sha256"),
                data = text(envelope, "data"),
                groupId = text(group, "groupId"),
                member = text(group, "membershipGeneration");
        if (count < 2
                || count > 64
                || index < 0
                || index >= count
                || !text(envelope, "encoding").equals("base64")
                || !sha.matches("[a-f0-9]{64}")
                || data.length() > 24576) throw error("PROTOCOL_ERROR");
        String key =
                hash(
                        object(
                                "group",
                                groupId,
                                "member",
                                member,
                                "id",
                                envelope.path("outboxId"),
                                "sha",
                                sha));
        Chunk chunk = chunks.get(key);
        if (chunk == null) {
            if (chunks.size() >= 16) throw error("OVERLOADED");
            chunk = new Chunk();
            chunk.count = count;
            chunk.parts = new String[count];
            chunk.group = groupId;
            chunk.root = text(envelope, "rootConversationId");
            chunk.member = member;
            chunks.put(key, chunk);
        }
        if (chunk.count != count || !chunk.root.equals(text(envelope, "rootConversationId")))
            throw error("PROTOCOL_ERROR");
        String prior = chunk.parts[index];
        if (prior != null && !prior.equals(data)) throw error("PROTOCOL_ERROR");
        if (prior == null) {
            if (chunkBytes + data.length() > 4 * 1024 * 1024) throw error("OVERLOADED");
            chunk.parts[index] = data;
            chunkBytes += data.length();
        }
        chunk.touched = now;
        for (String part : chunk.parts) if (part == null) return null;
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        for (String part : chunk.parts) {
            byte[] decoded = Base64.getDecoder().decode(part);
            if (!Base64.getEncoder().encodeToString(decoded).equals(part))
                throw error("PROTOCOL_ERROR");
            bytes.write(decoded, 0, decoded.length);
        }
        for (String part : chunk.parts) chunkBytes -= part.length();
        chunks.remove(key);
        byte[] payload = bytes.toByteArray();
        if (payload.length > 1000000 || !Json.hash(payload).substring(7).equals(sha))
            throw error("PROTOCOL_ERROR");
        JsonNode result = Json.parse(payload);
        if (!text(result, "type").equals(Replica.OUTBOX)
                || !text(result, "machineId").equals(text(envelope, "machineId"))
                || !text(result, "rootConversationId").equals(chunk.root)
                || !text(result.path("row"), "ID").equals(text(envelope, "outboxId")))
            throw error("PROTOCOL_ERROR");
        return result;
    }

    public synchronized void close() {
        closed = true;
        for (Root root : roots.values()) root.close();
        roots.clear();
        chunks.clear();
        chunkBytes = 0;
        recovery.shutdownNow();
    }
}
