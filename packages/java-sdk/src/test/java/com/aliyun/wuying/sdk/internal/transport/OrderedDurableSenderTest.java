package com.aliyun.wuying.sdk.internal.transport;

import static com.aliyun.wuying.sdk.internal.protocol.JsonValues.*;

import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.*;
import com.aliyun.wuying.sdk.internal.Lifetime;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.internal.store.Database;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.aliyun.wuying.sdk.internal.transport.DurableBatchOptions;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.*;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;

class OrderedDurableSenderTest {
    @TempDir Path temp;
    private final String group = "agv_" + String.join("", Collections.nCopies(64, "a"));

    static JsonNode accepted(JsonNode request) {
        ObjectNode result = ((ObjectNode) request).deepCopy();
        result.put("state", "accepted");
        ArrayNode items = Json.array();
        for (JsonNode item : request.path("items"))
            items.add(
                    object(
                            "clientMessageId",
                            item.path("clientMessageId"),
                            "serverMessageId",
                            "server-" + text(item, "clientMessageId")));
        result.set("items", items);
        return result;
    }

    static void await(java.util.function.BooleanSupplier condition) throws Exception {
        long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(3);
        while (!condition.getAsBoolean() && System.nanoTime() < end) Thread.sleep(5);
        assertTrue(condition.getAsBoolean());
    }

    @Test
    void pinnedHashVectors() throws Exception {
        try (java.io.InputStream in =
                getClass().getResourceAsStream("/protocol/agmsg/durable-batch-v1.json")) {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            for (int n; (n = in.read(buf)) != -1; ) out.write(buf, 0, n);
            for (JsonNode vector : Json.parse(out.toByteArray()).path("vectors")) {
                JsonNode p = vector.path("payload");
                assertEquals(
                        text(vector, "hash"),
                        text(
                                OrderedDurableSender.request(
                                        text(p, "batchId"), text(p, "groupId"), p.path("items")),
                                "batchHash"));
            }
        }
    }

    @Test
    void receiptRejectsPartialReorderedAndDuplicateServerIds() {
        ArrayNode items =
                Json.array()
                        .add(object("clientMessageId", "a", "data", object("type", "event")))
                        .add(object("clientMessageId", "b", "data", object("type", "event")));
        JsonNode request = OrderedDurableSender.request("batch", group, items);
        ObjectNode good = (ObjectNode) accepted(request);
        assertEquals(2, OrderedDurableSender.receipt(request, good).size());
        ObjectNode partial = good.deepCopy();
        ((ArrayNode) partial.path("items")).remove(1);
        assertThrows(BusinessException.class, () -> OrderedDurableSender.receipt(request, partial));
        ObjectNode wrong = good.deepCopy();
        ((ObjectNode) wrong.path("items").get(0)).put("clientMessageId", "b");
        assertThrows(BusinessException.class, () -> OrderedDurableSender.receipt(request, wrong));
        ObjectNode duplicate = good.deepCopy();
        ((ObjectNode) duplicate.path("items").get(1)).put("serverMessageId", "server-a");
        assertThrows(
                BusinessException.class, () -> OrderedDurableSender.receipt(request, duplicate));
    }

    @Test
    void cancellationRetainsFrozenBatchAndReopenReusesExactRequest() throws Exception {
        Path path = temp.resolve("resume.db");
        AtomicReference<JsonNode> first = new AtomicReference<>();
        try (Database db = new Database(path);
                Lifetime life = new Lifetime();
                OrderedDurableSender sender =
                        new OrderedDurableSender(
                                db,
                                "owner",
                                life,
                                () -> true,
                                (c, r) -> {
                                    first.compareAndSet(null, r.deepCopy());
                                    throw new BusinessException("CONNECTION_LOST", "unknown");
                                },
                                e -> {});
                CallContext ctx = CallContext.withTimeout(Duration.ofMillis(150))) {
            sender.start();
            BusinessException error =
                    assertThrows(
                            BusinessException.class,
                            () ->
                                    sender.publish(
                                            ctx,
                                            group,
                                            "message",
                                            object("type", "event", "body", "hello")));
            assertEquals("PERSISTENCE_UNKNOWN", error.getCode());
            await(() -> first.get() != null);
            assertNotNull(db.get("owner", "batch/" + group));
        }
        AtomicReference<JsonNode> restored = new AtomicReference<>();
        try (Database db = new Database(path);
                Lifetime life = new Lifetime();
                OrderedDurableSender sender =
                        new OrderedDurableSender(
                                db,
                                "owner",
                                life,
                                () -> true,
                                (c, r) -> {
                                    restored.set(r.deepCopy());
                                    return accepted(r);
                                },
                                e -> {});
                CallContext ctx = CallContext.withTimeout(Duration.ofSeconds(3))) {
            sender.start();
            JsonNode receipt =
                    sender.publish(ctx, group, "message", object("type", "event", "body", "hello"));
            assertEquals(first.get(), restored.get());
            assertTrue(receipt.get("seq").isNull());
            assertFalse(receipt.path("persisted").asBoolean());
            assertNull(db.get("owner", "batch/" + group));
            assertEquals(0, db.scan("owner", "queue/").size());
            assertThrows(
                    BusinessException.class,
                    () ->
                            sender.publish(
                                    ctx,
                                    group,
                                    "message",
                                    object("type", "event", "body", "changed")));
        }
    }

    @Test
    void malformedReceiptPausesWholeBatchUntilExplicitRetry() throws Exception {
        AtomicInteger calls = new AtomicInteger();
        AtomicBoolean valid = new AtomicBoolean();
        try (Database db = new Database(temp.resolve("paused.db"));
                Lifetime life = new Lifetime();
                OrderedDurableSender sender =
                        new OrderedDurableSender(
                                db,
                                "owner",
                                life,
                                () -> true,
                                (c, r) -> {
                                    calls.incrementAndGet();
                                    ObjectNode response = (ObjectNode) accepted(r);
                                    if (!valid.get()) response.put("batchHash", "sha256:bad");
                                    return response;
                                },
                                e -> {},
                                DurableBatchOptions.builder().maxRetriesPerConnection(0).build());
                CallContext shortWait = CallContext.withTimeout(Duration.ofMillis(100));
                CallContext ctx = CallContext.withTimeout(Duration.ofSeconds(3))) {
            sender.start();
            assertThrows(
                    BusinessException.class,
                    () -> sender.publish(shortWait, group, "message", object("type", "event")));
            await(() -> db.get("owner", "paused/" + group) != null);
            int before = calls.get();
            Thread.sleep(100);
            assertEquals(before, calls.get());
            JsonNode frozen = db.get("owner", "batch/" + group);
            valid.set(true);
            sender.retryPending(group);
            assertEquals("accepted", text(sender.retry(ctx, "message"), "state"));
            assertEquals(1, frozen.path("items").size());
        }
    }

    @Test
    void secondWriterCannotEnqueueIntoActiveOwnerLease() throws Exception {
        try (Database db = new Database(temp.resolve("claim.db"));
                Lifetime life = new Lifetime();
                OrderedDurableSender first =
                        new OrderedDurableSender(
                                db, "owner", life, () -> true, (c, r) -> accepted(r), e -> {});
                OrderedDurableSender second =
                        new OrderedDurableSender(
                                db, "owner", life, () -> true, (c, r) -> accepted(r), e -> {});
                CallContext ctx = CallContext.withTimeout(Duration.ofSeconds(2))) {
            first.start();
            first.publish(ctx, group, "one", object("type", "event"));
            second.start();
            assertEquals(
                    "CONFLICT",
                    assertThrows(
                                    BusinessException.class,
                                    () ->
                                            second.publish(
                                                    ctx, group, "two", object("type", "event")))
                            .getCode());
            assertNull(db.get("owner", "message/two"));
        }
    }
}
