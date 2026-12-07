package com.aliyun.wuying.demo;

import com.fasterxml.jackson.annotation.JsonIgnore;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.*;
import java.lang.reflect.*;
import java.util.*;

/** Language DTO representation only. JsonNode payloads and map keys remain exact. */
final class NativeWire {
  static final ObjectMapper JSON = new ObjectMapper();

  static JsonNode value(Object source) {
    return value(source, 0);
  }

  private static JsonNode value(Object source, int depth) {
    if (depth > 64) throw new IllegalArgumentException();
    if (source == null) return NullNode.instance;
    if (source instanceof JsonNode) return ((JsonNode) source).deepCopy();
    if (source instanceof byte[]) return JSON.valueToTree(source);
    if (source instanceof Map) {
      ObjectNode out = JSON.createObjectNode();
      ((Map<?, ?>) source)
          .forEach(
              (k, v) -> {
                if (!(k instanceof String)) throw new IllegalArgumentException();
                out.set((String) k, value(v, depth + 1));
              });
      return out;
    }
    if (source instanceof Iterable) {
      ArrayNode out = JSON.createArrayNode();
      for (Object v : (Iterable<?>) source) out.add(value(v, depth + 1));
      return out;
    }
    if (source.getClass().isArray()) {
      ArrayNode out = JSON.createArrayNode();
      for (int i = 0; i < Array.getLength(source); i++)
        out.add(value(Array.get(source, i), depth + 1));
      return out;
    }
    if (source.getClass().getName().startsWith("com.aliyun.wuying.sdk.model.")) {
      ObjectNode out = JSON.createObjectNode();
      for (Field f : source.getClass().getFields()) {
        if (Modifier.isStatic(f.getModifiers()) || f.isAnnotationPresent(JsonIgnore.class))
          continue;
        try {
          Object v = f.get(source);
          // Java optional strings default to ""; honor their DTO omission contract.
          // Required empty arrays remain arrays for the browser SDK contract.
          JsonInclude inclusion = f.getAnnotation(JsonInclude.class);
          if ("".equals(v)
              && inclusion != null
              && inclusion.value() == JsonInclude.Include.NON_EMPTY) continue;
          if (v != null) out.set(f.getName(), value(v, depth + 1));
        } catch (IllegalAccessException e) {
          throw new IllegalArgumentException();
        }
      }
      return out;
    }
    return JSON.valueToTree(source);
  }
}
