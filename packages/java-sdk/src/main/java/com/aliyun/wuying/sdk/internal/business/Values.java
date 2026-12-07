package com.aliyun.wuying.sdk.internal.business;

import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.util.*;

/** Exact business JSON helpers; protocol JSON has its own stricter numeric boundary. */
public final class Values {
    private Values() {}

    public static String text(JsonNode node, String key) {
        return com.aliyun.wuying.sdk.internal.protocol.JsonValues.text(node, key);
    }

    public static String text(JsonNode node) {
        return com.aliyun.wuying.sdk.internal.protocol.JsonValues.text(node);
    }

    public static String first(JsonNode node, String... keys) {
        return com.aliyun.wuying.sdk.internal.protocol.JsonValues.first(node, keys);
    }

    public static String fallback(String value, String other) {
        return com.aliyun.wuying.sdk.internal.protocol.JsonValues.fallback(value, other);
    }

    public static String uint(JsonNode node) {
        String s = text(node);
        if (!s.matches("0|[1-9][0-9]{0,19}")
                || new BigInteger(s).compareTo(new BigInteger("18446744073709551615")) > 0) {
            throw error("PROTOCOL_ERROR");
        }
        return s;
    }

    public static String number(JsonNode node) {
        try {
            return uint(node);
        } catch (BusinessException e) {
            return "0";
        }
    }

    public static String number(JsonNode node, String key) {
        return number(node == null ? null : node.get(key));
    }

    public static int compare(String a, String b) {
        int c = Integer.compare(a.length(), b.length());
        return c == 0 ? a.compareTo(b) : c;
    }

    public static JsonNode parse(JsonNode node) {
        if (node == null) {
            return Json.object();
        }
        if (node.isTextual()) {
            try {
                return Json.parse(node.asText().getBytes(StandardCharsets.UTF_8));
            } catch (BusinessException e) {
                return Json.object();
            }
        }
        return node;
    }

    public static ObjectNode object(Object... values) {
        return com.aliyun.wuying.sdk.internal.protocol.JsonValues.object(values);
    }

    public static JsonNode stable(JsonNode node) {
        return com.aliyun.wuying.sdk.internal.protocol.JsonValues.stable(node);
    }

    public static String hash(JsonNode node) {
        return com.aliyun.wuying.sdk.internal.protocol.JsonValues.hash(node);
    }

    public static BusinessException error(String code) {
        return new BusinessException(code, "not_started");
    }
}
