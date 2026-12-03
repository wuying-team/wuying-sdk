package com.aliyun.wuying.sdk.internal.protocol;

import static com.aliyun.wuying.sdk.internal.protocol.FrameRules.*;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/** Strict syntax for the relay/v1 wire contract frozen with the Go implementation. */
public final class RelayCodec {
    public static final int MAX_DATA_BYTES = 10485760;
    public static final int MAX_PERSIST_DATA_BYTES = 1048576;
    public static final int MAX_FRAME_BYTES = 21233664;
    private static final String P = "PROTOCOL_ERROR", I = "INVALID_ARGUMENT";
    private static final JsonNode SPEC = resource("/protocol/relay-frames.json");
    private static final JsonNode COMMON =
            resource("/protocol/relay-schema/common.json").path("$defs");
    private static final Set<String> NULL_DATA =
            new HashSet<>(
                    Arrays.asList(
                            "hello",
                            "welcome",
                            "ping",
                            "pong",
                            "ack",
                            "response_ack",
                            "delivery_release",
                            "cancel",
                            "cancel_ack",
                            "cancel_result",
                            "request_get",
                            "history_get",
                            "presence_get",
                            "presence_state"));

    private RelayCodec() {}

    public static JsonNode decode(byte[] bytes, boolean outbound) {
        JsonNode f = Json.parse(bytes, MAX_FRAME_BYTES, P, true);
        object(f, P);
        require(f.has("version"), P);
        require(
                f.get("version").isIntegralNumber()
                        && f.get("version").bigIntegerValue().equals(java.math.BigInteger.ONE),
                "UNSUPPORTED_VERSION");
        String t = text(f, "type", P);
        JsonNode allowed = SPEC.path("allowed").get(t);
        require(allowed != null, P);
        for (String key :
                new String[] {
                    "senderUserId", "requesterUserId", "opUserId", "platformId", "token"
                }) {
            require(!f.has(key) || contains(allowed, key), "FORBIDDEN");
        }
        base(f, t, SPEC, outbound, P, "version", "type", "data");
        require(f.has("data"), P);
        if (NULL_DATA.contains(t)) {
            require(f.get("data").isNull(), P);
        }
        if (t.equals("request") || t.equals("response") || t.equals("delivery")) {
            data(f.get("data"), MAX_DATA_BYTES, false);
        }
        switch (t) {
            case "hello":
                hello(f);
                break;
            case "welcome":
                welcome(f);
                break;
            case "ping":
            case "pong":
                text(f, "frameId", P);
                break;
            case "request":
            case "delivery":
                request(f, t.equals("delivery"));
                break;
            case "ack":
                text(f, "requestId", P);
                text(f, "groupId", P);
                one(text(f, "status", P), P, "accepted");
                integer(f, "acceptedAt", P);
                integer(f, "dedupExpiresAt", P);
                bool(f, "persisted", P);
                noError(f);
                break;
            case "response":
                response(f);
                break;
            case "response_ack":
                text(f, "deliveryId", P);
                optionalText(f, "requestId", P);
                one(text(f, "status", P), P, "recorded");
                break;
            case "delivery_release":
                text(f, "deliveryId", P);
                break;
            case "cancel":
                text(f, "frameId", P);
                requestId(f);
                optionalText(f, "deliveryId", P);
                one(text(f, "reason", P), P, "caller", "timeout");
                break;
            case "cancel_ack":
                text(f, "frameId", P);
                requestId(f);
                one(
                        text(f, "cancelState", P),
                        P,
                        "requested",
                        "not_started",
                        "already_finished",
                        "unknown");
                break;
            case "cancel_result":
                text(f, "deliveryId", P);
                optionalText(f, "requestId", P);
                one(text(f, "cancelState", P), P, "cancelled", "too_late", "unknown");
                break;
            case "request_get":
                text(f, "frameId", P);
                text(f, "requestId", P);
                break;
            case "request_state":
                state(f);
                break;
            case "history_get":
                text(f, "frameId", P);
                id(f, "groupId", P);
                String cursor = optionalText(f, "cursor", P);
                if (cursor != null) {
                    bounded(cursor, 0, 2048, I);
                }
                if (f.hasNonNull("limit")) {
                    range(integer(f, "limit", P), 1, 100, I);
                }
                break;
            case "history_page":
                history(f);
                break;
            case "presence_get":
                presence(f, false);
                break;
            case "presence_state":
                presence(f, true);
                break;
            case "error":
                optionalText(f, "frameId", P);
                optionalText(f, "groupId", P);
                if (f.hasNonNull("requestId")) {
                    requestId(f);
                }
                wireError(f.get("error"));
                break;
            default:
                throw Json.invalid(P);
        }
        return f;
    }

    public static byte[] encode(JsonNode f) {
        byte[] bytes = Json.bytes(f);
        decode(bytes, true);
        return bytes;
    }

    public static void data(JsonNode data, int configuredLimit, boolean persist) {
        require(data != null, P);
        int limit = configuredLimit == 0 ? MAX_DATA_BYTES : configuredLimit;
        range(limit, 1, MAX_DATA_BYTES, I);
        if (persist) {
            limit = Math.min(limit, MAX_PERSIST_DATA_BYTES);
        }
        require(Json.canonical(data).length <= limit, "DATA_TOO_LARGE");
    }

    private static void range(long n, long min, long max, String c) {
        require(n >= min && n <= max, c);
    }

    private static void id(JsonNode f, String key, String c) {
        bounded(text(f, key, c), 1, 128, c);
    }

    private static void requestId(JsonNode f) {
        require(text(f, "requestId", P).matches("[A-Za-z0-9._:-]{1,128}"), I);
    }

    private static void optionalBool(JsonNode f, String key) {
        if (f.hasNonNull(key)) {
            bool(f, key, P);
        }
    }

    private static void noError(JsonNode f) {
        require(!f.hasNonNull("error"), P);
    }

    private static void modes(JsonNode f) {
        if (f.has("deliveryDedupMode")) one(text(f, "deliveryDedupMode", P), P, "server_once_v1");
        if (f.has("requestFenceMode")) one(text(f, "requestFenceMode", P), P, "session_seq_v1");
    }

    private static void fence(JsonNode f) {
        if (!f.has("requestFence")) return;
        JsonNode value = f.get("requestFence");
        fields(value, P, "sessionId", "sequence");
        bounded(text(value, "sessionId", P), 1, 128, I);
        require(value.size() == 2, P);
        range(integer(value, "sequence", P), 1, 9007199254740991L, I);
    }

    private static void hello(JsonNode f) {
        modes(f);
        text(f, "frameId", P);
        optionalText(f, "clientInstanceId", P);
        one(text(f, "peerKind", P), P, "human", "desktop");
        if (f.has("acceptSyncRequests")) {
            bool(f, "acceptSyncRequests", P);
        }
        for (String k : new String[] {"handlerCapacity", "inboundCapacity"}) {
            if (f.hasNonNull(k)) {
                range(integer(f, k, P), 1, k.equals("handlerCapacity") ? 64 : 256, P);
            }
        }
        if (f.hasNonNull("maxDataBytes")) {
            range(integer(f, "maxDataBytes", P), 1, MAX_DATA_BYTES, I);
        }
        if (f.has("clientInfo")) {
            clientInfo(f.get("clientInfo"));
        }
        JsonNode a = f.get("auth");
        fields(a, P, "userId", "platformId", "token");
        bounded(text(a, "token", P), 1, 4096, P);
        if (a.has("userId")) {
            id(a, "userId", I);
        }
        if (a.has("platformId")) {
            range(integer(a, "platformId", I), 0, Integer.MAX_VALUE, I);
        }
    }

    private static void welcome(JsonNode f) {
        modes(f);
        for (String k : new String[] {"frameId", "sessionId", "userId", "dedupEpoch"}) {
            text(f, k, P);
        }
        integer(f, "serverTime", P);
        if (f.has("acceptSyncRequests")) {
            bool(f, "acceptSyncRequests", P);
        }
        JsonNode l = f.get("limits");
        fields(l, P, "dataBytes", "frameBytes", "maxSyncTimeoutMs");
        range(integer(l, "dataBytes", P), 1, MAX_DATA_BYTES, I);
        range(integer(l, "frameBytes", P), 1, MAX_FRAME_BYTES, I);
        require(integer(l, "maxSyncTimeoutMs", P) == 120000, P);
    }

    private static void request(JsonNode f, boolean delivery) {
        fence(f);
        requestId(f);
        id(f, "targetUserId", P);
        id(f, "dedupEpoch", P);
        integer(f, "issuedAt", P);
        String mode = text(f, "mode", P);
        one(mode, P, "sync", "async");
        if (delivery) {
            for (String k : new String[] {"senderUserId", "groupId", "deliveryId"}) {
                id(f, k, P);
            }
            integer(f, "acceptedAt", P);
            if (f.hasNonNull("deadlineAt")) {
                integer(f, "deadlineAt", P);
            }
            if (f.hasNonNull("timeoutMs")) {
                integer(f, "timeoutMs", P);
            }
            if (f.hasNonNull("timeoutPolicy")) {
                text(f, "timeoutPolicy", P);
            }
            if (mode.equals("async")) {
                require(
                        !f.hasNonNull("deadlineAt")
                                && !f.hasNonNull("timeoutMs")
                                && !f.hasNonNull("timeoutPolicy"),
                        P);
            } else {
                integer(f, "deadlineAt", P);
            }
        }
        if (!delivery) {
            pullOptions(f);
        }
        if (f.hasNonNull("timeoutMs")) {
            range(integer(f, "timeoutMs", P), 1000, 120000, I);
        }
        if (f.hasNonNull("timeoutPolicy")) {
            one(text(f, "timeoutPolicy", P), P, "continue", "cancel");
        }
        if (!delivery && mode.equals("async")) {
            require(!f.hasNonNull("timeoutMs") && !f.hasNonNull("timeoutPolicy"), I);
        }
        if (delivery) {
            pullOptions(f);
        }
    }

    private static void pullOptions(JsonNode f) {
        optionalBool(f, "persist");
        optionalBool(f, "allowHistoryPull");
        require(
                !f.path("allowHistoryPull").asBoolean(false) || f.path("persist").asBoolean(false),
                I);
    }

    private static void response(JsonNode f) {
        requestId(f);
        for (String k : new String[] {"deliveryId", "groupId", "senderUserId"}) {
            id(f, k, P);
        }
        String s = text(f, "status", P);
        one(s, P, "completed", "failed");
        bool(f, "persisted", P);
        if (f.hasNonNull("acceptedAt")) {
            integer(f, "acceptedAt", P);
        }
        if (s.equals("failed") || f.hasNonNull("error")) {
            wireError(f.get("error"));
        }
    }

    private static void wireError(JsonNode e) {
        fields(e, P, "code", "message", "remoteCode", "acceptance", "execution", "data");
        require(contains(COMMON.path("ErrorCode").get("enum"), text(e, "code", P)), P);
        optionalText(e, "message", P);
        optionalText(e, "remoteCode", P);
        for (String k : new String[] {"acceptance", "execution"}) {
            if (e.hasNonNull(k)) {
                require(
                        contains(
                                COMMON.path(k.equals("acceptance") ? "Acceptance" : "Execution")
                                        .get("enum"),
                                text(e, k, P)),
                        P);
            }
        }
    }

    private static void state(JsonNode f) {
        text(f, "frameId", P);
        requestId(f);
        optionalText(f, "groupId", P);
        noError(f);
        JsonNode d = f.get("data");
        fields(
                d,
                P,
                "lookup",
                "acceptance",
                "execution",
                "waiterState",
                "cancelState",
                "dedupExpiresAt",
                "result");
        one(text(d, "lookup", P), P, "found", "unknown_or_expired");
        for (String key : new String[] {"acceptance", "execution", "waiterState", "cancelState"}) {
            String def = Character.toUpperCase(key.charAt(0)) + key.substring(1);
            require(contains(COMMON.path(def).get("enum"), text(d, key, P)), P);
        }
        require(d.has("dedupExpiresAt") && d.has("result"), P);
        if (d.hasNonNull("dedupExpiresAt")) {
            integer(d, "dedupExpiresAt", P);
        }
        if (d.hasNonNull("result")) {
            JsonNode r = d.get("result");
            fields(
                    r,
                    P,
                    "requestId",
                    "deliveryId",
                    "groupId",
                    "senderUserId",
                    "status",
                    "persisted",
                    "acceptedAt",
                    "data",
                    "error");
            require(r.has("data"), P);
            response(r);
        }
    }

    private static void history(JsonNode f) {
        text(f, "frameId", P);
        id(f, "groupId", P);
        noError(f);
        JsonNode d = f.get("data");
        fields(d, P, "records", "nextCursor", "snapshotMaxSeq");
        require(d.has("nextCursor"), P);
        String c = optionalText(d, "nextCursor", P);
        if (c != null) {
            bounded(c, 0, 2048, P);
        }
        seq(d, "snapshotMaxSeq", true, P);
        JsonNode rows = d.get("records");
        require(rows != null && rows.isArray() && rows.size() <= 100, P);
        for (JsonNode r : rows) {
            fields(
                    r,
                    P,
                    "seq",
                    "direction",
                    "recordType",
                    "requestId",
                    "senderUserId",
                    "createdAt",
                    "expiresAt",
                    "allowHistoryPull",
                    "persisted",
                    "status",
                    "error",
                    "data");
            seq(r, "seq", true, P);
            one(text(r, "direction", P), P, "outgoing", "incoming");
            one(text(r, "recordType", P), P, "request", "response");
            requestId(r);
            if (r.has("senderUserId")) {
                text(r, "senderUserId", P);
            }
            range(integer(r, "createdAt", P), 0, Long.MAX_VALUE, P);
            if (r.hasNonNull("expiresAt")) {
                range(integer(r, "expiresAt", P), 0, Long.MAX_VALUE, P);
            }
            bool(r, "allowHistoryPull", P);
            if (r.has("persisted")) {
                bool(r, "persisted", P);
            }
            if (r.hasNonNull("status")) {
                one(text(r, "status", P), P, "completed", "failed");
            }
            if (r.hasNonNull("error")) {
                wireError(r.get("error"));
            }
            require(r.has("data"), P);
        }
    }

    private static void presence(JsonNode f, boolean state) {
        text(f, "frameId", P);
        if (state) {
            range(integer(f, "checkedAtMs", I), 0, 9007199254740991L, I);
        }
        JsonNode a = f.get(state ? "states" : "targetUserIds");
        require(a != null && a.isArray() && a.size() >= 1 && a.size() <= 100, I);
        Set<String> seen = new HashSet<>();
        for (JsonNode v : a) {
            String user;
            if (state) {
                fields(v, P, "userId", "state");
                require(v.size() == 2, P);
                user = text(v, "userId", I);
                one(text(v, "state", I), I, "online", "offline", "unknown");
            } else {
                require(v.isTextual(), I);
                user = v.textValue();
            }
            bounded(user, 1, 128, I);
            require(seen.add(user), I);
        }
    }
}
