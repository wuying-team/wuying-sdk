package com.aliyun.wuying.sdk.internal.protocol;

import com.aliyun.wuying.sdk.model.BusinessException;
import com.fasterxml.jackson.core.JsonFactory;
import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.core.JsonToken;
import com.fasterxml.jackson.core.StreamReadConstraints;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.IOException;
import java.math.BigInteger;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Iterator;
import java.util.Map;
import org.erdtman.jcs.JsonCanonicalizer;

/** Strict JSON and JCS; no connections, credentials, persistence or business policy. */
public final class Json {
    public static final BigInteger SAFE_INTEGER = new BigInteger("9007199254740991");
    private static final ObjectMapper MAPPER;
    static {
        JsonFactory factory = JsonFactory.builder().streamReadConstraints(StreamReadConstraints.builder()
                .maxNestingDepth(64).maxStringLength(21233664).maxNumberLength(512).build()).build();
        factory.enable(JsonParser.Feature.STRICT_DUPLICATE_DETECTION);
        MAPPER = new ObjectMapper(factory);
        MAPPER.enable(DeserializationFeature.USE_BIG_INTEGER_FOR_INTS);
        MAPPER.enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS);
        MAPPER.enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);
    }
    private Json() { }

    public static ObjectNode object() { return MAPPER.createObjectNode(); }
    public static ArrayNode array() { return MAPPER.createArrayNode(); }
    public static JsonNode tree(Object value) {
        try {
            JsonNode node = MAPPER.valueToTree(value); unicode(node, "INVALID_ARGUMENT"); return node;
        } catch (IllegalArgumentException e) { throw invalid("INVALID_ARGUMENT"); }
    }
    public static byte[] bytes(Object value) {
        try {
            JsonNode node = value instanceof JsonNode ? (JsonNode) value : tree(value);
            unicode(node, "INVALID_ARGUMENT"); return MAPPER.writeValueAsBytes(node);
        }
        catch (IOException | IllegalArgumentException e) { throw invalid("INVALID_ARGUMENT"); }
    }
    public static <T> T convert(JsonNode value, Class<T> type) {
        try { return MAPPER.treeToValue(value, type); }
        catch (IOException | IllegalArgumentException e) { throw invalid("PROTOCOL_ERROR"); }
    }
    public static JsonNode parse(byte[] input) { return parse(input, 21233664, "PROTOCOL_ERROR", false); }
    public static JsonNode parse(byte[] input, int maxBytes, String code, boolean safeNumbers) {
        if (input == null || input.length == 0) { throw invalid(code); }
        if (input.length > maxBytes) { throw invalid("DATA_TOO_LARGE"); }
        try {
            // Jackson does not reject every malformed UTF-8 / lone-surrogate case by itself.
            String text = StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(input)).toString();
            if (safeNumbers) { stringEscapes(text); }
            if (safeNumbers) {
                try (JsonParser scan = MAPPER.getFactory().createParser(text)) {
                    while (scan.nextToken() != null) {
                        if (scan.currentToken() == JsonToken.VALUE_NUMBER_INT
                                && scan.getBigIntegerValue().abs().compareTo(SAFE_INTEGER) > 0) {
                            throw invalid("INVALID_ARGUMENT");
                        }
                        if (scan.currentToken() == JsonToken.VALUE_NUMBER_FLOAT
                                && !Double.isFinite(Double.parseDouble(scan.getText()))) {
                            throw invalid("INVALID_ARGUMENT");
                        }
                    }
                }
            }
            JsonNode result = MAPPER.readTree(text);
            if (result == null) { throw invalid(code); }
            unicode(result, safeNumbers ? "INVALID_ARGUMENT" : code);
            return result;
        } catch (CharacterCodingException e) { throw invalid(code); }
        catch (IOException | NumberFormatException e) { throw invalid(code); }
    }

    private static void unicode(JsonNode node, String code) {
        unicode(node, code, 0);
    }
    private static void unicode(JsonNode node, String code, int parentDepth) {
        int depth = parentDepth + (node.isContainerNode() ? 1 : 0);
        if (depth > 64) { throw invalid(code); }
        if (node.isNumber() && !Double.isFinite(node.doubleValue())) { throw invalid(code); }
        if (node.isTextual()) { unicode(node.textValue(), code); }
        if (node.isObject()) {
            Iterator<Map.Entry<String, JsonNode>> fields = node.fields();
            while (fields.hasNext()) {
                Map.Entry<String, JsonNode> field = fields.next();
                unicode(field.getKey(), code); unicode(field.getValue(), code, depth);
            }
        } else if (node.isArray()) { for (JsonNode item : node) { unicode(item, code, depth); } }
    }
    // The frozen scanner classifies invalid escapes as INVALID_ARGUMENT, while
    // structural JSON errors (including an unterminated plain string) use the
    // caller's protocol code. Keep that classification independent of Jackson's
    // human-readable exception text, which may include the remote payload.
    private static void stringEscapes(String text) {
        boolean quoted = false;
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c == '"') { quoted = !quoted; }
            else if (quoted && c == '\\') {
                if (++i >= text.length()) { return; }
                c = text.charAt(i);
                if (c == 'u') {
                    if (i + 4 >= text.length()) { throw invalid("INVALID_ARGUMENT"); }
                    for (int n = 0; n < 4; n++) {
                        char hex = text.charAt(++i);
                        if (!((hex >= '0' && hex <= '9') || (hex >= 'a' && hex <= 'f') || (hex >= 'A' && hex <= 'F'))) { throw invalid("INVALID_ARGUMENT"); }
                    }
                } else if ("\"\\/bfnrt".indexOf(c) < 0) { throw invalid("INVALID_ARGUMENT"); }
            }
        }
    }
    private static void unicode(String text, String code) {
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (Character.isHighSurrogate(c)) {
                if (++i >= text.length() || !Character.isLowSurrogate(text.charAt(i))) { throw invalid(code); }
            } else if (Character.isLowSurrogate(c)) { throw invalid(code); }
        }
    }
    public static byte[] canonical(JsonNode value) {
        // JCS 1.1 accepts containers at its root. A one-element array preserves scalar
        // serialization exactly, including null/false/zero, without inventing defaults.
        try {
            if (value == null) { throw invalid("INVALID_ARGUMENT"); }
            unicode(value, "INVALID_ARGUMENT");
            safeIntegers(value);
            byte[] wrapped = new JsonCanonicalizer("[" + new String(bytes(value), StandardCharsets.UTF_8) + "]").getEncodedUTF8();
            return java.util.Arrays.copyOfRange(wrapped, 1, wrapped.length - 1);
        }
        catch (IOException | IllegalArgumentException e) { throw invalid("INVALID_ARGUMENT"); }
    }
    private static void safeIntegers(JsonNode node) {
        if (node.isIntegralNumber() && node.bigIntegerValue().abs().compareTo(SAFE_INTEGER) > 0) { throw invalid("INVALID_ARGUMENT"); }
        if (node.isContainerNode()) { for (JsonNode child : node) { safeIntegers(child); } }
    }
    public static String hash(byte[] bytes) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(bytes);
            StringBuilder out = new StringBuilder("sha256:");
            for (byte b : digest) { out.append(Character.forDigit((b & 255) >>> 4, 16)).append(Character.forDigit(b & 15, 16)); }
            return out.toString();
        } catch (NoSuchAlgorithmException e) { throw new IllegalStateException("SHA-256 is unavailable"); }
    }
    public static BusinessException invalid(String code) { return new BusinessException(code, "not_started"); }
    /** JSON numeric equality survives exact integer/decimal node implementations on DB reload. */
    public static boolean same(JsonNode a, JsonNode b) {
        if (a == null || b == null) { return a == b; }
        if (a.isNumber() && b.isNumber()) { return a.decimalValue().compareTo(b.decimalValue()) == 0; }
        if (a.isArray() && b.isArray()) {
            if (a.size() != b.size()) { return false; } for (int i = 0; i < a.size(); i++) { if (!same(a.get(i), b.get(i))) { return false; } } return true;
        }
        if (a.isObject() && b.isObject()) {
            if (a.size() != b.size()) { return false; } Iterator<String> keys = a.fieldNames(); while (keys.hasNext()) { String key = keys.next(); if (!b.has(key) || !same(a.get(key), b.get(key))) { return false; } } return true;
        }
        return a.equals(b);
    }
}
