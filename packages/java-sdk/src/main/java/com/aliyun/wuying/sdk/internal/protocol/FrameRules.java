package com.aliyun.wuying.sdk.internal.protocol;

import com.fasterxml.jackson.databind.JsonNode;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Set;

/** Field-level rules shared by the two frozen wire codecs. */
final class FrameRules {
    private FrameRules() { }
    static JsonNode resource(String path) {
        try (InputStream in = FrameRules.class.getResourceAsStream(path)) {
            if (in == null) { throw new IllegalStateException("Missing protocol resource"); }
            ByteArrayOutputStream out = new ByteArrayOutputStream(); byte[] buffer = new byte[8192]; int n;
            while ((n = in.read(buffer)) != -1) { out.write(buffer, 0, n); }
            return Json.parse(out.toByteArray());
        } catch (IOException e) { throw new IllegalStateException("Cannot load protocol resource"); }
    }
    static void require(boolean condition, String code) { if (!condition) { throw Json.invalid(code); } }
    static void object(JsonNode value, String code) { require(value != null && value.isObject(), code); }
    static String text(JsonNode value, String key, String code) {
        JsonNode field = value.get(key); require(field != null && field.isTextual(), code); return field.textValue();
    }
    static String optionalText(JsonNode value, String key, String code) {
        JsonNode field = value.get(key); return field == null || field.isNull() ? null : text(value, key, code);
    }
    static long integer(JsonNode value, String key, String code) {
        JsonNode field = value.get(key);
        require(field != null && field.isIntegralNumber() && field.bigIntegerValue().abs().compareTo(Json.SAFE_INTEGER) <= 0, code);
        return field.longValue();
    }
    static boolean bool(JsonNode value, String key, String code) {
        JsonNode field = value.get(key); require(field != null && field.isBoolean(), code); return field.booleanValue();
    }
    static void fields(JsonNode value, String code, String... allowed) {
        object(value, code); Set<String> keys = new HashSet<>(Arrays.asList(allowed));
        Iterator<String> names = value.fieldNames(); while (names.hasNext()) { require(keys.contains(names.next()), code); }
    }
    static void one(String value, String code, String... options) { require(Arrays.asList(options).contains(value), code); }
    static void bounded(String text, int min, int max, String code) {
        int size = text.getBytes(StandardCharsets.UTF_8).length; require(size >= min && size <= max, code);
    }
    static void seq(JsonNode object, String key, boolean required, String code) {
        JsonNode v = object.get(key);
        if (!required && (v == null || v.isNull())) { return; }
        require(v != null && v.isTextual() && v.textValue().matches("[0-9]{1,20}"), code);
    }
    static boolean contains(JsonNode values, String value) {
        if (values != null) { for (JsonNode item : values) { if (item.asText().equals(value)) { return true; } } }
        return false;
    }
    static void base(JsonNode node, String type, JsonNode spec, boolean outbound, String code, String... common) {
        object(node, code);
        JsonNode direction = spec.path("directions").get(type);
        require(direction != null && direction.get(outbound ? 0 : 1).asBoolean(), code);
        Set<String> allowed = new HashSet<>(Arrays.asList(common));
        for (JsonNode name : spec.path("allowed").path(type)) { allowed.add(name.asText()); }
        Iterator<String> names = node.fieldNames();
        while (names.hasNext()) {
            String key = names.next();
            require(allowed.contains(key), code);
        }
        for (JsonNode key : spec.path("required").path(type)) { require(node.has(key.asText()), code); }
    }
    static void clientInfo(JsonNode value) {
        String code = "INVALID_ARGUMENT";
        fields(value, code, "clientId", "sdkName", "sdkVersion", "sdkBuild", "os", "arch");
        for (String key : new String[]{"clientId", "sdkName", "sdkVersion", "sdkBuild", "os", "arch"}) {
            if (!value.has(key) && (key.equals("os") || key.equals("arch"))) { continue; }
            String s = text(value, key, code); require(s.matches("[!-~]{1,128}"), code);
        }
    }
}
