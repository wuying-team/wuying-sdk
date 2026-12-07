package com.aliyun.wuying.sdk.internal.transport;

import static com.aliyun.wuying.sdk.internal.protocol.JsonValues.*;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.Lifetime;
import com.aliyun.wuying.sdk.internal.protocol.*;
import com.aliyun.wuying.sdk.internal.store.JsonStore;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.aliyun.wuying.sdk.internal.transport.DurableBatchOptions;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.*;

/**
 * Transactional, account/owner scoped ordered_v1 writer. Unknown batches retain exact membership.
 */
public final class OrderedDurableSender implements AutoCloseable {
    private static final int MAX_ITEMS = 32, MAX_BYTES = 192 * 1024;
    private static final String STALE = "DURABLE_WRITER_STALE";
    private final JsonStore db;
    private final String scope, owner = UUID.randomUUID().toString();
    private final Lifetime life;
    private final BooleanSupplier online;
    private final BiFunction<CallContext, JsonNode, JsonNode> call;
    private final Consumer<BusinessException> report;
    private final DurableBatchOptions options;
    private final ScheduledExecutorService scheduler;
    private final ExecutorService workers;
    private final Set<String> inflight = ConcurrentHashMap.newKeySet();
    private final Set<String> pausedGroups = ConcurrentHashMap.newKeySet();
    private final Set<String> reportedProtocol = ConcurrentHashMap.newKeySet();
    private final Map<String, Integer> enqueuing = new ConcurrentHashMap<>();
    private final Map<String, Integer> attempts = new ConcurrentHashMap<>();
    private final Map<String, Long> due = new ConcurrentHashMap<>();
    private final AtomicInteger activePublishers = new AtomicInteger();
    private volatile boolean closed, started;
    private volatile Claim claim;
    private volatile long claimRetryAt;
    private ScheduledFuture<?> wake, renewal;
    private long wakeAt = Long.MAX_VALUE;
    private int rotation;

    private static final class Claim {
        final long generation;

        Claim(long generation) {
            this.generation = generation;
        }
    }

    private static final class Enqueued {
        final int count;
        final JsonNode envelope;

        Enqueued(int count, JsonNode envelope) {
            this.count = count;
            this.envelope = envelope;
        }
    }

    private static final class Cancellation {
        final boolean notQueued;
        final JsonNode receipt;

        Cancellation(boolean notQueued, JsonNode receipt) {
            this.notQueued = notQueued;
            this.receipt = receipt;
        }
    }

    public OrderedDurableSender(
            JsonStore db,
            String scope,
            Lifetime life,
            BooleanSupplier online,
            BiFunction<CallContext, JsonNode, JsonNode> call,
            Consumer<BusinessException> report) {
        this(db, scope, life, online, call, report, DurableBatchOptions.builder().build());
    }

    public OrderedDurableSender(
            JsonStore db,
            String scope,
            Lifetime life,
            BooleanSupplier online,
            BiFunction<CallContext, JsonNode, JsonNode> call,
            Consumer<BusinessException> report,
            DurableBatchOptions options) {
        if (options == null) throw error("INVALID_ARGUMENT");
        this.db = db;
        this.scope = scope;
        this.life = life;
        this.online = online;
        this.call = call;
        this.report = report;
        this.options = options;
        scheduler =
                Executors.newSingleThreadScheduledExecutor(
                        r -> daemon(r, "wuying-batch-scheduler"));
        workers =
                Executors.newFixedThreadPool(
                        options.maxInFlightGroups, r -> daemon(r, "wuying-batch-writer"));
    }

    private static Thread daemon(Runnable r, String name) {
        Thread t = new Thread(r, name);
        t.setDaemon(true);
        return t;
    }

    public synchronized void start() {
        if (closed || started) return;
        // Clear the old connection's claim before becoming active. Late replies cannot use its
        // fence.
        claim = null;
        started = true;
        attempts.clear();
        due.clear();
        reportedProtocol.clear();
        claimRetryAt = 0;
        if (renewal == null) {
            long interval = Math.max(100, options.claimLeaseMs / 3);
            renewal =
                    scheduler.scheduleWithFixedDelay(
                            this::renew, interval, interval, TimeUnit.MILLISECONDS);
        }
        acquire();
        kick(0);
    }

    public synchronized void suspend() {
        started = false;
        due.clear();
        attempts.clear();
        if (wake != null) wake.cancel(false);
        wake = null;
        wakeAt = Long.MAX_VALUE;
        // Keep renewing the existing claim while disconnected, as the Node sender does.
    }

    private synchronized void acquire() {
        if (closed || !started || claim != null) return;
        try {
            Claim next =
                    db.transaction(
                            null,
                            tx -> {
                                long now = System.currentTimeMillis();
                                JsonNode lease = tx.get(scope, "lease");
                                if (lease != null
                                        && !text(lease, "owner").isEmpty()
                                        && !text(lease, "owner").equals(owner)
                                        && lease.path("until").asLong() > now)
                                    throw error("CONFLICT");
                                if (lease != null
                                        && (!lease.path("generation").isIntegralNumber()
                                                || !lease.path("generation").canConvertToLong()))
                                    throw error("INTERNAL");
                                long generation =
                                        lease == null ? 0 : lease.path("generation").asLong();
                                if (generation < 0 || generation >= 9007199254740991L)
                                    throw error("INTERNAL");
                                generation++;
                                tx.put(
                                        scope,
                                        "lease",
                                        object(
                                                "owner",
                                                owner,
                                                "generation",
                                                generation,
                                                "until",
                                                now + options.claimLeaseMs));
                                tx.removePrefix(scope, "paused/");
                                return new Claim(generation);
                            });
            claim = next;
            pausedGroups.clear();
            claimRetryAt = 0;
        } catch (BusinessException e) {
            if (claimRetryAt == 0 || !e.getCode().equals("CONFLICT")) report.accept(e);
            claimRetryAt =
                    System.currentTimeMillis()
                            + Math.max(250, Math.min(5000, options.claimLeaseMs / 2));
            kick(Math.max(0, claimRetryAt - System.currentTimeMillis()));
        }
    }

    /** Every mutation checks the captured generation and renews in the same transaction. */
    private void fence(JsonStore.Tx tx, Claim expected) {
        JsonNode lease = tx.get(scope, "lease");
        if (closed
                || expected == null
                || claim != expected
                || lease == null
                || !text(lease, "owner").equals(owner)
                || !lease.path("generation").isIntegralNumber()
                || !lease.path("generation").canConvertToLong()
                || lease.path("generation").asLong() != expected.generation) throw error(STALE);
        // An expired lease may be renewed only if no replacement has acquired a higher generation.
        tx.put(
                scope,
                "lease",
                object(
                        "owner",
                        owner,
                        "generation",
                        expected.generation,
                        "until",
                        System.currentTimeMillis() + options.claimLeaseMs));
    }

    private void renew() {
        Claim expected = claim;
        if (closed || expected == null) return;
        try {
            db.transaction(
                    null,
                    tx -> {
                        fence(tx, expected);
                        return null;
                    });
        } catch (BusinessException e) {
            if (e.getCode().equals(STALE)) loseClaim(expected);
            else report.accept(e);
        }
    }

    private synchronized void loseClaim(Claim expected) {
        if (claim != expected) return;
        claim = null;
        due.clear();
        report.accept(new BusinessException("PERSISTENCE_UNKNOWN", "unknown", true, null));
        claimRetryAt =
                System.currentTimeMillis()
                        + Math.max(250, Math.min(5000, options.claimLeaseMs / 2));
        kick(Math.max(0, claimRetryAt - System.currentTimeMillis()));
    }

    private boolean active(Claim expected) {
        return !closed && started && expected != null && claim == expected && online.getAsBoolean();
    }

    private static void id(String id) {
        if (id == null || !id.matches("[A-Za-z0-9._:-]{1,128}")) throw error("INVALID_ARGUMENT");
    }

    public JsonNode publish(CallContext context, String group, String id, JsonNode data) {
        activePublishers.incrementAndGet();
        try {
            return publishQueued(context, group, id, data);
        } finally {
            activePublishers.decrementAndGet();
        }
    }

    private JsonNode publishQueued(CallContext context, String group, String id, JsonNode data) {
        life.check(context);
        if (closed) throw error("CLIENT_CLOSED");
        if (!online.getAsBoolean()) throw error("UNSUPPORTED_VERSION");
        if (group == null || !group.matches("agv_[0-9a-f]{64}")) throw error("INVALID_ARGUMENT");
        id(id);
        final JsonNode frozenData = data == null ? null : data.deepCopy();
        AgMessageCodec.data(frozenData);
        final byte[] canonicalData = Json.canonical(frozenData);
        final String digest = Json.hash(canonicalData);
        Claim expected = claim;
        if (!active(expected)) throw error("CONFLICT");
        Enqueued queued;
        String queueIdentity;
        enqueuing.merge(group, 1, Integer::sum);
        try {
            try {
                queued =
                        db.transaction(
                                context,
                                tx -> {
                                    fence(tx, expected);
                                    if (!active(expected)) throw error(STALE);
                                    JsonNode old = tx.get(scope, "message/" + id);
                                    if (old != null) {
                                        if (!text(old, "groupId").equals(group)
                                                || !text(old, "hash").equals(digest))
                                            throw error("MESSAGE_CONFLICT");
                                        if (!old.has("receipt") && !old.has("queueIdentity")) {
                                            String key = text(old, "queueKey");
                                            if (key.isEmpty() || tx.get(scope, key) == null)
                                                throw error("INTERNAL");
                                            // Additive local CAS identity for queues created by
                                            // older SDKs.
                                            ((ObjectNode) old).put("queueIdentity", key);
                                            tx.put(scope, "message/" + id, old);
                                        }
                                        return new Enqueued(-1, old);
                                    }
                                    Map<String, JsonNode> queueRows = tx.scan(scope, "queue/");
                                    Set<String> groups = new HashSet<>();
                                    long bytes = canonicalData.length;
                                    int count = 1;
                                    for (JsonNode row : queueRows.values()) {
                                        String queuedGroup = text(row, "groupId");
                                        groups.add(queuedGroup);
                                        if (queuedGroup.equals(group)) count++;
                                        bytes += row.path("bytes").asLong();
                                    }
                                    if (queueRows.size() >= options.maxQueuedItems
                                            || bytes > options.maxQueuedBytes
                                            || !groups.contains(group)
                                                    && groups.size() >= options.maxGroups)
                                        throw error("OVERLOADED");
                                    JsonNode oldSeq = tx.get(scope, "next");
                                    long seq = oldSeq == null ? 1 : oldSeq.asLong();
                                    if (seq <= 0 || seq > 9007199254740991L)
                                        throw error("OVERLOADED");
                                    String key =
                                            "queue/"
                                                    + group
                                                    + "/"
                                                    + String.format(Locale.ROOT, "%020d", seq);
                                    ObjectNode envelope =
                                            object(
                                                    "groupId",
                                                    group,
                                                    "clientMessageId",
                                                    id,
                                                    "data",
                                                    frozenData,
                                                    "hash",
                                                    digest,
                                                    "queueKey",
                                                    key,
                                                    "queueIdentity",
                                                    key,
                                                    "bytes",
                                                    canonicalData.length);
                                    tx.put(scope, "message/" + id, envelope);
                                    tx.put(scope, key, envelope);
                                    tx.put(scope, "next", Json.tree(seq + 1));
                                    return new Enqueued(count, envelope);
                                });
            } catch (BusinessException e) {
                if (e.getCode().equals(STALE)) {
                    loseClaim(expected);
                    throw error("CONFLICT");
                }
                throw e;
            }
            if (queued.envelope.has("receipt")) return queued.envelope.get("receipt").deepCopy();
            queueIdentity = text(queued.envelope, "queueIdentity");
            // Do not schedule a newly committed message when its caller already cancelled.
            // The enqueue barrier keeps a concurrent pump from freezing it before this decision.
            try {
                context.check(false);
            } catch (BusinessException e) {
                return cancelQueued(expected, group, id, queueIdentity, cancellationCode(context));
            }
            if (queued.count >= options.maxItems) scheduleGroup(group, 0);
            else if (queued.count >= 0 || !due.containsKey(group))
                scheduleGroup(group, activePublishers.get() > 1 ? options.waitMs : 0);
        } finally {
            enqueuing.computeIfPresent(group, (key, count) -> count == 1 ? null : count - 1);
            kick(0);
        }
        for (; ; ) {
            life.check();
            JsonNode envelope = db.get(scope, "message/" + id);
            if (envelope == null || !text(envelope, "queueIdentity").equals(queueIdentity))
                return cancelQueued(expected, group, id, queueIdentity, "CONFLICT");
            if (envelope != null && envelope.has("receipt"))
                return envelope.get("receipt").deepCopy();
            if (closed) throw new BusinessException("CLIENT_CLOSED", "unknown");
            if (claim != expected
                    || pausedGroups.contains(group)
                    || db.get(scope, "paused/" + group) != null)
                throw new BusinessException("PERSISTENCE_UNKNOWN", "unknown", true, id);
            try {
                life.check(context);
            } catch (BusinessException e) {
                return cancelQueued(expected, group, id, queueIdentity, cancellationCode(context));
            }
            java.util.concurrent.locks.LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(1));
        }
    }

    private static String cancellationCode(CallContext context) {
        return context.remainingNanos() == 0 ? "TIMEOUT" : "CANCELLED";
    }

    /** A frozen member is never removed. Deletion and freeze compete in one owner transaction. */
    private JsonNode cancelQueued(
            Claim expected, String group, String id, String queueIdentity, String code) {
        final Cancellation result;
        try {
            result =
                    db.transaction(
                            null,
                            tx -> {
                                fence(tx, expected);
                                JsonNode envelope = tx.get(scope, "message/" + id);
                                if (envelope == null) return new Cancellation(true, null);
                                if (!text(envelope, "queueIdentity").equals(queueIdentity))
                                    return new Cancellation(true, null);
                                if (envelope.has("receipt"))
                                    return new Cancellation(
                                            false, envelope.get("receipt").deepCopy());
                                JsonNode batch = tx.get(scope, "batch/" + group);
                                if (batch != null) {
                                    validateRequest(batch);
                                    for (JsonNode item : batch.path("items"))
                                        if (id.equals(text(item, "clientMessageId")))
                                            return new Cancellation(false, null);
                                }
                                String key = text(envelope, "queueKey");
                                JsonNode index = tx.get(scope, key);
                                if (key.isEmpty()
                                        || !key.equals(queueIdentity)
                                        || index == null
                                        || !text(envelope, "groupId").equals(group)
                                        || !text(index, "clientMessageId").equals(id)
                                        || !text(index, "groupId").equals(group)
                                        || !text(index, "hash").equals(text(envelope, "hash")))
                                    return new Cancellation(false, null);
                                tx.remove(scope, key);
                                tx.remove(scope, "message/" + id);
                                // Capacity is derived from the transactional queue index. The next
                                // sequence is
                                // intentionally retained, so cancelling and reusing an ID never
                                // reuses its CAS key.
                                return new Cancellation(true, null);
                            });
        } catch (BusinessException e) {
            if (e.getCode().equals(STALE)) loseClaim(expected);
            else report.accept(e);
            throw new BusinessException("PERSISTENCE_UNKNOWN", "unknown", true, id);
        }
        kick(0);
        if (result.receipt != null) return result.receipt;
        if (result.notQueued) throw new BusinessException(code, "not_started");
        throw new BusinessException("PERSISTENCE_UNKNOWN", "unknown", true, id);
    }

    public JsonNode state(String group, String id) {
        id(id);
        JsonNode row = db.get(scope, "message/" + id);
        if (row == null)
            return object(
                    "groupId",
                    group,
                    "clientMessageId",
                    id,
                    "state",
                    "not_accepted",
                    "persisted",
                    false);
        if (group != null && !group.isEmpty() && !group.equals(text(row, "groupId")))
            throw error("MESSAGE_CONFLICT");
        if (row.has("receipt")) return row.get("receipt").deepCopy();
        return object(
                "groupId",
                row.path("groupId"),
                "clientMessageId",
                id,
                "state",
                "unknown",
                "persisted",
                false);
    }

    /** Read the existing batch owner's envelope inside the caller's Inbox transaction. */
    public boolean matchesLocalEnvelope(JsonStore.Tx tx, String group, String id, JsonNode data) {
        if (group == null || id == null || id.isEmpty() || data == null) return false;
        JsonNode envelope = tx.get(scope, "message/" + id);
        return envelope != null
                && text(envelope, "groupId").equals(group)
                && text(envelope, "clientMessageId").equals(id)
                && text(envelope, "hash").equals(Json.hash(Json.canonical(data)))
                && Json.same(envelope.path("data"), data);
    }

    public JsonNode retry(CallContext context, String id) {
        JsonNode row = db.get(scope, "message/" + id);
        if (row == null) throw error("NOT_FOUND");
        retryPending(text(row, "groupId"));
        return publish(context, text(row, "groupId"), id, row.path("data"));
    }

    public void retryPending(String group) {
        if (closed) throw error("CLIENT_CLOSED");
        if (!started) throw error("CONNECTION_LOST");
        if (claim == null) acquire();
        Claim expected = claim;
        if (expected == null) throw error("CONFLICT");
        try {
            db.transaction(
                    null,
                    tx -> {
                        fence(tx, expected);
                        if (group == null || group.isEmpty()) tx.removePrefix(scope, "paused/");
                        else tx.remove(scope, "paused/" + group);
                        return null;
                    });
        } catch (BusinessException e) {
            if (e.getCode().equals(STALE)) {
                loseClaim(expected);
                throw error("CONFLICT");
            }
            throw e;
        }
        attempts.clear();
        due.clear();
        reportedProtocol.clear();
        if (group == null || group.isEmpty()) pausedGroups.clear();
        else pausedGroups.remove(group);
        kick(0);
    }

    private void scheduleGroup(String group, long delay) {
        long when = System.currentTimeMillis() + delay;
        due.merge(group, when, Math::min);
        kick(Math.max(0, due.get(group) - System.currentTimeMillis()));
    }

    private synchronized void kick(long delay) {
        if (closed || !started) return;
        long when = System.currentTimeMillis() + delay;
        if (wake != null && !wake.isDone() && wakeAt <= when) return;
        if (wake != null) wake.cancel(false);
        wakeAt = when;
        try {
            wake =
                    scheduler.schedule(
                            () -> {
                                synchronized (this) {
                                    wake = null;
                                    wakeAt = Long.MAX_VALUE;
                                }
                                pump();
                            },
                            delay,
                            TimeUnit.MILLISECONDS);
        } catch (RejectedExecutionException ignored) {
        }
    }

    private void pump() {
        if (closed || !started || !online.getAsBoolean()) return;
        if (claim == null) {
            if (System.currentTimeMillis() < claimRetryAt) {
                kick(claimRetryAt - System.currentTimeMillis());
                return;
            }
            acquire();
        }
        Claim expected = claim;
        if (!active(expected)) return;
        try {
            List<String> queued = new ArrayList<>();
            for (JsonNode row : db.scan(scope, "queue/").values()) {
                String group = text(row, "groupId");
                if (!queued.contains(group)) queued.add(group);
            }
            if (!queued.isEmpty()) Collections.rotate(queued, -(rotation++ % queued.size()));
            Set<String> ordered = new LinkedHashSet<>();
            for (JsonNode batch : db.scan(scope, "batch/").values())
                ordered.add(text(batch, "groupId"));
            ordered.addAll(queued);
            long next = Long.MAX_VALUE;
            for (String group : ordered) {
                if (!active(expected) || inflight.size() >= options.maxInFlightGroups) break;
                // A publish registers its short window after the enqueue transaction commits.
                if (inflight.contains(group)
                        || enqueuing.containsKey(group)
                        || pausedGroups.contains(group)
                        || db.get(scope, "paused/" + group) != null) continue;
                long when = due.getOrDefault(group, 0L);
                if (when > System.currentTimeMillis()) {
                    next = Math.min(next, when);
                    continue;
                }
                due.remove(group);
                if (!inflight.add(group)) continue;
                workers.execute(
                        () -> {
                            try {
                                send(group, expected);
                            } finally {
                                inflight.remove(group);
                                kick(0);
                            }
                        });
            }
            if (next != Long.MAX_VALUE) kick(Math.max(0, next - System.currentTimeMillis()));
        } catch (BusinessException e) {
            report.accept(e);
        } catch (RejectedExecutionException ignored) {
        }
    }

    private JsonNode freeze(String group, Claim expected) {
        return db.transaction(
                null,
                tx -> {
                    fence(tx, expected);
                    if (!active(expected)) throw error(STALE);
                    JsonNode frozen = tx.get(scope, "batch/" + group);
                    if (frozen != null) {
                        validateRequest(frozen);
                        return frozen;
                    }
                    ArrayNode items = Json.array();
                    String batchId = UUID.randomUUID().toString();
                    for (JsonNode envelope : tx.scan(scope, "queue/" + group + "/").values()) {
                        items.add(
                                object(
                                        "clientMessageId",
                                        envelope.path("clientMessageId"),
                                        "data",
                                        envelope.path("data")));
                        if (Json.canonical(request(batchId, group, items)).length
                                > options.maxRequestBytes) {
                            items.remove(items.size() - 1);
                            break;
                        }
                        if (items.size() == options.maxItems) break;
                    }
                    if (items.size() == 0) {
                        if (tx.scan(scope, "queue/" + group + "/").isEmpty()) return null;
                        throw error("DATA_TOO_LARGE");
                    }
                    ObjectNode result = request(batchId, group, items);
                    tx.put(scope, "batch/" + group, result);
                    return result;
                });
    }

    private void send(String group, Claim expected) {
        JsonNode request;
        try {
            request = freeze(group, expected);
        } catch (BusinessException e) {
            if (e.getCode().equals(STALE)) loseClaim(expected);
            else if (active(expected)) pause(group, expected, e);
            return;
        }
        if (request == null || !active(expected)) return;
        // A tighter restart budget cannot split or replace an uncertain frozen batch.
        if (Json.canonical(request).length > options.maxRequestBytes) {
            pause(group, expected, error("DATA_TOO_LARGE"));
            return;
        }
        try (CallContext context = CallContext.withTimeout(Duration.ofSeconds(15))) {
            db.transaction(
                    null,
                    tx -> {
                        fence(tx, expected);
                        return null;
                    });
            if (!active(expected)) return;
            JsonNode result = call.apply(context, request.deepCopy());
            if (!active(expected)) return;
            final JsonNode receipts;
            try {
                receipts = receipt(request, result);
            } catch (BusinessException e) {
                if (reportedProtocol.add(text(request, "batchId"))) report.accept(e);
                retryLater(group, expected, e);
                return;
            }
            db.transaction(
                    context,
                    tx -> {
                        fence(tx, expected);
                        if (!active(expected)) throw error(STALE);
                        JsonNode frozen = tx.get(scope, "batch/" + group);
                        if (frozen == null || !Json.same(frozen, request)) throw error("CONFLICT");
                        for (int i = 0; i < request.path("items").size(); i++) {
                            JsonNode item = request.path("items").get(i);
                            String id = text(item, "clientMessageId");
                            JsonNode row = tx.get(scope, "message/" + id);
                            if (row == null
                                    || !text(row, "groupId").equals(group)
                                    || !Json.same(row.path("data"), item.path("data"))
                                    || !row.has("queueKey")
                                    || tx.get(scope, text(row, "queueKey")) == null)
                                throw error("CONFLICT");
                            ObjectNode envelope = (ObjectNode) row;
                            tx.remove(scope, text(envelope, "queueKey"));
                            envelope.remove("queueKey");
                            envelope.set("receipt", receipts.get(i));
                            tx.put(scope, "message/" + id, envelope);
                        }
                        tx.remove(scope, "batch/" + group);
                        return null;
                    });
            if (active(expected)) {
                attempts.remove(group);
                due.remove(group);
            }
        } catch (BusinessException e) {
            if (e.getCode().equals(STALE)) loseClaim(expected);
            else if (active(expected)) {
                if (Arrays.asList(
                                "INVALID_ARGUMENT",
                                "DATA_TOO_LARGE",
                                "MESSAGE_CONFLICT",
                                "STALE_MEMBER_REVISION",
                                "NOT_FOUND",
                                "CONFLICT",
                                "UNSUPPORTED_VERSION",
                                "UNAUTHORIZED",
                                "NOT_VIRTUAL_GROUP_MEMBER",
                                "VIRTUAL_GROUP_CLOSED")
                        .contains(e.getCode())) pause(group, expected, e);
                else retryLater(group, expected, e);
            }
        } catch (RuntimeException e) {
            if (active(expected)) retryLater(group, expected, error("INTERNAL"));
        }
    }

    private void retryLater(String group, Claim expected, BusinessException cause) {
        if (!active(expected)) return;
        int count = attempts.merge(group, 1, Integer::sum);
        if (count > options.maxRetriesPerConnection) {
            pause(group, expected, cause);
            return;
        }
        long base =
                Math.min(
                        options.retryMaxBackoffMs,
                        (long) options.retryInitialBackoffMs << Math.min(count - 1, 20));
        long jitter = ThreadLocalRandom.current().nextLong(Math.min(base, 200));
        scheduleGroup(group, base + jitter);
    }

    private void pause(String group, Claim expected, BusinessException cause) {
        if (!active(expected)) return;
        try {
            db.transaction(
                    null,
                    tx -> {
                        fence(tx, expected);
                        if (!active(expected)) throw error(STALE);
                        tx.put(scope, "paused/" + group, Json.tree(cause.getCode()));
                        return null;
                    });
            if (claim == expected) {
                pausedGroups.add(group);
                report.accept(new BusinessException("PERSISTENCE_UNKNOWN", "unknown", true, null));
            }
        } catch (BusinessException e) {
            if (e.getCode().equals(STALE)) loseClaim(expected);
            else {
                if (claim == expected) pausedGroups.add(group);
                report.accept(e);
            }
        }
    }

    public static ObjectNode request(String batch, String group, JsonNode items) {
        ObjectNode payload =
                object("version", 1, "batchId", batch, "groupId", group, "items", items.deepCopy());
        payload.put("batchHash", Json.hash(Json.canonical(payload)));
        return payload;
    }

    public static void validateRequest(JsonNode request) {
        if (request.size() != 5
                || request.path("version").asInt() != 1
                || !text(request, "groupId").matches("agv_[0-9a-f]{64}")
                || !request.path("items").isArray()
                || request.path("items").size() < 1
                || request.path("items").size() > MAX_ITEMS) throw error("PROTOCOL_ERROR");
        id(text(request, "batchId"));
        Set<String> ids = new HashSet<>();
        for (JsonNode item : request.path("items")) {
            id(text(item, "clientMessageId"));
            if (item.size() != 2 || !ids.add(text(item, "clientMessageId")))
                throw error("PROTOCOL_ERROR");
            AgMessageCodec.data(item.get("data"));
        }
        if (!Json.same(
                        request,
                        request(
                                text(request, "batchId"),
                                text(request, "groupId"),
                                request.get("items")))
                || Json.canonical(request).length > MAX_BYTES) throw error("PROTOCOL_ERROR");
    }

    public static JsonNode receipt(JsonNode request, JsonNode result) {
        validateRequest(request);
        if (!result.isObject()
                || result.size() != 6
                || result.path("version").asInt() != 1
                || !text(result, "state").equals("accepted")
                || !result.path("items").isArray()
                || result.path("items").size() != request.path("items").size())
            throw error("PROTOCOL_ERROR");
        for (String key : new String[] {"batchId", "groupId", "batchHash"})
            if (!text(result, key).equals(text(request, key))) throw error("PROTOCOL_ERROR");
        ArrayNode out = Json.array();
        Set<String> serverIds = new HashSet<>();
        for (int i = 0; i < result.path("items").size(); i++) {
            JsonNode row = result.path("items").get(i);
            String server = text(row, "serverMessageId"), id = text(row, "clientMessageId");
            id(server);
            if (row.size() != 2
                    || !serverIds.add(server)
                    || !id.equals(text(request.path("items").get(i), "clientMessageId")))
                throw error("PROTOCOL_ERROR");
            out.add(
                    object(
                            "groupId",
                            request.path("groupId"),
                            "conversationId",
                            AgMessageCodec.conversationFor(text(request, "groupId")),
                            "clientMessageId",
                            id,
                            "serverMessageId",
                            server,
                            "deliveryClass",
                            "durable",
                            "seq",
                            null,
                            "persisted",
                            false,
                            "state",
                            "accepted"));
        }
        return out;
    }

    @Override
    public synchronized void close() {
        if (closed) return;
        closed = true;
        started = false;
        Claim expected = claim;
        claim = null;
        scheduler.shutdownNow();
        workers.shutdownNow();
        if (expected == null) return;
        try {
            db.transaction(
                    null,
                    tx -> {
                        JsonNode lease = tx.get(scope, "lease");
                        if (lease != null
                                && text(lease, "owner").equals(owner)
                                && lease.path("generation").asLong() == expected.generation)
                            tx.put(
                                    scope,
                                    "lease",
                                    object(
                                            "owner",
                                            "",
                                            "generation",
                                            expected.generation,
                                            "until",
                                            0));
                        return null;
                    });
        } catch (BusinessException ignored) {
        }
    }
}
