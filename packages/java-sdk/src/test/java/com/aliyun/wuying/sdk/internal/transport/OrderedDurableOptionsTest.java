package com.aliyun.wuying.sdk.internal.transport;

import static com.aliyun.wuying.sdk.internal.protocol.JsonValues.*;
import static com.aliyun.wuying.sdk.internal.transport.OrderedDurableSenderTest.*;

import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.Lifetime;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.internal.store.Database;
import com.aliyun.wuying.sdk.internal.store.JsonStore;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.aliyun.wuying.sdk.internal.transport.DurableBatchOptions;
import com.fasterxml.jackson.databind.JsonNode;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.nio.file.Path;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import java.util.function.*;

class OrderedDurableOptionsTest {
    @TempDir Path temp;
    private static final String GROUP = "agv_" + String.join("", Collections.nCopies(64, "a"));
    private static final String OTHER = "agv_" + String.join("", Collections.nCopies(64, "b"));
    private static final JsonNode DATA = object("type", "event", "body", "hello");

    private OrderedDurableSender sender(
            JsonStore db,
            Lifetime life,
            DurableBatchOptions options,
            BiFunction<CallContext, JsonNode, JsonNode> call) {
        return new OrderedDurableSender(db, "owner", life, () -> true, call, e -> {}, options);
    }

    private static void seed(JsonStore db, String group, String id, long seq, JsonNode data) {
        String key = "queue/" + group + "/" + String.format(Locale.ROOT, "%020d", seq);
        JsonNode row =
                object(
                        "groupId",
                        group,
                        "clientMessageId",
                        id,
                        "data",
                        data,
                        "hash",
                        Json.hash(Json.canonical(data)),
                        "queueKey",
                        key,
                        "bytes",
                        Json.canonical(data).length);
        db.transaction(
                null,
                tx -> {
                    tx.put("owner", "message/" + id, row);
                    tx.put("owner", key, row);
                    tx.put("owner", "next", Json.tree(seq + 1));
                    return null;
                });
    }

    @ParameterizedTest
    @ValueSource(strings = {"items", "bytes"})
    void prefixFreezingUsesConfiguredItemsAndFullCanonicalRequestBudget(String boundary)
            throws Exception {
        List<JsonNode> requests = new CopyOnWriteArrayList<>();
        int oneBytes =
                Json.canonical(
                                OrderedDurableSender.request(
                                        "00000000-0000-0000-0000-000000000000",
                                        GROUP,
                                        Json.array()
                                                .add(
                                                        object(
                                                                "clientMessageId",
                                                                "one",
                                                                "data",
                                                                DATA))))
                        .length;
        DurableBatchOptions options =
                boundary.equals("items")
                        ? DurableBatchOptions.builder().maxItems(1).build()
                        : DurableBatchOptions.builder().maxRequestBytes(oneBytes).build();
        try (Database db = new Database(temp.resolve(boundary + ".db"));
                Lifetime life = new Lifetime();
                OrderedDurableSender sender =
                        sender(
                                db,
                                life,
                                options,
                                (c, r) -> {
                                    requests.add(r.deepCopy());
                                    return accepted(r);
                                })) {
            seed(db, GROUP, "one", 1, DATA);
            seed(db, GROUP, "two", 2, DATA);
            sender.start();
            await(() -> requests.size() == 2 && db.scan("owner", "queue/").isEmpty());
            assertEquals("one", text(requests.get(0).path("items").get(0), "clientMessageId"));
            assertEquals("two", text(requests.get(1).path("items").get(0), "clientMessageId"));
            for (JsonNode request : requests) assertEquals(1, request.path("items").size());
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"items", "bytes", "groups"})
    void capacityLimitsIncludeFrozenBatchesAndReleaseOnlyWithAtomicReceipt(String boundary)
            throws Exception {
        DurableBatchOptions.Builder builder = DurableBatchOptions.builder();
        if (boundary.equals("items")) builder.maxQueuedItems(1);
        if (boundary.equals("bytes")) builder.maxQueuedBytes(Json.canonical(DATA).length);
        if (boundary.equals("groups")) builder.maxGroups(1);
        CountDownLatch entered = new CountDownLatch(1), release = new CountDownLatch(1);
        ExecutorService caller = Executors.newSingleThreadExecutor();
        try (Database db = new Database(temp.resolve(boundary + ".db"));
                Lifetime life = new Lifetime();
                OrderedDurableSender sender =
                        sender(
                                db,
                                life,
                                builder.build(),
                                (c, r) -> {
                                    entered.countDown();
                                    block(release);
                                    return accepted(r);
                                });
                CallContext ctx = CallContext.withTimeout(Duration.ofSeconds(3))) {
            sender.start();
            Future<JsonNode> first = caller.submit(() -> sender.publish(ctx, GROUP, "one", DATA));
            assertTrue(entered.await(2, TimeUnit.SECONDS));
            String nextGroup = boundary.equals("groups") ? OTHER : GROUP;
            assertEquals(
                    "OVERLOADED",
                    assertThrows(
                                    BusinessException.class,
                                    () -> sender.publish(ctx, nextGroup, "two", DATA))
                            .getCode());
            assertEquals(1, db.scan("owner", "queue/").size());
            assertNull(db.get("owner", "message/two"));
            release.countDown();
            assertEquals("accepted", text(first.get(2, TimeUnit.SECONDS), "state"));
            assertEquals("accepted", text(sender.publish(ctx, nextGroup, "two", DATA), "state"));
            assertTrue(db.scan("owner", "queue/").isEmpty());
        } finally {
            release.countDown();
            caller.shutdownNow();
        }
    }

    @ParameterizedTest
    @ValueSource(ints = {1, 2})
    void crossGroupParallelismUsesConfiguredSlots(int slots) throws Exception {
        CountDownLatch entered = new CountDownLatch(slots), release = new CountDownLatch(1);
        AtomicInteger active = new AtomicInteger(),
                maximum = new AtomicInteger(),
                calls = new AtomicInteger();
        try (Database db = new Database(temp.resolve("parallel.db"));
                Lifetime life = new Lifetime();
                OrderedDurableSender sender =
                        sender(
                                db,
                                life,
                                DurableBatchOptions.builder().maxInFlightGroups(slots).build(),
                                (c, r) -> {
                                    calls.incrementAndGet();
                                    maximum.accumulateAndGet(active.incrementAndGet(), Math::max);
                                    entered.countDown();
                                    block(release);
                                    active.decrementAndGet();
                                    return accepted(r);
                                })) {
            seed(db, GROUP, "one", 1, DATA);
            seed(db, OTHER, "two", 2, DATA);
            sender.start();
            assertTrue(entered.await(2, TimeUnit.SECONDS));
            assertEquals(slots, calls.get());
            release.countDown();
            await(() -> db.scan("owner", "queue/").isEmpty());
            assertEquals(slots, maximum.get());
            assertEquals(2, calls.get());
        } finally {
            release.countDown();
        }
    }

    @ParameterizedTest
    @ValueSource(ints = {0, 2})
    void retriesUseConfiguredBudgetAndBackoffAndAlwaysReplayTheFrozenRequest(int retries)
            throws Exception {
        List<JsonNode> requests = new CopyOnWriteArrayList<>();
        List<Long> times = new CopyOnWriteArrayList<>();
        try (Database db = new Database(temp.resolve("retry.db"));
                Lifetime life = new Lifetime();
                OrderedDurableSender sender =
                        sender(
                                db,
                                life,
                                DurableBatchOptions.builder()
                                        .maxRetriesPerConnection(retries)
                                        .retryInitialBackoffMs(40)
                                        .retryMaxBackoffMs(60)
                                        .build(),
                                (c, r) -> {
                                    requests.add(r.deepCopy());
                                    times.add(System.nanoTime());
                                    throw new BusinessException("CONNECTION_LOST", "unknown");
                                })) {
            seed(db, GROUP, "one", 1, DATA);
            sender.start();
            await(() -> db.get("owner", "paused/" + GROUP) != null);
            assertEquals(retries + 1, requests.size());
            for (JsonNode request : requests) assertEquals(requests.get(0), request);
            for (int i = 1; i < times.size(); i++)
                assertTrue(
                        TimeUnit.NANOSECONDS.toMillis(times.get(i) - times.get(i - 1))
                                >= (i == 1 ? 38 : 58));
            assertEquals(requests.get(0), db.get("owner", "batch/" + GROUP));
            assertEquals(1, db.scan("owner", "queue/").size());
        }
    }

    @Test
    void malformedReceiptsRetryWithinBudgetAndRetainBatchIdentity() throws Exception {
        List<JsonNode> requests = new CopyOnWriteArrayList<>();
        try (Database db = new Database(temp.resolve("receipt.db"));
                Lifetime life = new Lifetime();
                OrderedDurableSender sender =
                        sender(
                                db,
                                life,
                                DurableBatchOptions.builder()
                                        .maxRetriesPerConnection(2)
                                        .retryInitialBackoffMs(1)
                                        .retryMaxBackoffMs(1)
                                        .build(),
                                (c, r) -> {
                                    requests.add(r.deepCopy());
                                    return requests.size() < 3
                                            ? object("state", "accepted")
                                            : accepted(r);
                                })) {
            seed(db, GROUP, "one", 1, DATA);
            sender.start();
            await(() -> db.scan("owner", "queue/").isEmpty());
            assertEquals(3, requests.size());
            assertEquals(requests.get(0), requests.get(1));
            assertEquals(requests.get(1), requests.get(2));
            assertNull(db.get("owner", "paused/" + GROUP));
        }
    }

    @Test
    void maximumBackoffCapsLaterExponentialRetries() throws Exception {
        List<Long> times = new CopyOnWriteArrayList<>();
        try (Database db = new Database(temp.resolve("backoff-cap.db"));
                Lifetime life = new Lifetime();
                OrderedDurableSender sender =
                        sender(
                                db,
                                life,
                                DurableBatchOptions.builder()
                                        .maxRetriesPerConnection(5)
                                        .retryInitialBackoffMs(20)
                                        .retryMaxBackoffMs(20)
                                        .build(),
                                (c, r) -> {
                                    times.add(System.nanoTime());
                                    throw new BusinessException("CONNECTION_LOST", "unknown");
                                })) {
            seed(db, GROUP, "one", 1, DATA);
            sender.start();
            await(() -> db.get("owner", "paused/" + GROUP) != null);
            assertEquals(6, times.size());
            // Uncapped exponential retry five alone would wait at least 320ms.
            assertTrue(TimeUnit.NANOSECONDS.toMillis(times.get(5) - times.get(4)) < 250);
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"1.5", "-1", "\"1\"", "9007199254740991"})
    void corruptOrExhaustedClaimGenerationFailsClosed(String generation) throws Exception {
        AtomicInteger calls = new AtomicInteger();
        List<String> errors = new CopyOnWriteArrayList<>();
        try (Database db = new Database(temp.resolve("bad-claim.db"));
                Lifetime life = new Lifetime();
                OrderedDurableSender sender =
                        new OrderedDurableSender(
                                db,
                                "owner",
                                life,
                                () -> true,
                                (c, r) -> {
                                    calls.incrementAndGet();
                                    return accepted(r);
                                },
                                error -> errors.add(error.getCode()))) {
            seed(db, GROUP, "one", 1, DATA);
            JsonNode lease =
                    object(
                            "owner",
                            "",
                            "generation",
                            Json.parse(
                                    generation.getBytes(java.nio.charset.StandardCharsets.UTF_8)),
                            "until",
                            0);
            db.put("owner", "lease", lease);
            sender.start();
            assertTrue(errors.contains("INTERNAL"));
            assertEquals(lease, db.get("owner", "lease"));
            assertEquals(1, db.scan("owner", "queue/").size());
            assertEquals(0, calls.get());
        }
    }

    @Test
    void tighterRestartBudgetPausesWithoutSplittingAndLaterRecoveryReplaysOriginalBatch()
            throws Exception {
        Path path = temp.resolve("restore.db");
        AtomicReference<JsonNode> original = new AtomicReference<>();
        try (Database db = new Database(path);
                Lifetime life = new Lifetime();
                OrderedDurableSender sender =
                        sender(
                                db,
                                life,
                                DurableBatchOptions.builder().maxRetriesPerConnection(0).build(),
                                (c, r) -> {
                                    original.set(r.deepCopy());
                                    throw new BusinessException("CONNECTION_LOST", "unknown");
                                })) {
            seed(db, GROUP, "one", 1, DATA);
            seed(db, GROUP, "two", 2, DATA);
            sender.start();
            await(() -> db.get("owner", "paused/" + GROUP) != null);
            assertEquals(2, original.get().path("items").size());
        }
        AtomicInteger calls = new AtomicInteger();
        try (Database db = new Database(path);
                Lifetime life = new Lifetime();
                OrderedDurableSender sender =
                        sender(
                                db,
                                life,
                                DurableBatchOptions.builder()
                                        .maxItems(1)
                                        .maxRequestBytes(Json.canonical(original.get()).length - 1)
                                        .build(),
                                (c, r) -> {
                                    calls.incrementAndGet();
                                    return accepted(r);
                                })) {
            sender.start();
            await(() -> db.get("owner", "paused/" + GROUP) != null);
            assertEquals(0, calls.get());
            assertEquals(original.get(), db.get("owner", "batch/" + GROUP));
            assertEquals(2, db.scan("owner", "queue/").size());
        }
        try (Database db = new Database(path);
                Lifetime life = new Lifetime();
                OrderedDurableSender sender =
                        sender(
                                db,
                                life,
                                DurableBatchOptions.builder().maxItems(1).build(),
                                (c, r) -> {
                                    assertEquals(original.get(), r);
                                    calls.incrementAndGet();
                                    return accepted(r);
                                })) {
            sender.start();
            await(() -> db.scan("owner", "queue/").isEmpty());
            assertEquals(1, calls.get());
            assertNull(db.get("owner", "batch/" + GROUP));
            assertNotNull(db.get("owner", "message/one").get("receipt"));
            assertNotNull(db.get("owner", "message/two").get("receipt"));
        }
    }

    @Test
    void configuredLeaseRenewsDuringSlowNetworkAndReconnectFencesOldReply() throws Exception {
        CountDownLatch entered = new CountDownLatch(1), release = new CountDownLatch(1);
        AtomicInteger calls = new AtomicInteger();
        List<JsonNode> requests = new CopyOnWriteArrayList<>();
        try (Database db = new Database(temp.resolve("lease.db"));
                Lifetime life = new Lifetime();
                OrderedDurableSender sender =
                        sender(
                                db,
                                life,
                                DurableBatchOptions.builder().claimLeaseMs(300).build(),
                                (c, r) -> {
                                    requests.add(r.deepCopy());
                                    if (calls.incrementAndGet() == 1) {
                                        entered.countDown();
                                        block(release);
                                    }
                                    JsonNode result = accepted(r);
                                    ((com.fasterxml.jackson.databind.node.ObjectNode)
                                                    result.path("items").get(0))
                                            .put(
                                                    "serverMessageId",
                                                    calls.get() == 1 ? "old-reply" : "new-reply");
                                    return result;
                                })) {
            seed(db, GROUP, "one", 1, DATA);
            sender.start();
            assertTrue(entered.await(2, TimeUnit.SECONDS));
            JsonNode initial = db.get("owner", "lease");
            assertTrue(initial.path("until").asLong() - System.currentTimeMillis() <= 300);
            await(
                    () ->
                            db.get("owner", "lease").path("until").asLong()
                                    > initial.path("until").asLong() + 100);
            assertEquals(1, db.get("owner", "lease").path("generation").asLong());
            sender.suspend();
            sender.start();
            assertEquals(2, db.get("owner", "lease").path("generation").asLong());
            release.countDown();
            await(() -> db.scan("owner", "queue/").isEmpty());
            assertEquals(2, calls.get());
            assertEquals(requests.get(0), requests.get(1));
            assertEquals(
                    "new-reply",
                    text(db.get("owner", "message/one").path("receipt"), "serverMessageId"));
        } finally {
            release.countDown();
        }
    }

    @Test
    void expiredLeaseTakeoverCannotBeOverwrittenByOldGeneration() throws Exception {
        CountDownLatch entered = new CountDownLatch(1), release = new CountDownLatch(1);
        try (Database db = new Database(temp.resolve("takeover.db"));
                Lifetime life = new Lifetime();
                OrderedDurableSender first =
                        sender(
                                db,
                                life,
                                DurableBatchOptions.builder().claimLeaseMs(600000).build(),
                                (c, r) -> {
                                    entered.countDown();
                                    block(release);
                                    return accepted(r);
                                });
                OrderedDurableSender second =
                        sender(
                                db,
                                life,
                                DurableBatchOptions.builder().claimLeaseMs(1000).build(),
                                (c, r) -> accepted(r))) {
            seed(db, GROUP, "one", 1, DATA);
            first.start();
            assertTrue(entered.await(2, TimeUnit.SECONDS));
            db.transaction(
                    null,
                    tx -> {
                        com.fasterxml.jackson.databind.node.ObjectNode lease =
                                (com.fasterxml.jackson.databind.node.ObjectNode)
                                        tx.get("owner", "lease");
                        lease.put("until", 0);
                        tx.put("owner", "lease", lease);
                        return null;
                    });
            second.start();
            await(() -> db.scan("owner", "queue/").isEmpty());
            JsonNode lease = db.get("owner", "lease"), receipt = db.get("owner", "message/one");
            assertEquals(2, lease.path("generation").asLong());
            release.countDown();
            await(() -> first.state(GROUP, "one").path("state").asText().equals("accepted"));
            assertEquals(lease.path("owner"), db.get("owner", "lease").path("owner"));
            assertEquals(receipt, db.get("owner", "message/one"));
        } finally {
            release.countDown();
        }
    }

    @Test
    void concurrentPublishersUseConfiguredShortWindow() throws Exception {
        CountDownLatch enqueuing = new CountDownLatch(2), release = new CountDownLatch(1);
        AtomicLong firstCommit = new AtomicLong(), firstSend = new AtomicLong();
        ExecutorService callers = Executors.newFixedThreadPool(2);
        try (Database db = new Database(temp.resolve("wait.db"));
                Lifetime life = new Lifetime();
                CallContext ctx = CallContext.withTimeout(Duration.ofSeconds(3))) {
            JsonStore gated =
                    new JsonStore() {
                        public <T> T transaction(
                                CallContext context, Function<JsonStore.Tx, T> work) {
                            if (context != null) {
                                enqueuing.countDown();
                                block(release);
                            }
                            return db.transaction(
                                    context,
                                    tx -> {
                                        T result = work.apply(tx);
                                        if (context != null)
                                            firstCommit.compareAndSet(0, System.nanoTime());
                                        return result;
                                    });
                        }

                        public void close() {}
                    };
            try (OrderedDurableSender sender =
                    sender(
                            gated,
                            life,
                            DurableBatchOptions.builder().waitMs(5).build(),
                            (c, r) -> {
                                firstSend.compareAndSet(0, System.nanoTime());
                                return accepted(r);
                            })) {
                sender.start();
                Future<JsonNode> one =
                        callers.submit(() -> sender.publish(ctx, GROUP, "one", DATA));
                Future<JsonNode> two =
                        callers.submit(() -> sender.publish(ctx, GROUP, "two", DATA));
                assertTrue(enqueuing.await(2, TimeUnit.SECONDS));
                release.countDown();
                one.get(2, TimeUnit.SECONDS);
                two.get(2, TimeUnit.SECONDS);
                assertTrue(TimeUnit.NANOSECONDS.toMillis(firstSend.get() - firstCommit.get()) >= 3);
                assertTrue(db.scan("owner", "queue/").isEmpty());
            }
        } finally {
            release.countDown();
            callers.shutdownNow();
        }
    }

    private static void block(CountDownLatch latch) {
        try {
            if (!latch.await(3, TimeUnit.SECONDS)) throw new AssertionError("timed out");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new BusinessException("CANCELLED", "unknown");
        }
    }
}
