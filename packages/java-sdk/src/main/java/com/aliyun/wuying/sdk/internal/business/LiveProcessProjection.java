package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import java.nio.charset.StandardCharsets;
import java.util.*;

/**
 * One authorized root. Live progress is ephemeral and never establishes Turn terminal or write
 * authority.
 */
public final class LiveProcessProjection {
    private final String runtime, root;
    private String epoch = UUID.randomUUID().toString();
    private long revision, liveRevision;
    private int bytes, seenBytes;
    private boolean unavailable, limited;
    private final LinkedHashMap<String, ObjectNode> items = new LinkedHashMap<>();
    private final LinkedHashMap<String, String> seen = new LinkedHashMap<>();
    private final Map<String, String> arguments = new HashMap<>();
    private final Map<String, JsonNode> anchors = new HashMap<>();
    private final Set<String> blocked = new HashSet<>(),
            blockedRuns = new HashSet<>(),
            answered = new HashSet<>();
    private final Map<String, Long> counters = new LinkedHashMap<>();

    public LiveProcessProjection(String runtime, String root) {
        this.runtime = runtime;
        this.root = root;
        for (String key :
                new String[] {
                    "received",
                    "accepted",
                    "duplicates",
                    "rejected",
                    "gaps",
                    "reasoning",
                    "tools",
                    "recoveries"
                }) counters.put(key, 0L);
    }

    private void count(String name) {
        counters.put(name, Math.min(1000000L, counters.get(name) + 1));
    }

    public synchronized void withdraw() {
        unavailable = true;
        items.clear();
        seen.clear();
        arguments.clear();
        anchors.clear();
        blocked.clear();
        blockedRuns.clear();
        answered.clear();
        bytes = 0;
        seenBytes = 0;
        epoch = UUID.randomUUID().toString();
        liveRevision = 0;
        revision++;
    }

    public synchronized void reset() {
        withdraw();
        unavailable = false;
    }

    public synchronized void gap() {
        count("gaps");
        epoch = UUID.randomUUID().toString();
        liveRevision = 0;
        revision++;
        arguments.clear();
        for (ObjectNode item : items.values())
            if (text(item, "state").equals("running")) {
                item.put("state", "unknown");
                item.set("coverage", object("state", "partial", "reasonCode", "STREAM_GAP"));
            }
    }

    public synchronized void accept(JsonNode row, boolean live) {
        count("received");
        if (unavailable || !text(row, "RootConversationID").equals(root)) {
            count("rejected");
            return;
        }
        JsonNode p = Projector.payload(row);
        String source = text(row, "Source"),
                type = text(row, "DataType"),
                owner = text(p, "conversation_id"),
                run = text(p, "run_id");
        if (source.equals("store")) {
            if (type.equals("conversation")
                    && text(p, "conversation_id").equals(root)
                    && (text(p, "op").equals("delete") || !number(p, "deleted_at").equals("0"))) {
                unavailable = true;
                items.clear();
                arguments.clear();
                bytes = 0;
                revision++;
                return;
            }
            if (type.equals("conversation_message")) {
                String id = text(p, "id");
                if (text(p, "op").equals("delete")
                        || !number(p, "deleted_at").equals("0")
                        || p.path("content_redacted").asBoolean()
                        || parse(p.get("summary_output_json"))
                                .path("contentRedacted")
                                .asBoolean()) {
                    if (blocked.size() >= 2048) {
                        unavailable = true;
                        items.clear();
                        bytes = 0;
                        return;
                    }
                    blocked.add(id);
                    JsonNode prior = anchors.get(id);
                    String
                            ownerId =
                                    fallback(
                                            text(p, "source_conversation_id"),
                                            prior == null ? owner : text(prior, "owner")),
                            turn =
                                    fallback(
                                            text(p, "turn_id"),
                                            prior == null ? "" : text(prior, "turn"));
                    if (!ownerId.isEmpty() && !turn.isEmpty()) {
                        if (blockedRuns.size() >= 2048) {
                            unavailable = true;
                            items.clear();
                            bytes = 0;
                            return;
                        }
                        blockedRuns.add(hash(Json.tree(Arrays.asList(ownerId, turn))));
                        for (Iterator<Map.Entry<String, ObjectNode>> it =
                                        items.entrySet().iterator();
                                it.hasNext(); ) {
                            ObjectNode item = it.next().getValue();
                            if (text(item, "sourceConversationId").equals(ownerId)
                                    && text(item, "runId").equals(turn)) {
                                bytes -= Json.bytes(item).length;
                                it.remove();
                            }
                        }
                    }
                    removeMessage(id);
                } else if (!id.isEmpty() && !text(p, "turn_id").isEmpty()) {
                    if (anchors.size() >= 2048 && !anchors.containsKey(id)) {
                        limited = true;
                        return;
                    }
                    anchors.put(
                            id,
                            object(
                                    "owner",
                                    fallback(text(p, "source_conversation_id"), owner),
                                    "turn",
                                    p.path("turn_id"),
                                    "member",
                                    p.path("member_id")));
                }
            }
            return;
        }
        JsonNode body = p.path("body");
        if (blockedRuns.contains(hash(Json.tree(Arrays.asList(owner, run))))) {
            count("rejected");
            return;
        }
        if (!source.equals("hub")
                || !type.equals("hub_frame")
                || !text(p, "visibility").equals("public")
                || owner.isEmpty()
                || run.isEmpty()
                || !text(body, "type").equals(text(p, "frame_type"))) {
            count("rejected");
            return;
        }
        if (!p.hasNonNull("sequence") || !text(p, "sequence").matches("[1-9][0-9]{0,19}")) {
            count("rejected");
            return;
        }
        String sequence = uint(p.get("sequence")),
                identity = hash(Json.tree(Arrays.asList(owner, run, sequence))),
                fingerprint = hash(p);
        String previous = seen.get(identity);
        if (previous != null) {
            if (previous.equals(fingerprint)) count("duplicates");
            else gap();
            return;
        }
        if (seen.size() >= 2048 || seenBytes + identity.length() + fingerprint.length() > 1048576) {
            Map.Entry<String, String> first = seen.entrySet().iterator().next();
            seenBytes -= first.getKey().length() + first.getValue().length();
            seen.remove(first.getKey());
        }
        seen.put(identity, fingerprint);
        seenBytes += identity.length() + fingerprint.length();
        String event = text(body, "type"),
                wire =
                        fallback(
                                first(body, "toolCallId", "messageId", "id"),
                                first(body.path("value"), "toolCallId", "messageId", "id"));
        if (event.equals("RUN_STARTED")) return;
        if (event.equals("RUN_FINISHED") || event.equals("RUN_ERROR")) {
            for (ObjectNode item : items.values())
                if (text(item, "sourceConversationId").equals(owner)
                        && text(item, "runId").equals(run)
                        && text(item, "state").equals("running")) {
                    item.put("state", event.equals("RUN_ERROR") ? "failed" : "unknown");
                    item.put("revision", String.valueOf(++revision));
                }
            return;
        }
        boolean custom =
                event.equals("CUSTOM") && text(body, "name").equals("agent-gateway.tool.v1");
        boolean snapshot =
                event.equals("ACTIVITY_SNAPSHOT")
                        && (text(body, "activityType").equals("agent-gateway.tool-activity.v1")
                                || text(body, "activity_type").equals("agent-gateway.tool-activity.v1"));
        JsonNode data = snapshot ? body.path("content") : custom ? body.path("value") : body;
        if (custom) wire = first(data, "toolCallId", "id");
        if (snapshot) wire = first(data, "toolCallId", "tool_call_id");
        if (wire.isEmpty() || wire.length() > 256) {
            count("rejected");
            return;
        }
        String kind =
                event.startsWith("TOOL_CALL_") || custom || snapshot
                        ? "tool"
                        : event.startsWith("REASONING_") || event.startsWith("THINKING_")
                                ? "reasoning"
                                : event.startsWith("TEXT_MESSAGE_") ? "progress_text" : "";
        if (kind.isEmpty()) {
            count("rejected");
            return;
        }
        String key = hash(Json.tree(Arrays.asList(owner, run, kind, wire)));
        ObjectNode old = items.get(key),
                item =
                        old == null
                                ? object(
                                        "processId",
                                        key,
                                        "sourceConversationId",
                                        owner,
                                        "runId",
                                        run,
                                        "scope",
                                        "unknown",
                                        "order",
                                        sequence,
                                        "orderDomain",
                                        "hub",
                                        "kind",
                                        kind,
                                        "state",
                                        "running",
                                        "payload",
                                        object("kind", kind),
                                        "coverage",
                                        object(
                                                "state",
                                                "partial",
                                                "reasonCode",
                                                "LIVE_OBSERVATION"))
                                : old.deepCopy();
        String previousArgs = arguments.get(key);
        ObjectNode payload = (ObjectNode) item.path("payload");
        if (kind.equals("tool")) {
            item.put("toolCallId", wire);
            String name = first(data, "toolCallName", "toolName", "name");
            if (!name.isEmpty()) payload.put("name", name);
            if (event.equals("TOOL_CALL_ARGS")) {
                String args = arguments.getOrDefault(key, "") + text(data, "delta");
                if (args.getBytes(StandardCharsets.UTF_8).length > 262144) {
                    limited = true;
                    count("rejected");
                    arguments.remove(key);
                    return;
                }
                arguments.put(key, args);
                JsonNode input = completeJson(args);
                if (input != null) payload.set("input", input);
                else {
                    payload.remove("input");
                    payload.put("inputText", args);
                }
            }
            if (event.equals("TOOL_CALL_RESULT") || custom || snapshot) {
                for (String field : new String[] {"input", "output", "error"})
                    if (data.has(field)) payload.set(field, data.get(field));
                if (data.has("content") && !payload.has("output"))
                    payload.set("output", data.get("content"));
                String state = first(data, "status", "state");
                if (snapshot) {
                    if (!state.isEmpty()) item.put("state", toolState(state));
                    if (data.hasNonNull("error")) item.put("state", "failed");
                } else {
                    if (state.isEmpty())
                        state =
                                payload.hasNonNull("error")
                                        ? "failed"
                                        : payload.has("output") ? "completed" : "unknown";
                    item.put("state", toolState(state));
                }
                if (!snapshot
                        || Arrays.asList("completed", "failed", "cancelled", "interrupted")
                                .contains(text(item, "state"))) arguments.remove(key);
            }
            if (event.equals("TOOL_CALL_END")) {
                JsonNode input = completeJson(arguments.getOrDefault(key, ""));
                if (input != null) payload.set("input", input);
                payload.remove("inputText");
            }
            if (old == null) count("tools");
        } else {
            String delta = first(data, "delta", "text", "content");
            boolean end = event.endsWith("_END");
            String content = text(payload, "text");
            if (!end) payload.put("text", event.endsWith("_START") ? content : content + delta);
            if (end) item.put("state", "completed");
            if (old == null && kind.equals("reasoning")) count("reasoning");
        }
        item.put("wireId", wire);
        bind(item, owner, run, wire);
        if (blocked.contains(text(item, "messageId"))
                || answered.contains(text(item, "canonicalItemId"))) {
            count("rejected");
            return;
        }
        int length = Json.bytes(item).length, oldLength = old == null ? 0 : Json.bytes(old).length;
        int pendingBytes = 0;
        for (String value : arguments.values())
            pendingBytes += value.getBytes(StandardCharsets.UTF_8).length;
        if (length > 262144
                || items.size() >= 1024 && old == null
                || bytes - oldLength + length + pendingBytes > 7 * 1024 * 1024) {
            limited = true;
            count("rejected");
            if (previousArgs == null) arguments.remove(key);
            else arguments.put(key, previousArgs);
            return;
        }
        item.put("revision", String.valueOf(++revision));
        if (live) {
            item.set(
                    "liveProgress",
                    object("generation", epoch, "revision", String.valueOf(++liveRevision)));
        }
        items.put(key, item);
        bytes = bytes - oldLength + Json.bytes(item).length;
        count("accepted");
    }

    private void bind(ObjectNode item, String owner, String run, String wire) {
        for (Map.Entry<String, JsonNode> a : anchors.entrySet())
            if (text(a.getValue(), "owner").equals(owner)
                    && text(a.getValue(), "turn").equals(run)) {
                item.put("turnId", run);
                item.put("scope", "turn");
                if (!text(a.getValue(), "member").isEmpty())
                    item.put("memberId", text(a.getValue(), "member"));
            }
    }

    public synchronized void presentation(JsonNode presentation) {
        JsonNode message = presentation.path("message");
        String id = text(message, "messageId");
        if (!text(message, "conversationId").equals(root)
                || id.isEmpty()
                || blocked.contains(id)
                || unavailable) return;
        String turn = text(message, "turnId");
        JsonNode process = presentation.path("process");
        for (JsonNode raw : process.path("items")) {
            String source = root;
            for (JsonNode anchor : anchors.values())
                if (text(anchor, "turn").equals(turn)) source = text(anchor, "owner");
            String canonical = text(raw, "itemId"), call = text(raw, "toolCallId");
            String matched = null;
            for (Map.Entry<String, ObjectNode> existing : items.entrySet()) {
                ObjectNode item = existing.getValue();
                String wire = text(item, "wireId"),
                        normalized =
                                wire.matches("^(msg|tool|perm|ques)_.*") ? wire : "msg_" + wire;
                String base = source + ":" + normalized;
                if ((!call.isEmpty() && text(item, "toolCallId").equals(call)
                                || canonical.equals(base)
                                || canonical.equals(base + "~" + turn))
                        && text(item, "sourceConversationId").equals(source)
                        && text(item, "runId").equals(turn)) matched = existing.getKey();
            }
            ObjectNode item =
                    matched == null
                            ? object(
                                    "processId",
                                    hash(Json.tree(Arrays.asList(source, turn, canonical))),
                                    "sourceConversationId",
                                    source,
                                    "runId",
                                    turn)
                            : items.get(matched).deepCopy();
            if (item.hasNonNull("canonicalRevision")
                    && compare(text(item, "canonicalRevision"), text(raw, "revision")) > 0)
                continue;
            item.put("scope", "message")
                    .put("messageId", id)
                    .put("turnId", turn)
                    .put("canonicalItemId", canonical)
                    .put("canonicalRevision", text(raw, "revision"))
                    .put("orderDomain", "canonical");
            for (String field :
                    new String[] {
                        "memberId", "order", "kind", "state", "payload", "timing", "toolCallId"
                    }) if (raw.hasNonNull(field)) item.set(field, raw.get(field));
            item.set("coverage", process.path("coverage"));
            item.put("revision", String.valueOf(++revision));
            String key = matched == null ? text(item, "processId") : matched;
            ObjectNode old = items.get(key);
            int size = Json.bytes(item).length;
            if (size <= 262144
                    && (old != null || items.size() < 1024)
                    && bytes - (old == null ? 0 : Json.bytes(old).length) + size
                            <= 7 * 1024 * 1024) {
                items.put(key, item);
                bytes = bytes - (old == null ? 0 : Json.bytes(old).length) + size;
            } else limited = true;
        }
        if (text(presentation.path("answer"), "state").equals("final")) {
            for (JsonNode answer : presentation.path("answer").path("itemIds")) {
                if (answered.size() >= 2048) {
                    limited = true;
                    break;
                }
                answered.add(answer.asText());
            }
            for (Iterator<Map.Entry<String, ObjectNode>> i = items.entrySet().iterator();
                    i.hasNext(); ) {
                ObjectNode item = i.next().getValue();
                if (answered.contains(text(item, "canonicalItemId"))
                        && text(item, "messageId").equals(id)) {
                    bytes -= Json.bytes(item).length;
                    i.remove();
                }
            }
        }
        count("recoveries");
    }

    public synchronized LiveProcessSnapshot snapshot() {
        ObjectNode diagnostics = Json.object();
        counters.forEach(diagnostics::put);
        diagnostics.put("limited", limited);
        List<JsonNode> result = new ArrayList<>(items.values());
        result.sort(
                (a, b) -> {
                    int c =
                            text(a, "orderDomain").equals(text(b, "orderDomain"))
                                    ? compare(text(a, "order"), text(b, "order"))
                                    : text(a, "orderDomain").compareTo(text(b, "orderDomain"));
                    return c == 0 ? text(a, "processId").compareTo(text(b, "processId")) : c;
                });
        return Json.convert(
                object(
                        "runtimeId",
                        runtime,
                        "conversationId",
                        root,
                        "schemaVersion",
                        "1",
                        "revision",
                        String.valueOf(revision),
                        "liveProgress",
                        object("generation", epoch, "revision", String.valueOf(liveRevision)),
                        "items",
                        result,
                        "coverage",
                        object(
                                "state",
                                "partial",
                                "reasonCode",
                                unavailable
                                        ? "CONTENT_UNAVAILABLE"
                                        : limited ? "DISPLAY_BUDGET" : "LIVE_OBSERVATION"),
                        "diagnostics",
                        diagnostics),
                LiveProcessSnapshot.class);
    }

    private void removeMessage(String id) {
        for (Iterator<Map.Entry<String, ObjectNode>> i = items.entrySet().iterator();
                i.hasNext(); ) {
            ObjectNode item = i.next().getValue();
            if (text(item, "messageId").equals(id)) {
                bytes -= Json.bytes(item).length;
                i.remove();
            }
        }
        revision++;
    }

    private static String toolState(String value) {
        if (Arrays.asList("completed", "complete", "success", "done", "succeeded", "ok")
                .contains(value)) return "completed";
        if (Arrays.asList("error", "failed", "failure", "errored").contains(value)) return "failed";
        if (Arrays.asList("cancelled", "canceled", "aborted", "cancel").contains(value))
            return "cancelled";
        return Arrays.asList("running", "streaming", "pending", "interrupted").contains(value)
                ? value.equals("streaming") ? "running" : value
                : "unknown";
    }

    static JsonNode completeJson(String value) {
        if (value == null || value.trim().isEmpty()) return null;
        String s = value.trim();
        if (s.charAt(0) != '{' && s.charAt(0) != '[') return null;
        int depth = 0;
        boolean quoted = false, escaped = false;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (quoted) {
                if (escaped) escaped = false;
                else if (c == '\\') escaped = true;
                else if (c == '"') quoted = false;
                else if (c < 32) return null;
            } else if (c == '"') quoted = true;
            else if (c == '{' || c == '[') {
                if (++depth > 64) return null;
            } else if (c == '}' || c == ']') {
                if (--depth == 0 && i != s.length() - 1) return null;
                if (depth < 0) return null;
            }
        }
        if (quoted || depth != 0) return null;
        try {
            return Json.parse(s.getBytes(StandardCharsets.UTF_8));
        } catch (BusinessException e) {
            return null;
        }
    }
}
