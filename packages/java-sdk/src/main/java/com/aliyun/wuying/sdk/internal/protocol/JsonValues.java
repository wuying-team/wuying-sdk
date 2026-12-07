package com.aliyun.wuying.sdk.internal.protocol;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.util.*;
/** Shared JSON representation helpers; no business identity, routing or persistence policy. */
public final class JsonValues {
    private JsonValues() { }
    public static String text(JsonNode node,String key) { return text(node == null ? null : node.get(key)); }
    public static String text(JsonNode node) { return node != null && (node.isTextual() || node.isNumber()) ? node.asText() : ""; }
    public static String first(JsonNode node,String... keys) { for (String key : keys) { String value = text(node,key); if (!value.isEmpty()) { return value; } } return ""; }
    public static String fallback(String value,String other) { return value == null || value.isEmpty() ? other : value; }
    public static ObjectNode object(Object... values) { ObjectNode result = Json.object(); for (int i=0;i<values.length;i+=2) { result.set((String)values[i],Json.tree(values[i+1])); } return result; }
    public static JsonNode stable(JsonNode node) { if (node.isObject()) { ObjectNode result = Json.object(); List<String> keys = new ArrayList<>(); node.fieldNames().forEachRemaining(keys::add); Collections.sort(keys); for (String key : keys) { result.set(key,stable(node.get(key))); } return result; } if (node.isArray()) { ArrayNode result = Json.array(); for (JsonNode item : node) { result.add(stable(item)); } return result; } return node.deepCopy(); }
    public static String hash(JsonNode node) { return Json.hash(Json.bytes(stable(node))).substring(7); }
    public static com.aliyun.wuying.sdk.model.BusinessException error(String code) { return new com.aliyun.wuying.sdk.model.BusinessException(code,"not_started"); }
}
