package com.aliyun.wuying.sdk.internal.business;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import java.net.URI;
import java.util.*;
import static com.aliyun.wuying.sdk.internal.business.Values.*;

/** POP action/parameter translation. No local copy of cloud resource state. */
public final class CloudService {
    private final BusinessService service;
    public CloudService(BusinessService service) { this.service = service; }
    public JsonNode call(CallContext ctx, URI endpoint, String action, String version, Map<String,String> params) {
        service.requireUser(ctx);
        boolean read = action.startsWith("Get") || action.startsWith("List") || action.startsWith("Describe")
                || action.startsWith("AnonymousDescribe") || action.startsWith("AnonymousList")
                || action.equals("BatchGetOperationTask");
        int attempts = read ? service.config.getMaxRetries() : 1;
        if (attempts == 0) throw error("INVALID_ARGUMENT");
        for (int attempt = 0; ; attempt++) {
            service.life.check(ctx);
            try {
                log("request", action);
                JsonNode result = service.auth.resource(ctx, endpoint, action, version, params);
                if (!com.aliyun.wuying.sdk.internal.http.HttpRpc.isKnowledgeDownloadAction(action)) service.life.check(ctx);
                log("response", action);
                return pascalLast(result);
            } catch (BusinessException failure) {
                log("failure", action);
                if (!read || !failure.isRetryable() || attempt + 1 >= attempts) throw failure;
                long base = service.config.getRetryBaseDelay().toMillis();
                long max = service.config.getRetryMaxDelay().toMillis();
                long delay = Math.min(max, base * (1L << Math.min(attempt, 30)));
                double jitter = java.util.concurrent.ThreadLocalRandom.current().nextDouble(0.75, 1.25);
                long remaining = java.util.concurrent.TimeUnit.MILLISECONDS.toNanos((long) (delay * jitter));
                long end = System.nanoTime() + Math.min(remaining, ctx.remainingNanos());
                while (System.nanoTime() < end) {
                    service.life.check(ctx);
                    java.util.concurrent.locks.LockSupport.parkNanos(Math.min(java.util.concurrent.TimeUnit.MILLISECONDS.toNanos(25), end - System.nanoTime()));
                    if (Thread.currentThread().isInterrupted()) throw error("CANCELLED");
                }
            }
        }
    }
    private void log(String phase, String action) {
        try { service.config.getLogger().debug("wuying.cloud." + phase, Collections.singletonMap("action", action)); }
        catch (RuntimeException ignored) { /* Caller logging cannot change cloud outcomes. */ }
    }
    public JsonNode app(CallContext ctx, String action, Map<String,String> params) { return call(ctx, service.config.getAppStreamEndpoint(), action, "2021-09-03", params); }
    public JsonNode skill(CallContext ctx, String action, Map<String,String> params) { return call(ctx, service.config.getSkillEndpoint(), action, "2025-07-30", params); }
    public JsonNode sales(CallContext ctx, String action, Map<String,String> params) { return call(ctx, service.config.getSalesEndpoint(), action, "2020-10-02", params); }
    public static Map<String,String> params(String... entries) { Map<String,String> result = new LinkedHashMap<>(); for (int i = 0; i < entries.length; i += 2) { if (entries[i+1] != null && !entries[i+1].isEmpty()) { result.put(entries[i], entries[i+1]); } } return result; }
    public static void numbered(Map<String,String> params, String key, List<String> values) { if (values == null || values.size() > 1000) { throw error("INVALID_ARGUMENT"); } for (int i = 0; i < values.size(); i++) { String value = values.get(i); if (value == null || value.isEmpty()) { throw error("INVALID_ARGUMENT"); } params.put(key + "." + (i+1), value); } }
    /** Node cloud adapters prefer PascalCase over camelCase and accept Data/data envelopes. */
    public static JsonNode field(JsonNode raw, String key) {
        if (raw == null || !raw.isObject()) return com.fasterxml.jackson.databind.node.MissingNode.getInstance();
        JsonNode value = raw.get(key);
        if (value != null && !value.isNull()) return value;
        String camel = Character.toLowerCase(key.charAt(0)) + key.substring(1);
        return raw.path(camel);
    }
    public static JsonNode payload(JsonNode raw) {
        JsonNode data = field(raw, "Data");
        return data.isObject() ? data : raw;
    }
    public static JsonNode list(JsonNode raw, String key) {
        JsonNode value = field(raw, key);
        if (!value.isMissingNode() && !value.isNull()) {
            if (!value.isArray()) throw error("PROTOCOL_ERROR");
            return value;
        }
        value = field(payload(raw), key);
        if (!value.isMissingNode() && !value.isNull()) {
            if (!value.isArray()) throw error("PROTOCOL_ERROR");
            return value;
        }
        JsonNode data = field(raw, "Data");
        if (data.isArray()) return data;
        return Json.array();
    }
    public static JsonNode requiredList(JsonNode raw, String key) {
        JsonNode direct = field(raw, key);
        JsonNode nested = field(payload(raw), key);
        JsonNode data = field(raw, "Data");
        if ((direct.isMissingNode() || direct.isNull())
                && (nested.isMissingNode() || nested.isNull()) && !data.isArray())
            throw error("PROTOCOL_ERROR");
        return list(raw, key);
    }
    private static JsonNode pascalLast(JsonNode raw) {
        if (raw.isArray()) {
            com.fasterxml.jackson.databind.node.ArrayNode result = Json.array();
            for (JsonNode item : raw) result.add(pascalLast(item));
            return result;
        }
        if (!raw.isObject()) return raw.deepCopy();
        com.fasterxml.jackson.databind.node.ObjectNode result = Json.object();
        for (int pass = 0; pass < 2; pass++) {
            java.util.Iterator<Map.Entry<String, JsonNode>> fields = raw.fields();
            while (fields.hasNext()) {
                Map.Entry<String, JsonNode> entry = fields.next();
                boolean pascal = !entry.getKey().isEmpty() && Character.isUpperCase(entry.getKey().charAt(0));
                if (pascal == (pass == 1)) result.set(entry.getKey(), pascalLast(entry.getValue()));
            }
        }
        return result;
    }
    public static <T> List<T> convertRequiredList(JsonNode raw, String key, Class<T> type) {
        List<T> result = new ArrayList<>();
        for (JsonNode item : requiredList(raw, key)) result.add(Json.convert(item, type));
        return result;
    }
    public static <T> List<T> convertList(JsonNode raw, String key, Class<T> type) { List<T> result = new ArrayList<>(); for (JsonNode item : list(raw, key)) { result.add(Json.convert(item, type)); } return result; }
    public JsonNode resource(CallContext ctx, String kind, String region, String action, String version, Object request) {
        Map<String,String> p = new LinkedHashMap<>(); JsonNode raw = Json.tree(request);
        raw.fields().forEachRemaining(entry -> { JsonNode value = entry.getValue(); if (value.isNull()) { return; } if (!value.isValueNode()) { throw error("INVALID_ARGUMENT"); } String key = entry.getKey(); if (key.equals("jvsSessionId") && !value.asText().isEmpty()) { throw error("UNSUPPORTED"); } p.put(Character.toUpperCase(key.charAt(0)) + key.substring(1), value.asText()); });
        URI endpoint; if (kind.equals("drive")) { if (!p.containsKey("ProductType") || p.get("ProductType").isEmpty()) { p.put("ProductType", "AIAgentProducts"); } endpoint = region == null || region.isEmpty() ? service.config.getSalesEndpoint() : regional(service.config.getSalesEndpoint(), region); }
        else { endpoint = service.config.getSkillEndpoint(); }
        return call(ctx, endpoint, action, version, p);
    }
    public static URI regional(URI configured, String region) {
        if (region == null || !region.matches("[a-z0-9]+(?:-[a-z0-9]+)*")) { throw error("INVALID_ARGUMENT"); }
        if (configured.getHost().matches("ecd\\.[a-z0-9-]+\\.aliyuncs\\.com")) { return URI.create("https://ecd." + region + ".aliyuncs.com"); } return configured;
    }
}
