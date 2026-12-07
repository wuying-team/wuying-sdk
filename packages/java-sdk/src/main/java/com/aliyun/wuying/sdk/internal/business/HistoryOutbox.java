package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import java.io.ByteArrayOutputStream;
import java.util.*;

/** Bounded scratch assembler. It never advances a business/transport checkpoint. */
final class HistoryOutbox {
    private final String root, machine, group;
    private final Map<String, JsonNode> chunks = new LinkedHashMap<>();

    HistoryOutbox(String root, String machine, String group, JsonNode saved) {
        this.root = root;
        this.machine = machine;
        this.group = group;
        if (saved != null && saved.isObject())
            saved.fields().forEachRemaining(e -> chunks.put(e.getKey(), e.getValue().deepCopy()));
    }

    ObjectNode saved() {
        ObjectNode out = Json.object();
        chunks.forEach(out::set);
        return out;
    }

    boolean complete() {
        return chunks.isEmpty();
    }

    List<JsonNode> accept(JsonNode record) {
        if (!text(record, "senderUserId").equals(machine)) return Collections.emptyList();
        JsonNode envelope = record.path("data");
        String type = text(envelope, "type");
        // Other message types are not Gateway outbox facts.
        if (!type.startsWith(Replica.OUTBOX)) return Collections.emptyList();
        if (!text(envelope, "rootConversationId").equals(root)
                || !text(envelope, "machineId").equals(machine)) throw error("FORBIDDEN");
        if (type.equals(Replica.OUTBOX + ".chunk")) {
            int count = envelope.path("count").asInt(), index = envelope.path("index").asInt(-1);
            String sha = text(envelope, "sha256"),
                    id = uint(envelope.get("outboxId")),
                    source = text(envelope, "source");
            if (count < 2
                    || count > 64
                    || index < 0
                    || index >= count
                    || !sha.matches("[a-f0-9]{64}")
                    || !text(envelope, "encoding").equals("base64")
                    || !Arrays.asList("store", "hub", "agent").contains(source))
                throw error("PROTOCOL_ERROR");
            decode(text(envelope, "data"));
            String prefix = hash(Json.tree(Arrays.asList(id, source, sha))) + "/",
                    key = prefix + index;
            JsonNode prior = chunks.get(key);
            if (prior != null && !Json.same(prior, envelope)) throw error("PROTOCOL_ERROR");
            chunks.put(key, envelope.deepCopy());
            if (chunks.size() > 1024 || Json.bytes(saved()).length > 4 * 1024 * 1024)
                throw error("OVERLOADED");
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            for (int i = 0; i < count; i++) {
                JsonNode part = chunks.get(prefix + i);
                if (part == null) return Collections.emptyList();
                if (part.path("count").asInt() != count
                        || !text(part, "machineId").equals(machine)
                        || !text(part, "rootConversationId").equals(root))
                    throw error("PROTOCOL_ERROR");
                byte[] data = decode(text(part, "data"));
                bytes.write(data, 0, data.length);
                if (bytes.size() > 1000000) throw error("OVERLOADED");
            }
            if (!Json.hash(bytes.toByteArray()).substring(7).equals(sha))
                throw error("PROTOCOL_ERROR");
            envelope = Json.parse(bytes.toByteArray());
            if (!text(envelope, "type").equals(Replica.OUTBOX)
                    || !text(envelope, "rootConversationId").equals(root)
                    || !text(envelope, "machineId").equals(machine)
                    || !text(envelope.path("row"), "ID").equals(id)
                    || !text(envelope.path("row"), "Source").equals(source))
                throw error("PROTOCOL_ERROR");
            for (int i = 0; i < count; i++) chunks.remove(prefix + i);
            type = Replica.OUTBOX;
        }
        List<JsonNode> rows = new ArrayList<>();
        if (type.equals(Replica.OUTBOX)) rows.add(envelope.path("row"));
        else if (type.equals(Replica.OUTBOX + ".batch")
                && envelope.path("rows").isArray()
                && envelope.path("rows").size() >= 2
                && envelope.path("rows").size() <= 50) envelope.path("rows").forEach(rows::add);
        else throw error("PROTOCOL_ERROR");
        String previous = "0", source = "";
        for (JsonNode row : rows) {
            String id = uint(row.get("ID"));
            if (compare(id, previous) <= 0
                    || !text(row, "RootConversationID").equals(root)
                    || !text(row, "GroupID").isEmpty() && !text(row, "GroupID").equals(group)
                    || !source.isEmpty() && !source.equals(text(row, "Source"))
                    || !row.path("Payload").isTextual()) throw error("PROTOCOL_ERROR");
            source = text(row, "Source");
            previous = id;
        }
        return rows;
    }

    private static byte[] decode(String value) {
        try {
            byte[] bytes = Base64.getDecoder().decode(value);
            if (bytes.length < 1
                    || bytes.length > 18 * 1024
                    || !Base64.getEncoder().encodeToString(bytes).equals(value))
                throw error("PROTOCOL_ERROR");
            return bytes;
        } catch (IllegalArgumentException e) {
            throw error("PROTOCOL_ERROR");
        }
    }
}
