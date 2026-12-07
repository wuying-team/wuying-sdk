package com.aliyun.wuying.sdk.internal.protocol;

import com.fasterxml.jackson.databind.JsonNode;
import java.math.BigInteger;
import java.util.HashSet;
import java.util.Set;
import static com.aliyun.wuying.sdk.internal.protocol.FrameRules.*;

/** Validation only; selection and routing remain owned by the server. */
public final class RecentGroups {
    private static final String I = "INVALID_ARGUMENT";
    private static final BigInteger UINT64_MAX = new BigInteger("18446744073709551615");
    private RecentGroups() { }
    public static JsonNode validate(JsonNode response, int limit) {
        require(limit >= 1 && limit <= 100, I); object(response, I);
        require(bool(response, "selectionComplete", I), I);
        one(text(response, "indexSource", I), I, "redis", "ots");
        require(!text(response, "indexGeneration", I).isEmpty(), I);
        require(integer(response, "indexUpdatedAtMs", I) >= 0, I);
        JsonNode groups = response.get("groups"); require(groups != null && groups.isArray() && groups.size() <= limit, I);
        Set<String> seen = new HashSet<>();
        for (JsonNode g : groups) {
            object(g, I); String id = text(g, "groupId", I);
            require(AgMessageCodec.group(id) && seen.add(id), I);
            require(text(g, "status", I).equals("ready"), I);
            long created = integer(g, "createdAtMs", I), last = integer(g, "lastMessageAtMs", I), activity = integer(g, "activityAtMs", I);
            require(created > 0 && last >= 0 && activity >= created && activity >= last, I);
            for (String k : new String[]{"membershipGeneration", "memberRevision"}) {
                JsonNode v = g.get(k); require(v != null && v.isIntegralNumber() && v.bigIntegerValue().signum() > 0 && v.bigIntegerValue().compareTo(UINT64_MAX) <= 0, I);
            }
            require(text(g, "conversationIdIm", I).equals(AgMessageCodec.conversationFor(id)), "CONFLICT");
        }
        return groups.deepCopy();
    }
}
