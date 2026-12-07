package com.aliyun.wuying.sdk.internal.protocol;

import static com.aliyun.wuying.sdk.internal.protocol.FrameRules.*;

import com.fasterxml.jackson.databind.JsonNode;

import java.math.BigInteger;

/** Frozen agmsg/v1 syntax, including on_demand and replay_v1 negotiation. */
public final class AgMessageCodec {
    public static final int MAX_FRAME_BYTES = 204800;
    public static final int MAX_DATA_BYTES = 32768;
    private static final String INVALID = "INVALID_ARGUMENT";
    private static final JsonNode SPEC = resource("/protocol/agmsg-frames.json");

    private AgMessageCodec() {}

    public static JsonNode decode(byte[] raw, boolean outbound) {
        JsonNode f = Json.parse(raw, MAX_FRAME_BYTES, INVALID, true);
        String type = text(f, "t", INVALID);
        base(f, type, SPEC, outbound, INVALID, "t");
        switch (type) {
            case "hello":
            case "welcome":
                handshake(f, type.equals("hello"));
                break;
            case "ping":
            case "pong":
                integer(f, "tsMs", INVALID);
                break;
            case "publish":
            case "publish_result":
                text(f, "frameId", INVALID);
                ids(f);
                text(f, "clientMessageId", INVALID);
                deliveryClass(f);
                streamField(f, true);
                if (type.equals("publish")) {
                    data(f.get("data"));
                } else {
                    text(f, "serverMessageId", INVALID);
                    bool(f, "persisted", INVALID);
                    one(
                            text(f, "state", INVALID),
                            INVALID,
                            "persisted",
                            "accepted",
                            "internal",
                            "unknown");
                    sequence(f, false);
                }
                break;
            case "delivery":
                require(group(text(f, "groupId", INVALID)), INVALID);
                for (String key : new String[] {"messageId", "clientMessageId", "senderUserId"}) {
                    bounded(text(f, key, INVALID), 1, 128, INVALID);
                }
                deliveryClass(f);
                streamField(f, false);
                sequence(f, true);
                data(f.get("data"));
                break;
            case "history_get":
                text(f, "frameId", INVALID);
                require(group(text(f, "groupId", INVALID)), INVALID);
                seq(f, "afterSeq", true, INVALID);
                if (f.hasNonNull("maxRecords")) {
                    range(integer(f, "maxRecords", INVALID), 1, 500);
                }
                break;
            case "history_page":
                text(f, "frameId", INVALID);
                require(group(text(f, "groupId", INVALID)), INVALID);
                seq(f, "snapshotMaxSeq", true, INVALID);
                seq(f, "nextAfterSeq", true, INVALID);
                bool(f, "more", INVALID);
                JsonNode records = f.get("records");
                require(records != null && records.isArray() && records.size() <= 500, INVALID);
                for (JsonNode row : records) {
                    historyRecord(row);
                }
                break;
            case "publish_state_get":
                text(f, "frameId", INVALID);
                text(f, "clientMessageId", INVALID);
                optionalText(f, "groupId", INVALID);
                break;
            case "call":
            case "call_result":
                text(f, "frameId", INVALID);
                require(contains(SPEC.get("operations"), text(f, "operation", INVALID)), INVALID);
                object(f.get(type.equals("call") ? "request" : "result"), INVALID);
                if (f.hasNonNull("proof")) {
                    JsonNode proof = f.get("proof");
                    object(proof, INVALID);
                    for (String key :
                            new String[] {"controller", "issuedAtMs", "nonce", "signature"}) {
                        require(proof.has(key), INVALID);
                    }
                }
                break;
            case "error":
                optionalText(f, "frameId", INVALID);
                optionalText(f, "message", INVALID);
                require(contains(SPEC.get("errorCodes"), text(f, "code", INVALID)), INVALID);
                bool(f, "retryable", INVALID);
                String cid = optionalText(f, "clientMessageId", INVALID);
                if (cid != null) {
                    bounded(cid, 0, 128, INVALID);
                }
                break;
            case "group_changed":
                require(group(text(f, "groupId", INVALID)), INVALID);
                one(text(f, "event", INVALID), INVALID, "joined", "removed", "closed");
                range(integer(f, "membershipGeneration", INVALID), 1, Long.MAX_VALUE);
                range(integer(f, "memberRevision", INVALID), 1, Long.MAX_VALUE);
                range(integer(f, "joinedAtMs", INVALID), 0, Long.MAX_VALUE);
                break;
            default:
                throw Json.invalid(INVALID);
        }
        return f;
    }

    public static byte[] encode(JsonNode frame) {
        byte[] bytes = Json.bytes(frame);
        decode(bytes, true);
        return bytes;
    }

    public static boolean group(String id) {
        return id != null && id.startsWith("agv_") && id.length() > 4;
    }

    public static boolean conversation(String id) {
        return id != null && id.startsWith("agc_") && id.length() > 4;
    }

    public static String conversationFor(String groupId) {
        require(group(groupId), INVALID);
        return "agc_" + groupId.substring(4);
    }

    public static void data(JsonNode node) {
        object(node, INVALID);
        require(!text(node, "type", INVALID).isEmpty(), INVALID);
        require(Json.canonical(node).length <= MAX_DATA_BYTES, "DATA_TOO_LARGE");
    }

    private static void range(long number, long min, long max) {
        require(number >= min && number <= max, INVALID);
    }

    private static void deliveryClass(JsonNode f) {
        one(text(f, "deliveryClass", INVALID), INVALID, "durable", "transient");
    }

    private static void ids(JsonNode f) {
        String g = optionalText(f, "groupId", INVALID),
                c = optionalText(f, "conversationId", INVALID);
        require(g != null || c != null, INVALID);
        require(g == null || group(g), INVALID);
        require(c == null || conversation(c), INVALID);
    }

    private static void sequence(JsonNode f, boolean delivery) {
        require(f.has("seq"), INVALID);
        if (f.path("deliveryClass").asText().equals("transient")) {
            require(f.get("seq").isNull() && !f.path("persisted").asBoolean(false), INVALID);
        } else if (f.get("seq").isNull()) {
            require(!delivery && !f.path("state").asText().equals("persisted"), INVALID);
        } else {
            seq(f, "seq", true, INVALID);
        }
    }

    private static void historyRecord(JsonNode r) {
        fields(r, INVALID, "seq", "messageId", "clientMessageId", "senderUserId", "data");
        seq(r, "seq", true, INVALID);
        for (String key : new String[] {"messageId", "senderUserId"}) {
            bounded(text(r, key, INVALID), 1, 128, INVALID);
        }
        if (r.has("clientMessageId")) {
            bounded(text(r, "clientMessageId", INVALID), 1, 128, INVALID);
        }
        data(r.get("data"));
    }

    private static void handshake(JsonNode f, boolean hello) {
        if (f.has("clientInfo")) {
            clientInfo(f.get("clientInfo"));
        }
        if (f.has("groupSyncMode")) {
            require(text(f, "groupSyncMode", INVALID).equals("on_demand"), INVALID);
            if (f.has("receiveGroupMessages")) {
                require(bool(f, "receiveGroupMessages", INVALID), INVALID);
            }
        }
        require(f.has("identityKind") == f.has("receiveGroupMessages"), INVALID);
        if (f.has("identityKind")) {
            one(text(f, "identityKind", INVALID), INVALID, "human", "desktop");
            bool(f, "receiveGroupMessages", INVALID);
        }
        if (f.has("durableBatchMode")) {
            require(
                    text(f, "durableBatchMode", INVALID).equals("ordered_v1")
                            && text(f, "identityKind", INVALID).equals("desktop"),
                    INVALID);
        }
        if (f.has("durableBatchOwnerUserId"))
            bounded(text(f, "durableBatchOwnerUserId", INVALID), 1, 128, INVALID);
        if (f.has("streamMode")) {
            require(text(f, "streamMode", INVALID).equals("replay_v1"), INVALID);
        }
        require(integer(f, "v", INVALID) == 1, "UNSUPPORTED_VERSION");
        require(text(f, "capability", INVALID).equals("virtual_group_v1"), INVALID);
        if (hello) {
            text(f, "clientInstanceId", INVALID);
            one(text(f, "runForm", INVALID), INVALID, "web", "agent_gateway", "mindcenter");
            JsonNode auth = f.get("auth");
            fields(auth, INVALID, "token", "userId", "platformId");
            bounded(text(auth, "token", INVALID), 1, 4096, INVALID);
            if (auth.has("userId")) {
                bounded(text(auth, "userId", INVALID), 1, 128, INVALID);
            }
            if (auth.has("platformId")) {
                range(integer(auth, "platformId", INVALID), 0, Integer.MAX_VALUE);
            }
        } else {
            bounded(text(f, "sessionId", INVALID), 1, 128, INVALID);
            bounded(text(f, "userId", INVALID), 1, 128, INVALID);
            integer(f, "platformId", INVALID);
            integer(f, "serverTimeMs", INVALID);
            for (String key : new String[] {"clientType", "runForm"}) {
                String v = optionalText(f, key, INVALID);
                if (v != null) {
                    bounded(v, 0, 128, INVALID);
                }
            }
        }
    }

    private static void streamField(JsonNode f, boolean requireGroup) {
        if (!f.has("stream")) {
            return;
        }
        require(f.path("deliveryClass").asText().equals("transient"), INVALID);
        stream(f.get("stream"));
        if (requireGroup) {
            require(group(optionalText(f, "groupId", INVALID)), INVALID);
        }
    }

    public static void stream(JsonNode meta) {
        fields(meta, INVALID, "id", "phase", "seq", "issuedAtMs");
        require(text(meta, "id", INVALID).matches("[A-Za-z0-9._:-]{1,128}"), INVALID);
        String phase = text(meta, "phase", INVALID);
        one(phase, INVALID, "start", "delta", "end");
        String sequence = text(meta, "seq", INVALID);
        require(sequence.matches("[1-9][0-9]{0,15}"), INVALID);
        BigInteger value = new BigInteger(sequence);
        require(value.compareTo(Json.SAFE_INTEGER) <= 0, INVALID);
        require(sequence.equals("1") == phase.equals("start"), INVALID);
        range(integer(meta, "issuedAtMs", INVALID), 1, 9007199254740991L);
    }
}
