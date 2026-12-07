package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import java.util.*;

final class NativeResourceValidation {
  static void strings(JsonNode p, String fields, int max) {
    for (String key : fields.split(" "))
      if (p.hasNonNull(key) && (!p.path(key).isTextual() || p.path(key).asText().length() > max))
        throw error("PROTOCOL_ERROR");
  }

  static boolean number(JsonNode n) {
    return n.isIntegralNumber()
        && n.canConvertToLong()
        && n.asLong() >= 0
        && n.asLong() <= 9007199254740991L;
  }

  static void check(NativeContractRequest r, JsonNode p) {
    if (!p.isObject()) throw error("PROTOCOL_ERROR");
    String op = String.valueOf(r.params.get("operation"));
    for (String key : Arrays.asList("modifiedAt", "ownerSourceSize"))
      if (p.hasNonNull(key) && !number(p.path(key))) throw error("PROTOCOL_ERROR");
    if (r.kind.equals("workspaceFiles")) {
      if (op.equals("download")) {
        if (!p.path("bytes").isBinary() || !number(p.path("size"))) throw error("PROTOCOL_ERROR");
        strings(p, "fileName mimeType", 8192);
        return;
      }
      if (!p.path("workspace").isTextual() || !p.path("truncated").isBoolean())
        throw error("PROTOCOL_ERROR");
      strings(p, "workspace relativePath query", 8192);
      if (op.equals("tree") || op.equals("search")) {
        entries(p.path("entries"), 0, new int[] {0});
        return;
      }
      if (!number(p.path("size"))
          || !Arrays.asList("text", "image", "pdf", "binary").contains(text(p, "kind")))
        throw error("PROTOCOL_ERROR");
      strings(p, "content", 1048576);
      strings(p, "dataUrl", 10000000);
      strings(p, "mimeType", 256);
      return;
    }
    switch (op) {
      case "create":
      case "manifest":
        strings(p, "previewSessionId kind mimeType sourceVersion entryPath", 8192);
        for (String key : Arrays.asList("previewSessionId", "kind", "mimeType", "sourceVersion"))
          if (!p.path(key).isTextual() || p.path(key).asText().isEmpty())
            throw error("PROTOCOL_ERROR");
        if (!number(p.path("size"))
            || p.path("size").asLong() < 1
            || p.path("size").asLong() > 1073741824
            || !number(p.path("expiresAt"))
            || p.path("expiresAt").asLong() <= System.currentTimeMillis())
          throw error("PROTOCOL_ERROR");
        for (String key :
            Arrays.asList(
                "sourceRead",
                "sourceRange",
                "derivedView",
                "derivedExport",
                "nativeOpen",
                "clipboard"))
          if (!p.path("policy").path(key).isBoolean()) throw error("PROTOCOL_ERROR");
        break;
      case "read":
        if (!p.path("bytes").isBinary()
            || !p.path("status").isIntegralNumber()
            || p.path("status").asInt() != 200 && p.path("status").asInt() != 206)
          throw error("PROTOCOL_ERROR");
        strings(p, "mimeType sourceVersion sourceVersionEvidence ownerPreviewSessionId", 8192);
        if (!p.path("headers").isObject()) throw error("PROTOCOL_ERROR");
        p.path("headers")
            .elements()
            .forEachRemaining(
                v -> {
                  if (!v.isTextual()
                      || v.asText().length() > 16384
                      || v.asText().matches("(?s).*[\\r\\n\\x00].*")) throw error("PROTOCOL_ERROR");
                });
        break;
      case "touch":
        if (!p.path("alive").isBoolean()) throw error("PROTOCOL_ERROR");
        break;
      case "release":
        if (!p.path("released").isBoolean() || !p.path("released").asBoolean())
          throw error("PROTOCOL_ERROR");
        break;
      default:
        throw error("INVALID_ARGUMENT");
    }
  }

  static void entries(JsonNode values, int depth, int[] count) {
    if (!values.isArray() || depth > 8) throw error("PROTOCOL_ERROR");
    for (JsonNode entry : values) {
      if (++count[0] > 5000) throw error("UNSUPPORTED");
      if (!entry.isObject()
          || !entry.path("name").isTextual()
          || !entry.path("relativePath").isTextual()
          || !Arrays.asList("file", "directory", "symlink").contains(text(entry, "kind")))
        throw error("PROTOCOL_ERROR");
      strings(entry, "name relativePath kind", 8192);
      for (String key : Arrays.asList("size", "modifiedAt"))
        if (entry.has(key) && !number(entry.path(key))) throw error("PROTOCOL_ERROR");
      if (entry.has("children")) {
        if (!text(entry, "kind").equals("directory")) throw error("PROTOCOL_ERROR");
        entries(entry.path("children"), depth + 1, count);
      }
    }
  }
}
