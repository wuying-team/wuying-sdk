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

import java.nio.file.*;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import java.util.function.*;

class OrderedDurableCancellationTest {
    @TempDir Path temp;
    private static final String GROUP = "agv_" + String.join("", Collections.nCopies(64, "a"));
    private static final JsonNode DATA = object("type", "event", "body", "original");

    private static OrderedDurableSender sender(
            JsonStore db, Lifetime life, BiFunction<CallContext, JsonNode, JsonNode> call) {
        return new OrderedDurableSender(
                db,
                "owner",
                life,
                () -> true,
                call,
                error -> {},
                DurableBatchOptions.builder()
                        .claimLeaseMs(100)
                        .maxQueuedItems(1)
                        .maxQueuedBytes(Json.canonical(DATA).length)
                        .maxGroups(1)
                        .build());
    }

    private static final class ProbeStore implements JsonStore {
        final JsonStore delegate;
        Consumer<CallContext> before = context -> {}, after = context -> {};
        BiConsumer<String, JsonNode> beforePut = (key, value) -> {};
        Consumer<String> afterRemove = key -> {};

        ProbeStore(JsonStore delegate) {
            this.delegate = delegate;
        }

        public <T> T transaction(CallContext context, Function<JsonStore.Tx, T> work) {
            before.accept(context);
            T result =
                    delegate.transaction(
                            context,
                            tx ->
                                    work.apply(
                                            new JsonStore.Tx() {
                                                public JsonNode get(String scope, String key) {
                                                    return tx.get(scope, key);
                                                }

                                                public void put(
                                                        String scope, String key, JsonNode value) {
                                                    beforePut.accept(key, value);
                                                    tx.put(scope, key, value);
                                                }

                                                public void remove(String scope, String key) {
                                                    tx.remove(scope, key);
                                                    afterRemove.accept(key);
                                                }

                                                public Map<String, JsonNode> scan(
                                                        String scope, String prefix) {
                                                    return tx.scan(scope, prefix);
                                                }
                                            }));
            after.accept(context);
            return result;
        }

        public void close() {}
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void cancellationAfterEnqueueCommitDeletesQueueAndReturnsDefiniteOutcome(boolean timeout)
            throws Exception {
        AtomicInteger calls = new AtomicInteger();
        AtomicBoolean cancelled = new AtomicBoolean();
        try (Database db = new Database(temp.resolve("cancel.db"));
                Lifetime life = new Lifetime();
                CallContext context =
                        CallContext.withTimeout(Duration.ofMillis(timeout ? 150 : 3000));
                CallContext fresh = CallContext.withTimeout(Duration.ofSeconds(3))) {
            ProbeStore store = new ProbeStore(db);
            store.after =
                    ctx -> {
                        if (ctx == context && cancelled.compareAndSet(false, true)) {
                            if (timeout)
                                while (context.remainingNanos() > 0)
                                    java.util.concurrent.locks.LockSupport.parkNanos(
                                            TimeUnit.MILLISECONDS.toNanos(1));
                            else context.cancel();
                        }
                    };
            try (OrderedDurableSender sender =
                    sender(
                            store,
                            life,
                            (c, r) -> {
                                calls.incrementAndGet();
                                return accepted(r);
                            })) {
                sender.start();
                BusinessException error =
                        assertThrows(
                                BusinessException.class,
                                () -> sender.publish(context, GROUP, "message", DATA));
                assertEquals(timeout ? "TIMEOUT" : "CANCELLED", error.getCode());
                assertEquals("not_started", error.getOutcome());
                assertEquals("not_accepted", text(sender.state(GROUP, "message"), "state"));
                assertNull(db.get("owner", "message/message"));
                assertTrue(db.scan("owner", "queue/").isEmpty());
                assertEquals(0, calls.get());
                assertEquals(2, db.get("owner", "next").asInt());
                // All three capacity limits were one message. Cancellation returns all capacity.
                JsonNode receipt =
                        sender.publish(
                                fresh,
                                GROUP,
                                "message",
                                object("type", "event", "body", "changed"));
                assertEquals("accepted", text(receipt, "state"));
                assertEquals(1, calls.get());
                assertFalse(receipt.has("queueIdentity"));
                assertFalse(sender.state(GROUP, "message").has("queueIdentity"));
                assertTrue(
                        text(db.get("owner", "message/message"), "queueIdentity")
                                .endsWith("00000000000000000002"));
            }
        }
    }

    @Test
    void cancellationBeforeEnqueueCommitRollsBackWithoutLeakingCapacityOrId() throws Exception {
        CountDownLatch writing = new CountDownLatch(1), release = new CountDownLatch(1);
        AtomicInteger calls = new AtomicInteger();
        ExecutorService caller = Executors.newSingleThreadExecutor();
        try (Database db = new Database(temp.resolve("rollback.db"));
                Lifetime life = new Lifetime();
                CallContext context = CallContext.withTimeout(Duration.ofSeconds(3))) {
            ProbeStore store = new ProbeStore(db);
            store.beforePut =
                    (key, value) -> {
                        if (key.startsWith("queue/")) {
                            writing.countDown();
                            block(release);
                        }
                    };
            try (OrderedDurableSender sender =
                    sender(
                            store,
                            life,
                            (c, r) -> {
                                calls.incrementAndGet();
                                return accepted(r);
                            })) {
                sender.start();
                Future<JsonNode> published =
                        caller.submit(() -> sender.publish(context, GROUP, "message", DATA));
                assertTrue(writing.await(2, TimeUnit.SECONDS));
                context.cancel();
                release.countDown();
                BusinessException error =
                        (BusinessException)
                                assertThrows(
                                                ExecutionException.class,
                                                () -> published.get(2, TimeUnit.SECONDS))
                                        .getCause();
                assertEquals("CANCELLED", error.getCode());
                assertEquals("not_started", error.getOutcome());
                assertNull(db.get("owner", "message/message"));
                assertNull(db.get("owner", "next"));
                assertTrue(db.scan("owner", "queue/").isEmpty());
                assertEquals(0, calls.get());
            }
        } finally {
            release.countDown();
            caller.shutdownNow();
        }
    }

    @Test
    void freezingWinsTheCancellationTransactionAndOriginalBatchContinuesRecovery()
            throws Exception {
        CountDownLatch freezing = new CountDownLatch(1), commitFreeze = new CountDownLatch(1);
        CountDownLatch releaseNetwork = new CountDownLatch(1);
        AtomicReference<JsonNode> sent = new AtomicReference<>();
        ExecutorService caller = Executors.newSingleThreadExecutor();
        try (Database db = new Database(temp.resolve("freeze.db"));
                Lifetime life = new Lifetime();
                CallContext context = CallContext.withTimeout(Duration.ofSeconds(3))) {
            ProbeStore store = new ProbeStore(db);
            store.beforePut =
                    (key, value) -> {
                        if (key.startsWith("batch/")) {
                            freezing.countDown();
                            block(commitFreeze);
                        }
                    };
            try (OrderedDurableSender sender =
                    sender(
                            store,
                            life,
                            (c, r) -> {
                                sent.set(r.deepCopy());
                                block(releaseNetwork);
                                return accepted(r);
                            })) {
                sender.start();
                Future<JsonNode> published =
                        caller.submit(() -> sender.publish(context, GROUP, "message", DATA));
                assertTrue(freezing.await(2, TimeUnit.SECONDS));
                context.cancel();
                commitFreeze.countDown();
                BusinessException error =
                        (BusinessException)
                                assertThrows(
                                                ExecutionException.class,
                                                () -> published.get(2, TimeUnit.SECONDS))
                                        .getCause();
                assertEquals("PERSISTENCE_UNKNOWN", error.getCode());
                assertEquals("unknown", error.getOutcome());
                await(() -> sent.get() != null);
                JsonNode frozen = db.get("owner", "batch/" + GROUP);
                assertEquals(frozen, sent.get());
                assertFalse(sent.get().toString().contains("queueIdentity"));
                assertEquals("unknown", text(sender.state(GROUP, "message"), "state"));
                assertEquals(1, db.scan("owner", "queue/").size());
                releaseNetwork.countDown();
                await(() -> text(sender.state(GROUP, "message"), "state").equals("accepted"));
                assertTrue(db.scan("owner", "queue/").isEmpty());
            }
        } finally {
            commitFreeze.countDown();
            releaseNetwork.countDown();
            caller.shutdownNow();
        }
    }

    @Test
    void cancelledOldWaiterCannotConsumeAReusedIdsNewReceipt() throws Exception {
        CountDownLatch oldRead = new CountDownLatch(1), allowOldRead = new CountDownLatch(1);
        CountDownLatch allowFreeze = new CountDownLatch(1);
        ExecutorService oldCaller =
                Executors.newSingleThreadExecutor(r -> new Thread(r, "old-batch-waiter"));
        try (Database db = new Database(temp.resolve("reuse.db"));
                Lifetime life = new Lifetime();
                CallContext oldContext = CallContext.withTimeout(Duration.ofSeconds(5));
                CallContext cancellingContext = CallContext.withTimeout(Duration.ofSeconds(3));
                CallContext fresh = CallContext.withTimeout(Duration.ofSeconds(3))) {
            ProbeStore store = new ProbeStore(db);
            store.before =
                    ctx -> {
                        if (ctx == null
                                && Thread.currentThread().getName().equals("old-batch-waiter")) {
                            oldRead.countDown();
                            block(allowOldRead);
                        }
                        if (ctx == null
                                && Thread.currentThread().getName().equals("wuying-batch-writer"))
                            block(allowFreeze);
                    };
            store.after =
                    ctx -> {
                        if (ctx == cancellingContext) cancellingContext.cancel();
                    };
            try (OrderedDurableSender sender = sender(store, life, (c, r) -> accepted(r))) {
                sender.start();
                Future<JsonNode> old =
                        oldCaller.submit(() -> sender.publish(oldContext, GROUP, "message", DATA));
                assertTrue(oldRead.await(2, TimeUnit.SECONDS));
                BusinessException cancelled =
                        assertThrows(
                                BusinessException.class,
                                () -> sender.publish(cancellingContext, GROUP, "message", DATA));
                assertEquals("not_started", cancelled.getOutcome());
                assertNull(db.get("owner", "message/message"));
                allowFreeze.countDown();
                JsonNode receipt =
                        sender.publish(
                                fresh,
                                GROUP,
                                "message",
                                object("type", "event", "body", "changed"));
                assertEquals("accepted", text(receipt, "state"));
                allowOldRead.countDown();
                BusinessException oldError =
                        (BusinessException)
                                assertThrows(
                                                ExecutionException.class,
                                                () -> old.get(2, TimeUnit.SECONDS))
                                        .getCause();
                assertEquals("CONFLICT", oldError.getCode());
                assertEquals("not_started", oldError.getOutcome());
                assertEquals(receipt, sender.state(GROUP, "message"));
            }
        } finally {
            allowOldRead.countDown();
            allowFreeze.countDown();
            oldCaller.shutdownNow();
        }
    }

    @Test
    void legacyQueuedEnvelopeGetsLocalCasIdentityWithoutChangingFrozenWire() throws Exception {
        CountDownLatch releaseNetwork = new CountDownLatch(1), sent = new CountDownLatch(1);
        ExecutorService caller = Executors.newSingleThreadExecutor();
        try (Database db = new Database(temp.resolve("legacy.db"));
                Lifetime life = new Lifetime();
                CallContext context = CallContext.withTimeout(Duration.ofSeconds(3))) {
            String key = "queue/" + GROUP + "/00000000000000000001";
            JsonNode legacy =
                    object(
                            "groupId",
                            GROUP,
                            "clientMessageId",
                            "message",
                            "data",
                            DATA,
                            "hash",
                            Json.hash(Json.canonical(DATA)),
                            "queueKey",
                            key,
                            "bytes",
                            Json.canonical(DATA).length);
            JsonNode frozen =
                    OrderedDurableSender.request(
                            "frozen-before-upgrade",
                            GROUP,
                            Json.array().add(object("clientMessageId", "message", "data", DATA)));
            db.transaction(
                    null,
                    tx -> {
                        tx.put("owner", "message/message", legacy);
                        tx.put("owner", key, legacy);
                        tx.put("owner", "next", Json.tree(2));
                        tx.put("owner", "batch/" + GROUP, frozen);
                        return null;
                    });
            try (OrderedDurableSender sender =
                    sender(
                            db,
                            life,
                            (c, r) -> {
                                assertEquals(frozen, r);
                                sent.countDown();
                                block(releaseNetwork);
                                return accepted(r);
                            })) {
                sender.start();
                assertTrue(sent.await(2, TimeUnit.SECONDS));
                Future<JsonNode> waiting =
                        caller.submit(() -> sender.publish(context, GROUP, "message", DATA));
                await(() -> db.get("owner", "message/message").has("queueIdentity"));
                context.cancel();
                BusinessException error =
                        (BusinessException)
                                assertThrows(
                                                ExecutionException.class,
                                                () -> waiting.get(2, TimeUnit.SECONDS))
                                        .getCause();
                assertEquals("unknown", error.getOutcome());
                assertEquals(frozen, db.get("owner", "batch/" + GROUP));
                releaseNetwork.countDown();
                await(() -> text(sender.state(GROUP, "message"), "state").equals("accepted"));
                assertEquals(key, text(db.get("owner", "message/message"), "queueIdentity"));
            }
        } finally {
            releaseNetwork.countDown();
            caller.shutdownNow();
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"before-commit", "after-commit"})
    void actualProcessCrashRespectsCancellationCommitBoundary(String point) throws Exception {
        Path path = temp.resolve(point + ".db");
        String executable =
                Paths.get(
                                System.getProperty("java.home"),
                                "bin",
                                System.getProperty("os.name")
                                                .toLowerCase(Locale.ROOT)
                                                .contains("win")
                                        ? "java.exe"
                                        : "java")
                        .toString();
        Process process =
                new ProcessBuilder(
                                executable,
                                "-Dfile.encoding=UTF-8",
                                "-cp",
                                System.getProperty("java.class.path"),
                                CrashChild.class.getName(),
                                path.toString(),
                                point)
                        .redirectErrorStream(true)
                        .redirectOutput(temp.resolve(point + ".log").toFile())
                        .start();
        assertTrue(process.waitFor(15, TimeUnit.SECONDS));
        assertEquals(23, process.exitValue());
        AtomicInteger calls = new AtomicInteger();
        try (Database db = new Database(path);
                Lifetime life = new Lifetime();
                OrderedDurableSender sender =
                        sender(
                                db,
                                life,
                                (c, r) -> {
                                    calls.incrementAndGet();
                                    return accepted(r);
                                });
                CallContext context = CallContext.withTimeout(Duration.ofSeconds(3))) {
            assertEquals(2, db.get("owner", "next").asInt());
            if (point.equals("before-commit")) {
                assertNotNull(db.get("owner", "message/message"));
                assertEquals(1, db.scan("owner", "queue/").size());
                sender.start();
                await(() -> text(sender.state(GROUP, "message"), "state").equals("accepted"));
                assertEquals(1, calls.get());
            } else {
                assertNull(db.get("owner", "message/message"));
                assertTrue(db.scan("owner", "queue/").isEmpty());
                assertEquals("not_accepted", text(sender.state(GROUP, "message"), "state"));
                sender.start();
                // Await claim retry if the crashed writer's 100ms lease has not yet expired.
                await(() -> db.get("owner", "lease").path("generation").asLong() == 2);
                assertEquals(0, calls.get());
                assertEquals(
                        "accepted", text(sender.publish(context, GROUP, "message", DATA), "state"));
                assertEquals(1, calls.get());
            }
        }
    }

    public static final class CrashChild {
        public static void main(String[] args) {
            Database db = new Database(Paths.get(args[0]));
            ProbeStore store = new ProbeStore(db);
            AtomicBoolean removing = new AtomicBoolean();
            store.afterRemove =
                    key -> {
                        if (key.equals("message/message")) {
                            removing.set(true);
                            if (args[1].equals("before-commit")) Runtime.getRuntime().halt(23);
                        }
                    };
            CallContext context = CallContext.withTimeout(Duration.ofSeconds(5));
            store.after =
                    ctx -> {
                        if (removing.get() && args[1].equals("after-commit"))
                            Runtime.getRuntime().halt(23);
                        if (ctx == context) context.cancel();
                    };
            OrderedDurableSender sender =
                    sender(
                            store,
                            new Lifetime(),
                            (c, r) -> {
                                Runtime.getRuntime().halt(91);
                                return null;
                            });
            sender.start();
            sender.publish(context, GROUP, "message", DATA);
            Runtime.getRuntime().halt(92);
        }
    }

    private static void block(CountDownLatch latch) {
        try {
            if (!latch.await(5, TimeUnit.SECONDS)) throw new AssertionError("timed out");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new BusinessException("CANCELLED", "unknown");
        }
    }
}
