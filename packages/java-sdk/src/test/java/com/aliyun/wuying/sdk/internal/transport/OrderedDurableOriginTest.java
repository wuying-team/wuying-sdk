package com.aliyun.wuying.sdk.internal.transport;

import static com.aliyun.wuying.sdk.internal.protocol.JsonValues.*;

import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.internal.Lifetime;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.internal.store.*;
import com.fasterxml.jackson.databind.JsonNode;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.math.BigInteger;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.atomic.AtomicInteger;

class OrderedDurableOriginTest {
    @TempDir Path temp;
    private static final String GROUP = "agv_" + String.join("", Collections.nCopies(64, "a"));
    private static final JsonNode DATA = object("type", "event");

    private static JsonNode envelope(JsonNode data) {
        return object(
                "groupId",
                GROUP,
                "clientMessageId",
                "message",
                "data",
                data,
                "hash",
                Json.hash(Json.canonical(data)),
                "queueIdentity",
                "retained-local-cas");
    }

    private static JsonNode delivery(int seq, String sender, JsonNode data) {
        return object(
                "groupId",
                GROUP,
                "seq",
                String.valueOf(seq),
                "messageId",
                "server-" + seq,
                "clientMessageId",
                "message",
                "senderUserId",
                sender,
                "data",
                data);
    }

    private static MessageState state(Database db) {
        MessageState state = new MessageState(db, "account");
        state.cache(
                null,
                object(
                        "groupId",
                        GROUP,
                        "status",
                        "ready",
                        "membershipGeneration",
                        1,
                        "joinedAfterSeq",
                        "0",
                        "persistedSeq",
                        "0"),
                () -> true);
        return state;
    }

    @Test
    void originLookupSharesInboxTransactionAndDoesNotCopyEnvelopeOrRenewClaim() {
        try (Database db = new Database(temp.resolve("origin.db"));
                Lifetime life = new Lifetime();
                OrderedDurableSender sender =
                        new OrderedDurableSender(
                                db,
                                "batch-owner",
                                life,
                                () -> true,
                                (c, r) -> {
                                    throw new AssertionError(
                                            "read-only origin lookup must not send");
                                },
                                error -> {})) {
            MessageState state = state(db);
            JsonNode lease =
                    object("owner", "another-writer", "generation", 7, "until", Long.MAX_VALUE);
            db.put("batch-owner", "message/message", envelope(DATA));
            db.put("batch-owner", "lease", lease);
            JsonNode record = delivery(1, "me", DATA);
            assertTrue(
                    state.acceptNew(
                            null,
                            GROUP,
                            BigInteger.ONE,
                            record,
                            () -> true,
                            "me",
                            tx -> sender.matchesLocalEnvelope(tx, GROUP, "message", DATA)));
            assertTrue(state.nextForApply(GROUP, BigInteger.ONE).localOrigin);
            assertEquals("1", state.group(GROUP).path("receivedSeq").asText());
            assertTrue(db.scan("account", "outbound/").isEmpty());
            assertEquals(envelope(DATA), db.get("batch-owner", "message/message"));
            assertEquals(lease, db.get("batch-owner", "lease"));
        }
    }

    @Test
    void verifiedSenderGateCannotBeBypassedByAValidForeignEnvelope() {
        try (Database db = new Database(temp.resolve("sender.db"));
                Lifetime life = new Lifetime();
                OrderedDurableSender sender =
                        new OrderedDurableSender(
                                db, "batch-owner", life, () -> true, (c, r) -> r, error -> {})) {
            MessageState state = state(db);
            db.put("batch-owner", "message/message", envelope(DATA));
            AtomicInteger lookups = new AtomicInteger();
            state.acceptNew(
                    null,
                    GROUP,
                    BigInteger.ONE,
                    delivery(1, "other-user", DATA),
                    () -> true,
                    "me",
                    tx -> {
                        lookups.incrementAndGet();
                        return sender.matchesLocalEnvelope(tx, GROUP, "message", DATA);
                    });
            assertFalse(state.nextForApply(GROUP, BigInteger.ONE).localOrigin);
            assertEquals(0, lookups.get());
        }
    }

    @Test
    void cancelledAndReusedIdMustMatchCurrentOwnerGroupIdAndCanonicalHash() {
        try (Database db = new Database(temp.resolve("reuse.db"));
                Lifetime life = new Lifetime();
                OrderedDurableSender sender =
                        new OrderedDurableSender(
                                db, "batch-owner", life, () -> true, (c, r) -> r, error -> {})) {
            JsonNode replacement = object("type", "replacement");
            db.put("batch-owner", "message/message", envelope(DATA));
            assertTrue(
                    db.<Boolean>transaction(
                            null, tx -> sender.matchesLocalEnvelope(tx, GROUP, "message", DATA)));
            db.<Boolean>transaction(
                    null,
                    tx -> {
                        tx.remove("batch-owner", "message/message");
                        return null;
                    });
            assertFalse(
                    db.<Boolean>transaction(
                            null, tx -> sender.matchesLocalEnvelope(tx, GROUP, "message", DATA)));
            db.put("batch-owner", "message/message", envelope(replacement));
            assertFalse(
                    db.<Boolean>transaction(
                            null, tx -> sender.matchesLocalEnvelope(tx, GROUP, "message", DATA)));
            assertFalse(
                    db.<Boolean>transaction(
                            null,
                            tx ->
                                    sender.matchesLocalEnvelope(
                                            tx, "agv_other", "message", replacement)));
            assertFalse(
                    db.<Boolean>transaction(
                            null,
                            tx ->
                                    sender.matchesLocalEnvelope(
                                            tx, GROUP, "different-id", replacement)));
            assertTrue(
                    db.<Boolean>transaction(
                            null,
                            tx -> sender.matchesLocalEnvelope(tx, GROUP, "message", replacement)));
            db.put(
                    "batch-owner",
                    "message/message",
                    object(
                            "groupId",
                            GROUP,
                            "clientMessageId",
                            "message",
                            "hash",
                            Json.hash(Json.canonical(replacement)),
                            "data",
                            DATA));
            assertFalse(
                    db.<Boolean>transaction(
                            null,
                            tx -> sender.matchesLocalEnvelope(tx, GROUP, "message", replacement)));
        }
    }
}
