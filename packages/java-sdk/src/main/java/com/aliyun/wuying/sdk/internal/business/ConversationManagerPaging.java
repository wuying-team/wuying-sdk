package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.Page;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.util.*;

public final class ConversationManagerPaging {
    private ConversationManagerPaging() {}

    public static <T> Page<T> page(
            CallContext c, List<T> values, Object request, String version, Object scope) {
        c.check(false);
        ObjectNode query = (ObjectNode) Json.tree(request);
        String cursor = text(query, "cursor");
        int limit = query.path("limit").asInt(50);
        if (limit <= 0) limit = 50;
        if (limit > 500) throw error("INVALID_ARGUMENT");
        query.remove(Arrays.asList("cursor", "limit"));
        String identity = hash(object("scope", scope, "query", query));
        int offset = 0;
        if (!cursor.isEmpty())
            try {
                if (cursor.length() > 8192) throw error("CURSOR_EXPIRED");
                JsonNode token = Json.parse(Base64.getUrlDecoder().decode(cursor));
                if (!text(token, "identity").equals(identity)
                        || !text(token, "version").equals(version)
                        || !token.path("offset").canConvertToInt()) throw error("CURSOR_EXPIRED");
                offset = token.path("offset").asInt();
                if (offset < 0 || offset > values.size()) throw error("CURSOR_EXPIRED");
            } catch (RuntimeException e) {
                throw error("CURSOR_EXPIRED");
            }
        int end = Math.min(values.size(), offset + limit);
        Page<T> out = new Page<>();
        out.items = new ArrayList<>(values.subList(offset, end));
        out.nextCursor =
                end < values.size()
                        ? Base64.getUrlEncoder()
                                .withoutPadding()
                                .encodeToString(
                                        Json.bytes(
                                                object(
                                                        "identity",
                                                        identity,
                                                        "version",
                                                        version,
                                                        "offset",
                                                        end)))
                        : null;
        return out;
    }

    public static String unwrap(String cursor, String identity) {
        if (cursor == null || cursor.isEmpty()) return null;
        try {
            if (cursor.length() > 150000) throw error("CURSOR_EXPIRED");
            JsonNode token = Json.parse(Base64.getUrlDecoder().decode(cursor));
            if (!text(token, "identity").equals(identity)
                    || text(token, "next").isEmpty()
                    || text(token, "next").length() > 32768) throw error("CURSOR_EXPIRED");
            return text(token, "next");
        } catch (RuntimeException e) {
            throw error("CURSOR_EXPIRED");
        }
    }

    public static String wrap(JsonNode next, String identity) {
        if (next == null || next.isNull() || next.asText().isEmpty()) return null;
        if (!next.isTextual() || next.asText().length() > 32768) throw error("PROTOCOL_ERROR");
        return Base64.getUrlEncoder()
                .withoutPadding()
                .encodeToString(Json.bytes(object("identity", identity, "next", next.asText())));
    }
}
