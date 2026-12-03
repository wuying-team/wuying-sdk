package com.aliyun.wuying.sdk.internal.store;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.util.*;

/** Atomic inbound execution claims. Uncertain claims are never reclaimed by age. */
public final class RelayLedger {
    private final JsonStore store;
    private final String scope;

    public RelayLedger(JsonStore store, String scope) {
        this.store = store;
        this.scope = scope;
    }

    public ObjectNode claim(
            CallContext context,
            String key,
            String hash,
            String session,
            String claim,
            long expires) {
        return store.transaction(
                context,
                tx -> {
                    JsonNode old = tx.get(scope, "relayDedup/" + key);
                    if (old != null
                            && !(old.path("completed").asBoolean()
                                    && old.path("expiresAtMs").asLong()
                                            < System.currentTimeMillis())) {
                        if (!old.path("hash").asText().equals(hash)) {
                            throw new BusinessException("PROTOCOL_ERROR", "confirmed");
                        }
                        return ((ObjectNode) old).deepCopy();
                    }
                    ObjectNode value =
                            Json.object()
                                    .put("hash", hash)
                                    .put("sessionId", session)
                                    .put("claimId", claim)
                                    .put("expiresAtMs", expires)
                                    .put("completed", false);
                    tx.put(scope, "relayDedup/" + key, value);
                    return value.deepCopy();
                });
    }

    public void complete(
            CallContext context, String key, String claim, String hash, JsonNode response) {
        store.transaction(
                context,
                tx -> {
                    JsonNode old = tx.get(scope, "relayDedup/" + key);
                    if (old == null
                            || !old.path("claimId").asText().equals(claim)
                            || !old.path("hash").asText().equals(hash)) {
                        throw new BusinessException("CONFLICT", "unknown");
                    }
                    if (old.path("completed").asBoolean()) {
                        if (!Json.same(old.path("response"), response)) {
                            throw new BusinessException("CONFLICT", "unknown");
                        }
                        return null;
                    }
                    ObjectNode value = ((ObjectNode) old).deepCopy();
                    value.put("completed", true);
                    value.set("response", response.deepCopy());
                    tx.put(scope, "relayDedup/" + key, value);
                    return null;
                });
    }

    /**
     * Only dual negotiated server_once + a per-delivery session fence can discharge a completed
     * claim.
     */
    public void forgetCompleted(CallContext context, String key, String claim, String hash) {
        store.transaction(
                context,
                tx -> {
                    JsonNode row = tx.get(scope, "relayDedup/" + key);
                    if (row != null
                            && row.path("completed").asBoolean()
                            && row.path("claimId").asText().equals(claim)
                            && row.path("hash").asText().equals(hash))
                        tx.remove(scope, "relayDedup/" + key);
                    return null;
                });
    }

    public void prune(CallContext context, long now, int limit) {
        store.transaction(
                context,
                tx -> {
                    int removed = 0;
                    for (Map.Entry<String, JsonNode> e : tx.scan(scope, "relayDedup/").entrySet()) {
                        if (removed == limit) {
                            break;
                        }
                        if (e.getValue().path("completed").asBoolean()
                                && e.getValue().path("expiresAtMs").asLong() < now) {
                            tx.remove(scope, e.getKey());
                            removed++;
                        }
                    }
                    return null;
                });
    }
}
