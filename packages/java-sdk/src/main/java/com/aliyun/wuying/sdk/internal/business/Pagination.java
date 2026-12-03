package com.aliyun.wuying.sdk.internal.business;

import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.Page;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.nio.charset.StandardCharsets;
import java.util.*;
import static com.aliyun.wuying.sdk.internal.business.Values.*;

/** Private cursor binding includes account scope; it is never shared across SDK languages. */
public final class Pagination {
    private Pagination() { }
    public static <T> Page<T> page(List<T> values, String account, String kind, String ref, String version, String cursor, int limit) {
        if (limit == 0) { limit = 50; } if (limit < 1 || limit > 100) { throw error("INVALID_ARGUMENT"); } int offset = 0;
        if (cursor != null && !cursor.isEmpty()) {
            ObjectNode token;
            try {
                if (cursor.length() > 16384) { throw error("INVALID_ARGUMENT"); }
                byte[] raw = Base64.getUrlDecoder().decode(cursor); if (!Base64.getUrlEncoder().withoutPadding().encodeToString(raw).equals(cursor)) { throw error("INVALID_ARGUMENT"); }
                token = (ObjectNode) Json.parse(raw); String checksum = text(token, "hash"); token.remove("hash");
                if (!checksum.equals(hash(token)) || !text(token, "account").equals(account) || !text(token, "kind").equals(kind) || !text(token, "ref").equals(ref)) { throw error("INVALID_ARGUMENT"); }
                if (!text(token, "version").equals(version)) { throw error("CURSOR_EXPIRED"); }
                JsonNode n = token.get("offset"); if (n == null || !n.isIntegralNumber() || !n.canConvertToInt()) { throw error("INVALID_ARGUMENT"); } offset = n.intValue();
            } catch (com.aliyun.wuying.sdk.model.BusinessException e) { if (e.getCode().equals("CURSOR_EXPIRED")) { throw e; } throw error("INVALID_ARGUMENT"); }
            catch (Exception e) { throw error("INVALID_ARGUMENT"); }
        }
        if (offset < 0 || offset > values.size()) { throw error("INVALID_ARGUMENT"); } int end = Math.min(values.size(), offset + limit);
        Page<T> result = new Page<>(); result.items.addAll(values.subList(offset, end));
        if (end < values.size()) {
            ObjectNode token = object("account", account, "kind", kind, "ref", ref, "version", version, "offset", end); token.put("hash", hash(token));
            result.nextCursor = Base64.getUrlEncoder().withoutPadding().encodeToString(Json.bytes(stable(token)));
        } return result;
    }
}
