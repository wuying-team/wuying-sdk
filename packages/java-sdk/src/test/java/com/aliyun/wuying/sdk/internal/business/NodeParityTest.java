package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import org.junit.jupiter.api.*;

import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.stream.*;

class NodeParityTest {
    private byte[] read(String path) throws Exception {
        try (java.io.InputStream in = getClass().getResourceAsStream(path)) {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            for (int n; (n = in.read(buffer)) != -1; ) out.write(buffer, 0, n);
            return out.toByteArray();
        }
    }

    @TestFactory
    Stream<DynamicTest> pinnedNodeResults() throws Exception {
        JsonNode fixture = Json.parse(read("/protocol/business/node-parity.json"));
        List<DynamicTest> tests = new ArrayList<>();
        for (JsonNode test : fixture.path("cases"))
            tests.add(
                    DynamicTest.dynamicTest(
                            text(test, "kind") + ":" + text(test, "name"),
                            () -> {
                                java.util.function.Supplier<JsonNode> run =
                                        () -> {
                                            JsonNode input = test.path("input");
                                            switch (text(test, "kind")) {
                                                case "modelCatalog":
                                                    return NodeQueries.modelCatalog(input);
                                                case "summary":
                                                    return NodeQueries.summary(input, "runtime");
                                                case "executions":
                                                    return NodeQueries.executions(
                                                            input, "runtime", "root");
                                                case "presentation":
                                                    return PresentationProjector.project(
                                                            Json.convert(
                                                                    input.path("message"),
                                                                    Message.class),
                                                            input.path("detail"),
                                                            true);
                                                default:
                                                    throw new AssertionError();
                                            }
                                        };
                                if (test.has("error")) {
                                    assertEquals(
                                            text(test, "error"),
                                            assertThrows(BusinessException.class, run::get)
                                                    .getCode());
                                    return;
                                }
                                JsonNode actual = run.get(), expected = test.path("expected");
                                if (text(test, "kind").equals("presentation")) {
                                    for (String field :
                                            new String[] {"answer", "process", "snapshotRevision"})
                                        assertEquals(
                                                clean(expected.path(field)),
                                                clean(actual.path(field)),
                                                field);
                                } else assertEquals(expected, actual);
                            }));
        return tests.stream();
    }

    static JsonNode clean(JsonNode input) {
        if (input.isObject()) {
            ObjectNode out = Json.object();
            input.fields()
                    .forEachRemaining(
                            e -> {
                                if (!e.getValue().isNull())
                                    out.set(e.getKey(), clean(e.getValue()));
                            });
            return out;
        }
        if (input.isArray()) {
            ArrayNode out = Json.array();
            input.forEach(v -> out.add(clean(v)));
            return out;
        }
        return input;
    }

    static JsonNode row(String source, String type, String id, JsonNode payload) {
        return object(
                "ID",
                id,
                "Source",
                source,
                "DataType",
                type,
                "EntityKey",
                id,
                "RootConversationID",
                "root",
                "GroupID",
                "agv_root",
                "Payload",
                new String(Json.bytes(payload), StandardCharsets.UTF_8));
    }

    static JsonNode hub(long seq, String type, Object... body) {
        ObjectNode value = object(body);
        value.put("type", type);
        return row(
                "hub",
                "hub_frame",
                String.valueOf(seq),
                object(
                        "conversation_id",
                        "owner",
                        "run_id",
                        "turn",
                        "visibility",
                        "public",
                        "sequence",
                        seq,
                        "frame_type",
                        type,
                        "body",
                        value));
    }

    @Test
    void liveToolsUseResultForCompletionAndNeverInventTurnTerminal() {
        LiveProcessProjection p = new LiveProcessProjection("runtime", "root");
        p.accept(hub(1, "TOOL_CALL_START", "toolCallId", "call", "toolCallName", "read"), true);
        p.accept(hub(2, "TOOL_CALL_ARGS", "toolCallId", "call", "delta", "{\"file\":"), true);
        p.accept(hub(3, "TOOL_CALL_ARGS", "toolCallId", "call", "delta", "\"a\"}"), true);
        p.accept(hub(4, "TOOL_CALL_END", "toolCallId", "call"), true);
        JsonNode item = Json.tree(p.snapshot()).path("items").get(0);
        assertEquals("running", text(item, "state"));
        assertEquals("a", text(item.path("payload").path("input"), "file"));
        p.accept(hub(5, "TOOL_CALL_RESULT", "toolCallId", "call", "content", "ok"), true);
        assertEquals("completed", p.snapshot().items.get(0).state);
        p.accept(hub(6, "TEXT_MESSAGE_CONTENT", "messageId", "text", "delta", "hello"), true);
        p.accept(hub(7, "RUN_FINISHED"), true);
        assertTrue(
                p.snapshot().items.stream()
                        .anyMatch(
                                i -> i.kind.equals("progress_text") && i.state.equals("unknown")));
    }

    @Test
    void duplicateAndConflictingSequenceAndGapAreSeparatedFromCanonicalRevision() {
        LiveProcessProjection p = new LiveProcessProjection("runtime", "root");
        JsonNode row = hub(1, "REASONING_MESSAGE_CONTENT", "messageId", "reason", "delta", "abc");
        p.accept(row, true);
        String revision = Json.tree(p.snapshot()).path("liveProgress").path("revision").asText();
        p.accept(row, true);
        assertEquals(
                revision, Json.tree(p.snapshot()).path("liveProgress").path("revision").asText());
        String generation =
                Json.tree(p.snapshot()).path("liveProgress").path("generation").asText();
        p.accept(
                hub(1, "REASONING_MESSAGE_CONTENT", "messageId", "reason", "delta", "different"),
                true);
        assertNotEquals(
                generation,
                Json.tree(p.snapshot()).path("liveProgress").path("generation").asText());
        assertEquals("unknown", p.snapshot().items.get(0).state);
    }

    @Test
    void privateFramesAndDeletedRootsCannotReappear() {
        LiveProcessProjection p = new LiveProcessProjection("runtime", "root");
        JsonNode row = hub(1, "TEXT_MESSAGE_CONTENT", "messageId", "text", "delta", "hello");
        ObjectNode payload = (ObjectNode) Projector.payload(row);
        payload.put("visibility", "private");
        p.accept(row("hub", "hub_frame", "1", payload), true);
        assertTrue(p.snapshot().items.isEmpty());
        p.accept(row, true);
        assertEquals(1, p.snapshot().items.size());
        p.accept(
                row(
                        "store",
                        "conversation",
                        "3",
                        object("conversation_id", "root", "op", "delete")),
                false);
        p.accept(hub(4, "TEXT_MESSAGE_CONTENT", "messageId", "text", "delta", "resurrect"), true);
        assertTrue(p.snapshot().items.isEmpty());
    }

    @Test
    void incompleteArgumentsNeverBecomeStructuredInput() {
        assertNull(LiveProcessProjection.completeJson("{\"x\":\"unterminated"));
        assertNull(LiveProcessProjection.completeJson("{} trailing"));
        assertNull(LiveProcessProjection.completeJson("42"));
        assertNotNull(LiveProcessProjection.completeJson("{\"x\":[true,1]}"));
    }

    @Test
    void recoveredReceiptMustProveTheSameMemberAndSendIdentity() {
        ObjectNode record =
                object(
                        "runtimeId",
                        "runtime",
                        "kind",
                        "member.add",
                        "wire",
                        object("conversationId", "root", "memberId", "member"));
        assertNull(OperationService.normalized(record, object("id", "other")));
        assertEquals(
                "member",
                text(OperationService.normalized(record, object("id", "member")), "memberId"));
        record.put("kind", "message.send");
        assertNull(OperationService.normalized(record, object("turnId", "t", "messageId", "m")));
        ((ObjectNode) record.path("wire")).put("clientUserMessageId", "client");
        assertEquals(
                "client",
                text(
                        OperationService.normalized(
                                record, object("turnId", "t", "messageId", "m")),
                        "clientMessageId"));
    }

    @Test
    void chunkedHistorySurvivesScratchSaveAndRejectsHashOrScopeMismatch() {
        JsonNode row =
                row(
                        "store",
                        "conversation",
                        "1",
                        object(
                                "op",
                                "upsert",
                                "conversation_id",
                                "root",
                                "name",
                                "x",
                                "conversation_role",
                                "primary"));
        JsonNode envelope =
                object(
                        "type",
                        Replica.OUTBOX,
                        "machineId",
                        "machine",
                        "rootConversationId",
                        "root",
                        "row",
                        row);
        byte[] bytes = Json.bytes(envelope);
        int split = bytes.length / 2;
        String sha = Json.hash(bytes).substring(7);
        HistoryOutbox first = new HistoryOutbox("root", "machine", "agv_root", null);
        ObjectNode chunk =
                object(
                        "type",
                        Replica.OUTBOX + ".chunk",
                        "machineId",
                        "machine",
                        "rootConversationId",
                        "root",
                        "source",
                        "store",
                        "outboxId",
                        "1",
                        "count",
                        2,
                        "index",
                        0,
                        "sha256",
                        sha,
                        "encoding",
                        "base64",
                        "data",
                        Base64.getEncoder().encodeToString(Arrays.copyOfRange(bytes, 0, split)));
        assertTrue(first.accept(object("senderUserId", "machine", "data", chunk)).isEmpty());
        assertFalse(first.complete());
        HistoryOutbox restored = new HistoryOutbox("root", "machine", "agv_root", first.saved());
        chunk.put("index", 1)
                .put(
                        "data",
                        Base64.getEncoder()
                                .encodeToString(Arrays.copyOfRange(bytes, split, bytes.length)));
        assertEquals(
                Collections.singletonList(row),
                restored.accept(object("senderUserId", "machine", "data", chunk)));
        assertTrue(restored.complete());
        chunk.put("rootConversationId", "other");
        assertThrows(
                BusinessException.class,
                () -> restored.accept(object("senderUserId", "machine", "data", chunk)));
    }

    @Test
    void cachedMessageSpanUsesExactOwnerBoundariesAndHonorsRedaction() {
        List<JsonNode> rows = new ArrayList<>();
        rows.add(
                row(
                        "store",
                        "conversation_message",
                        "1",
                        object(
                                "op",
                                "upsert",
                                "conversation_id",
                                "root",
                                "source_conversation_id",
                                "owner",
                                "id",
                                "message",
                                "member_id",
                                "assistant",
                                "turn_id",
                                "turn",
                                "start_item_id",
                                "start",
                                "end_item_id",
                                "end",
                                "execution_status",
                                "completed",
                                "revision",
                                5,
                                "summary_output_json",
                                object("text", "answer"))));
        rows.add(
                row(
                        "store",
                        "turn_item",
                        "2",
                        object(
                                "op",
                                "upsert",
                                "conversation_id",
                                "owner",
                                "turn_id",
                                "turn",
                                "msg_id",
                                "start",
                                "kind",
                                "reasoning",
                                "status",
                                "completed",
                                "position",
                                1,
                                "updated_at",
                                2,
                                "data_json",
                                object("text", "reason"))));
        rows.add(
                row(
                        "store",
                        "turn_item",
                        "3",
                        object(
                                "op",
                                "upsert",
                                "conversation_id",
                                "owner",
                                "turn_id",
                                "turn",
                                "msg_id",
                                "end",
                                "kind",
                                "assistant_message",
                                "status",
                                "completed",
                                "position",
                                2,
                                "updated_at",
                                3,
                                "data_json",
                                object("text", "answer"))));
        rows.add(
                row(
                        "store",
                        "turn_item",
                        "4",
                        object(
                                "op",
                                "upsert",
                                "conversation_id",
                                "other",
                                "turn_id",
                                "turn",
                                "msg_id",
                                "private",
                                "kind",
                                "reasoning",
                                "status",
                                "completed",
                                "position",
                                1,
                                "data_json",
                                object("text", "other owner"))));
        PresentationQuery query = new PresentationQuery();
        query.runtimeId = "runtime";
        query.conversationId = "root";
        query.messageId = "message";
        JsonNode presentation =
                new NodeViews(null).cached(Projector.project("runtime", rows), query);
        assertEquals("final", text(presentation.path("answer"), "state"));
        assertEquals(1, presentation.path("process").path("items").size());
        assertEquals(
                "reason",
                text(presentation.path("process").path("items").get(0).path("payload"), "text"));
        ObjectNode bubble = (ObjectNode) Projector.payload(rows.get(0));
        bubble.set("summary_output_json", object("contentRedacted", true));
        rows.set(0, row("store", "conversation_message", "5", bubble));
        JsonNode redacted = new NodeViews(null).cached(Projector.project("runtime", rows), query);
        assertTrue(redacted.path("process").path("items").isEmpty());
        assertEquals(
                "CONTENT_REDACTED", text(redacted.path("answer").path("coverage"), "reasonCode"));
    }

    @Test
    void deletionFactsSurvivePublicProjectionFilteringAndWithdrawLiveContent() {
        List<JsonNode> rows = new ArrayList<>();
        rows.add(
                row(
                        "store",
                        "conversation",
                        "1",
                        object("op", "delete", "conversation_id", "root")));
        Projector.View view = Projector.project("runtime", rows);
        assertTrue(view.entries.isEmpty());
        assertEquals(1, view.securityEntries.size());
        LiveProcessProjection live = new LiveProcessProjection("runtime", "root");
        live.accept(
                hub(1, "REASONING_MESSAGE_CONTENT", "messageId", "reason", "delta", "before"),
                true);
        for (Projector.Entry entry : view.securityEntries) live.accept(entry.row, false);
        assertTrue(live.snapshot().items.isEmpty());
    }
}
