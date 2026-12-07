package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import java.util.*;

/** Public Gateway message spans. Visibility, redaction and exact owner anchors are mandatory. */
public final class PresentationProjector {
    private PresentationProjector() {}

    public static ObjectNode project(Message message, JsonNode detail, boolean authoritative) {
        return project(message, detail, authoritative, false);
    }

    public static ObjectNode project(
            Message message, JsonNode detail, boolean authoritative, boolean contentRedacted) {
        if (message == null
                || message.turnId.isEmpty()
                || !text(detail, "messageId").equals(message.messageId)
                || !text(detail, "turnId").equals(message.turnId)
                || !detail.path("items").isArray()) throw error("PROTOCOL_ERROR");
        List<JsonNode> items = new ArrayList<>();
        for (JsonNode item : detail.path("items"))
            if (text(item, "turnId").equals(message.turnId)
                    && text(item, "conversationId").equals(text(detail, "conversationId"))
                    && text(item, "visibility").equals("customer_visible")) items.add(item);
        items.sort(
                (a, b) -> {
                    int c = compare(uint(a.get("position")), uint(b.get("position")));
                    return c == 0 ? text(a, "id").compareTo(text(b, "id")) : c;
                });
        boolean redacted = contentRedacted;
        JsonNode answer = null;
        for (JsonNode item : items) {
            JsonNode data = parse(item.get("data"));
            redacted |= data.path("contentRedacted").asBoolean();
            if (text(item, "kind").equals("assistant_message") && !Projector.blocks(data).isEmpty())
                answer = item;
        }
        ArrayNode process = Json.array();
        if (!redacted)
            for (JsonNode item : items) {
                String type = text(item, "kind");
                if (item == answer || type.equals("user_message")) continue;
                JsonNode data = parse(item.get("data")),
                        part = data.path("part"),
                        state =
                                part.path("state").isObject()
                                        ? part.path("state")
                                        : data.path("state");
                ObjectNode payload = Json.object();
                String kind;
                if (type.equals("reasoning")) {
                    kind = "reasoning";
                    String value = first(data, "text", "content");
                    if (data.path("content").isArray()) {
                        StringBuilder b = new StringBuilder();
                        for (JsonNode p : data.path("content"))
                            b.append(p.isTextual() ? p.asText() : text(p, "text"));
                        value = b.toString();
                    }
                    payload.put("text", value);
                } else if (type.equals("tool_call")) {
                    kind = "tool";
                    payload.put(
                            "name",
                            fallback(
                                    first(part, "tool", "name", "toolName", "toolCallName"),
                                    first(data, "tool", "name", "toolName", "toolCallName")));
                    for (String key : new String[] {"input", "output", "error"}) {
                        JsonNode value = state.get(key);
                        if (value == null) value = part.get(key);
                        if (value == null) value = data.get(key);
                        if (value == null && key.equals("output")) {
                            value = data.get("result");
                            if (value == null && text(data, "type").equals("TOOL_CALL_RESULT"))
                                value = data.get("content");
                        }
                        if (value != null) payload.set(key, value);
                    }
                } else if (type.equals("assistant_message") || type.equals("interjection")) {
                    kind = "progress_text";
                    payload.set("blocks", Json.tree(Projector.blocks(data)));
                } else if (type.equals("interaction_card")) {
                    kind = "interaction";
                    if (data.path("id").isTextual()) payload.set("interactionId", data.get("id"));
                } else if (type.equals("error")) {
                    kind = "error";
                    payload.put("text", first(data, "message", "text"));
                } else if (type.equals("artifact") || type.equals("file_change")) {
                    kind = type;
                    payload.put("text", text(data, "text"));
                } else continue;
                payload.put("kind", kind);
                String status = fallback(text(item, "status"), text(state, "status"));
                if (status.equals("streaming")) status = "running";
                if (status.equals("error")) status = "failed";
                if (!Arrays.asList(
                                "running",
                                "completed",
                                "failed",
                                "cancelled",
                                "interrupted",
                                "pending")
                        .contains(status)) status = "unknown";
                ObjectNode row =
                        object(
                                "itemId",
                                item.path("id"),
                                "messageId",
                                message.messageId,
                                "turnId",
                                message.turnId,
                                "memberId",
                                message.sender == null ? null : message.sender.memberId,
                                "order",
                                uint(item.get("position")),
                                "revision",
                                item.hasNonNull("updatedAt")
                                        ? uint(item.get("updatedAt"))
                                        : message.revision,
                                "state",
                                status,
                                "kind",
                                kind,
                                "payload",
                                payload);
                String call = fallback(text(data, "toolCallId"), text(part, "callID"));
                if (!call.isEmpty()) row.put("toolCallId", call);
                JsonNode timing = timing(state.isObject() ? state : data);
                if (timing.size() > 0) row.set("timing", timing);
                process.add(row);
            }
        ObjectNode coverage =
                redacted
                        ? object("state", "partial", "reasonCode", "CONTENT_REDACTED")
                        : authoritative
                                ? object("state", "complete")
                                : object(
                                        "state",
                                        "partial",
                                        "reasonCode",
                                        "SOURCE_COVERAGE_NOT_PROVEN");
        JsonNode blocks =
                redacted
                        ? Json.array()
                        : answer == null
                                ? Json.tree(message.blocks)
                                : Json.tree(Projector.blocks(parse(answer.get("data"))));
        ObjectNode safe = (ObjectNode) Json.tree(message);
        if (redacted) safe.set("blocks", Json.array());
        ObjectNode result =
                object(
                        "schemaVersion",
                        "1",
                        "message",
                        safe,
                        "snapshotRevision",
                        hash(Json.tree(Arrays.asList(message.revision, detail)))
                                .replace("sha256:", ""),
                        "answer",
                        object(
                                "state",
                                redacted
                                        ? "none"
                                        : answer != null && message.state.equals("completed")
                                                ? "final"
                                                : answer != null
                                                        ? "partial"
                                                        : authoritative && blocks.size() == 0
                                                                ? "none"
                                                                : "unknown",
                                "itemIds",
                                answer == null
                                        ? Collections.emptyList()
                                        : Collections.singletonList(text(answer, "id")),
                                "blocks",
                                blocks,
                                "coverage",
                                coverage),
                        "process",
                        object("items", process, "nextCursor", null, "coverage", coverage));
        if (message.timing != null) result.set("timing", Json.tree(message.timing));
        return result;
    }

    public static ObjectNode timing(JsonNode data) {
        JsonNode value = data.path("time").isObject() ? data.path("time") : data;
        ObjectNode out = Json.object();
        String start = first(value, "start", "startedAt"),
                end = first(value, "end", "finishedAt"),
                duration = text(value, "durationMs");
        try {
            if (!start.isEmpty()) out.put("startedAt", uint(Json.tree(start)));
            if (!end.isEmpty()) out.put("finishedAt", uint(Json.tree(end)));
            if (!duration.isEmpty()) out.put("durationMs", uint(Json.tree(duration)));
            else if (!start.isEmpty() && !end.isEmpty() && compare(end, start) >= 0)
                out.put(
                        "durationMs",
                        new java.math.BigInteger(end)
                                .subtract(new java.math.BigInteger(start))
                                .toString());
        } catch (BusinessException ignored) {
            return Json.object();
        }
        return out;
    }
}
