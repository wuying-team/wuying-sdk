package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.io.*;
import java.net.*;
import java.util.*;

/** Existing authorized desktop resource protocol, wholly inside the JVM SDK owner. */
public final class NativeWorkspaceResource {
  private static void query(StringBuilder value, String key, Object data) {
    value.append(value.length() == 0 ? '?' : '&');
    try {
      value
          .append(URLEncoder.encode(key, "UTF-8"))
          .append('=')
          .append(URLEncoder.encode(String.valueOf(data), "UTF-8"));
    } catch (UnsupportedEncodingException e) {
      throw error("INVALID_ARGUMENT");
    }
  }

  private static URI endpoint(String value) {
    try {
      if (!value.contains("://")) value = "https://" + value;
      URI uri = URI.create(value);
      if (uri.getScheme().equals("wss")) uri = URI.create("https:" + value.substring(4));
      String host = uri.getHost();
      if (!uri.getScheme().equals("https")
          || uri.getUserInfo() != null
          || uri.getRawQuery() != null
          || uri.getRawFragment() != null
          || host == null
          || !host.contains(".")
          || host.matches(
              "(?i)(localhost|127\\..*|10\\..*|192\\.168\\..*|169\\.254\\..*|172\\.(1[6-9]|2[0-9]|3[01])\\..*)"))
        throw error("PROTOCOL_ERROR");
      return uri;
    } catch (IllegalArgumentException e) {
      throw error("PROTOCOL_ERROR");
    }
  }

  public static JsonNode read(BusinessService s, CallContext ctx, NativeContractRequest r) {
    if (r.runtimeId.isEmpty() || r.conversationId.isEmpty()) throw error("INVALID_ARGUMENT");
    if (!s.nativeResourceGate.tryAcquire()) throw error("CONFLICT");
    try (CallContext c = ctx.child(java.time.Duration.ofSeconds(45))) {
      ConversationReadQuery binding = new ConversationReadQuery();
      binding.conversationId = r.conversationId;
      binding.runtimeId = r.runtimeId;
      ConversationReadBinding resolved = s.history.resolve(c, binding);
      if (!resolved.runtimeId.equals(r.runtimeId)) throw error("FORBIDDEN");
      BusinessService.Target target = s.runtime(c, r.runtimeId);
      CloudService cloud = new CloudService(s);
      JsonNode resource = null;
      for (int page = 1; page <= 100; page++) {
        JsonNode raw =
            cloud.app(
                c,
                "ListAgentInstances",
                CloudService.params(
                    "AgentPlatform",
                    "ENTERPRISE_AGENTIC_COMPUTER",
                    "PageNumber",
                    String.valueOf(page),
                    "PageSize",
                    "100"));
        JsonNode rows = raw.path("Data");
        if (!rows.isArray()) throw error("PROTOCOL_ERROR");
        for (JsonNode row : rows)
          if (text(row, "RuntimeId").equals(r.runtimeId)) {
            if (resource != null) throw error("FORBIDDEN");
            resource = row;
          }
        if (rows.size() < 100) break;
        if (page == 100) throw error("UNSUPPORTED");
      }
      if (resource == null) throw error("FORBIDDEN");
      JsonNode info = resource.path("RuntimeResourceInfo");
      String desktop = text(info, "ResourceId"), region = text(resource, "RegionId");
      if (desktop.isEmpty()
          || !region.matches("[a-z0-9-]{1,64}")
          || info.has("ResourceStatus") && !text(info, "ResourceStatus").equals("Running"))
        throw error("RUNTIME_OFFLINE");
      JsonNode scene =
          cloud.call(
              c,
              URI.create("https://ecd." + region + ".aliyuncs.com"),
              "GenerateSceneKey",
              "2020-10-02",
              CloudService.params(
                  "DesktopId", desktop, "RegionId", region, "Scene", "AgentGateway"));
      URI base = endpoint(text(scene, "BaseUrl"));
      String key = text(scene, "Key");
      if (key.isEmpty() || key.length() > 8192 || key.matches(".*[\\x00-\\x20\\x7f].*"))
        throw error("PROTOCOL_ERROR");
      JsonNode p = Json.tree(r.params);
      String op = text(p, "operation"), method = "GET", route = "/files/v1/" + op;
      ObjectNode body = null;
      if (r.kind.equals("remotePreview")) {
        if (op.equals("create")) {
          method = "POST";
          body =
              object(
                  "sessionId",
                  r.conversationId,
                  "mode",
                  "auto",
                  "clientCapabilities",
                  object("rangeAsset", true, "webSession", true, "pageSet", false));
          if (p.has("attachmentId")) {
            route = "/preview/v1/attachment-sessions";
            body.put("conversationId", r.conversationId);
            body.set("attachmentId", p.get("attachmentId"));
          } else {
            route = "/preview/v1/sessions";
            body.set("path", p.get("relativePath"));
          }
        } else {
          String id = text(p, "previewSessionId");
          if (!id.matches("[a-fA-F0-9]{32}")) throw error("INVALID_ARGUMENT");
          route = "/preview/v1/sessions/" + id;
          switch (op) {
            case "read":
              route += "/" + text(p, "resourcePath");
              break;
            case "touch":
              method = "POST";
              route += "/touch";
              break;
            case "manifest":
              route += "/manifest";
              break;
            case "release":
              method = "DELETE";
              break;
            default:
              throw error("INVALID_ARGUMENT");
          }
        }
      } else if (!Arrays.asList("tree", "preview", "search", "download").contains(op))
        throw error("INVALID_ARGUMENT");
      URI relative = URI.create(route);
      if (relative.isAbsolute()
          || relative.getPath().contains("\\")
          || Arrays.asList(relative.getPath().split("/")).contains(".."))
        throw error("INVALID_ARGUMENT");
      StringBuilder params =
          new StringBuilder(relative.getRawQuery() == null ? "" : "?" + relative.getRawQuery());
      query(params, "sessionId", r.conversationId);
      p.path("parameters")
          .fields()
          .forEachRemaining(e -> query(params, e.getKey(), e.getValue().asText()));
      URL url =
          URI.create(base.toString().replaceAll("/+$", "") + relative.getRawPath() + params)
              .toURL();
      HttpURLConnection connection = (HttpURLConnection) url.openConnection();
      connection.setInstanceFollowRedirects(false);
      connection.setConnectTimeout(
          (int) Math.max(1, Math.min(45000, c.remainingNanos() / 1000000)));
      connection.setReadTimeout((int) Math.max(1, Math.min(45000, c.remainingNanos() / 1000000)));
      connection.setRequestMethod(method);
      connection.setRequestProperty("Authorization", "Bearer " + key);
      connection.setRequestProperty("Accept", "application/json");
      if (p.has("range"))
        connection.setRequestProperty(
            "Range",
            "bytes="
                + p.path("range").path("begin").asLong()
                + "-"
                + (p.path("range").path("end").asLong() - 1));
      try {
        if (body != null) {
          connection.setDoOutput(true);
          connection.setRequestProperty("Content-Type", "application/json");
          try (OutputStream out = connection.getOutputStream()) {
            out.write(Json.bytes(body));
          }
        }
        int status = connection.getResponseCode();
        if (status < 200 || status > 299)
          throw error(
              status == 401 || status == 403
                  ? "FORBIDDEN"
                  : status == 404 ? "NOT_FOUND" : "BUSINESS_REJECTED");
        s.life.check(c);
        if (s.runtime(c, r.runtimeId) != target) throw error("FORBIDDEN");
        if (op.equals("release")) return object("released", true);
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        try (InputStream in = connection.getInputStream()) {
          byte[] buffer = new byte[65536];
          int n;
          while ((n = in.read(buffer)) != -1) {
            s.life.check(c);
            if (output.size() + n > 16 * 1024 * 1024) throw error("UNSUPPORTED");
            output.write(buffer, 0, n);
          }
        }
        byte[] bytes = output.toByteArray();
        if (op.equals("download") || r.kind.equals("remotePreview") && op.equals("read")) {
          ObjectNode headers = Json.object();
          for (String name :
              Arrays.asList(
                  "content-type",
                  "content-range",
                  "accept-ranges",
                  "etag",
                  "last-modified",
                  "content-security-policy",
                  "x-preview-source-version",
                  "x-content-type-options",
                  "referrer-policy")) {
            String value = connection.getHeaderField(name);
            if (value != null) headers.put(name, value);
          }
          ObjectNode result =
              object(
                  "bytes",
                  bytes,
                  "size",
                  bytes.length,
                  "status",
                  status,
                  "mimeType",
                  connection.getContentType(),
                  "headers",
                  headers);
          if (op.equals("download"))
            result.put("fileName", PathsForNative.fileName(text(p.path("parameters"), "path")));
          if (r.kind.equals("remotePreview")
              && text(p, "resourcePath").equals("asset")
              && !headers.has("x-preview-source-version")) {
            NativeContractRequest query = new NativeContractRequest();
            query.runtimeId = r.runtimeId;
            query.conversationId = r.conversationId;
            query.kind = r.kind;
            query.params.put("operation", "manifest");
            query.params.put("previewSessionId", p.path("previewSessionId").asText());
            JsonNode manifest = read(s, c, query);
            result.set("sourceVersion", manifest.path("sourceVersion"));
            result.put("sourceVersionEvidence", "owner-manifest");
            result.set("ownerPreviewSessionId", manifest.path("previewSessionId"));
            result.set("ownerSourceSize", manifest.path("size"));
          }
          return result;
        }
        JsonNode value = Json.parse(bytes);
        if (op.equals("touch") && value.path("alive").asBoolean()) {
          NativeContractRequest query = new NativeContractRequest();
          query.runtimeId = r.runtimeId;
          query.conversationId = r.conversationId;
          query.kind = r.kind;
          query.params.put("operation", "manifest");
          query.params.put("previewSessionId", p.path("previewSessionId").asText());
          return object("alive", true, "descriptor", read(s, c, query));
        }
        return value;
      } finally {
        connection.disconnect();
      }
    } catch (IOException | IllegalArgumentException e) {
      throw error("RUNTIME_OFFLINE");
    } finally {
      s.nativeResourceGate.release();
    }
  }

  private static final class PathsForNative {
    static String fileName(String value) {
      return value.replace('\\', '/').substring(value.replace('\\', '/').lastIndexOf('/') + 1);
    }
  }
}
