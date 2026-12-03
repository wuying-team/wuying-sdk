package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.*;
import java.util.*;

/** SDK-owned response projection before any native result crosses a browser transport. */
public final class NativePublicContract {
  static ObjectNode pick(JsonNode node, String keys) {
    ObjectNode out = Json.object();
    if (node != null)
      for (String key : keys.split(" ")) if (node.has(key)) out.set(key, node.get(key));
    return out;
  }

  static ArrayNode rows(JsonNode value, String keys) {
    if (value == null || !value.isArray()) throw error("PROTOCOL_ERROR");
    ArrayNode out = Json.array();
    if (value.isArray()) for (JsonNode row : value) out.add(pick(row, keys));
    return out;
  }

  static ArrayNode pendingApprovals(JsonNode value) {
    if (!value.isArray()) throw error("PROTOCOL_ERROR");
    ArrayNode out = Json.array();
    for (JsonNode row : value) {
      ObjectNode p =
          pick(
              row,
              "id conversationId turnId interactionType title message description command"
                  + " permission cwd filePath toolCallId patterns questions options"
                  + " allowedDecisions metadata context pushContent expiresAtMs nativeInputOnly"
                  + " approval approvalArguments approvalAccesses approvalReasons"
                  + " approvalEscalation approvalReview approvalSessionScope approvalCacheability"
                  + " approvalProposedRule risk detail");
      JsonNode metadata = row.path("metadata");
      if (metadata.isTextual()) {
        try {
          metadata =
              Json.parse(metadata.asText().getBytes(java.nio.charset.StandardCharsets.UTF_8));
        } catch (RuntimeException ignored) {
        }
      }
      for (String source : Arrays.asList("escalation", "review")) {
        String key = source.equals("review") ? "approvalReview" : "approvalEscalation";
        if (!p.has(key)) {
          JsonNode v = row.path("lookup").get(source);
          if (v == null || v.isNull()) v = metadata.get(source);
          if (v != null) p.set(key, v);
        }
      }
      JsonNode request = row.path("approvalRequest");
      if (request.isMissingNode() || request.isNull()) request = metadata.path("request");
      if (request.isMissingNode() || request.isNull()) request = row.path("lookup").path("request");
      if (request.isMissingNode() || request.isNull()) request = row.path("request");
      if (!request.isMissingNode() && !request.isNull()) {
        ObjectNode view = pick(request, "command toolCallId cacheability proposedRule");
        if (request.has("intent")) {
          ObjectNode intent = pick(request.path("intent"), "toolName tool_name arguments accesses");
          if (request.path("intent").has("sessionScope"))
            intent.set(
                "sessionScope", pick(request.path("intent").path("sessionScope"), "description"));
          view.set("intent", intent);
        }
        if (request.has("evaluation"))
          view.set("evaluation", pick(request.path("evaluation"), "risk reasons"));
        p.set("approvalRequest", view);
      }
      out.add(p);
    }
    return out;
  }

  static JsonNode inlineApproval(JsonNode props, String id, String owner, String turn) {
    ObjectNode raw = ((ObjectNode) props).deepCopy();
    raw.remove(Arrays.asList("sessionID", "sessionId"));
    raw.put("id", id);
    raw.put("conversationId", owner);
    raw.put("turnId", turn);
    raw.put("interactionType", "approval");
    ObjectNode out = (ObjectNode) pendingApprovals(Json.array().add(raw)).get(0);
    String display =
        "approval approvalArguments approvalAccesses approvalReasons approvalEscalation"
            + " approvalReview approvalSessionScope approvalCacheability approvalProposedRule risk"
            + " detail";
    JsonNode sourceMetadata = displayObject(out.path("metadata")),
        sourceContext = displayObject(out.path("context"));
    ObjectNode metadata = pick(sourceMetadata, "command permission toolCallId " + display),
        context = pick(sourceContext, "command cwd filePath permission"),
        extra = pick(sourceContext.path("extra"), display);
    out.remove(Arrays.asList("metadata", "context"));
    if (metadata.size() > 0) out.set("metadata", metadata);
    if (extra.size() > 0) context.set("extra", extra);
    if (context.size() > 0) out.set("context", context);
    return Json.bytes(out).length <= 32768 ? out : null;
  }

  static JsonNode displayObject(JsonNode value) {
    if (value.isTextual()) {
      try {
        return Json.parse(value.asText().getBytes(java.nio.charset.StandardCharsets.UTF_8));
      } catch (RuntimeException ignored) {
        return Json.object();
      }
    }
    return value;
  }

  public static JsonNode read(String kind, JsonNode value, JsonNode params) {
    if (kind.equals("catalogMetadata")) {
      ArrayNode out = Json.array();
      for (JsonNode row : value) {
        ObjectNode p = pick(row, "id slug catalogId envType envId");
        String adapter = fallback(text(row, "adapterType"), text(row, "type"));
        if (!adapter.isEmpty()) p.put("adapterType", adapter);
        if (row.has("routing"))
          p.set("routing", pick(row.path("routing"), "role mode primaryAgentId"));
        if (row.has("features")) {
          ObjectNode features = Json.object();
          for (String key : Arrays.asList("thinking", "approval", "steer", "fork"))
            if (row.path("features").path(key).isBoolean())
              features.set(key, row.path("features").get(key));
          p.set("features", features);
        }
        out.add(p);
      }
      return out;
    }
    if (kind.equals("agentRoutingConfig"))
      return object("primaryAgent", pick(value.path("primaryAgent"), "instanceId catalogId slug"));
    if (kind.equals("nativeAttachmentPreview"))
      return pick(value, "attachmentId kind mime title text dataUrl localPath unavailableReason");
    if (kind.equals("pendingInteractionSnapshot")) {
      if (value.isArray()) return pendingApprovals(value);
      ObjectNode out = pick(value, "conversationId ownerConversationId scope");
      if (value.has("items")) out.set("items", pendingApprovals(value.get("items")));
      return out;
    }
    if (kind.equals("conversationHistorySnapshot")) {
      JsonNode raw = value.path("session");
      ObjectNode
          session = pick(raw, "readProjection groupActiveChildren coordinatorConversationId"),
          conversation =
              pick(
                  raw.path("conversation"),
                  "id name agentId createdAt updatedAt lastActivityAt conversationRole"
                      + " parentConversationId directory workspaceMode");
      if (raw.hasNonNull("groupActiveChildren"))
        session.set(
            "groupActiveChildren",
            rows(
                raw.get("groupActiveChildren"),
                "parentConversationId conversationRole conversationId turnId memberId label"
                    + " startedAt plan"));
      if (raw.hasNonNull("readProjection"))
        session.set("readProjection", pick(raw.get("readProjection"), "stale"));
      JsonNode extra = raw.path("conversation").path("extra");
      if (extra.isTextual() && !extra.asText().isEmpty())
        extra = Json.parse(extra.asText().getBytes(java.nio.charset.StandardCharsets.UTF_8));
      if (extra.isObject()) {
        ObjectNode safe = pick(extra, "workspace workspaceMode");
        for (String key : Arrays.asList("remoteWorkspace", "remoteWorkspaceSelection"))
          if (extra.has(key)) safe.set(key, pick(extra.get(key), "workspaceRef displayPath"));
        conversation.set("extra", safe);
      }
      session.set("conversation", conversation);
      ArrayNode turns =
          rows(
              raw.path("turns"),
              "ID id ConversationID conversationId StartedAt startedAt Status status AgentID"
                  + " agentId EnvironmentType environmentType EnvironmentID environmentId"
                  + " FinishedAt finishedAt ResultJSON resultJson");
      if (params.has("includeTurnResults") && !params.path("includeTurnResults").asBoolean())
        for (JsonNode row : turns) {
          ((ObjectNode) row).remove("resultJson");
          ((ObjectNode) row).remove("ResultJSON");
        }
      session.set("turns", turns);
      ObjectNode out = object("session", session);
      for (String key : Arrays.asList("artifacts", "fileSnapshots"))
        if (value.has(key)) {
          JsonNode v = value.get(key);
          String fields =
              key.equals("artifacts")
                  ? "id ID conversationId ConversationID turnId runId kind data createdAt status"
                      + " updatedAt"
                  : "id ID conversationId ConversationID filePath createdAt msgId toolCallId"
                      + " beforeHash afterHash beforeBlob afterBlob";
          ArrayNode filtered = rows(v.isArray() ? v : v.path(key), fields);
          out.set(key, v.isArray() ? filtered : object(key, filtered));
        }
      return out;
    }
    return value;
  }

  static JsonNode resource(com.aliyun.wuying.sdk.model.NativeContractRequest r, JsonNode value) {
    NativeResourceValidation.check(r, value);
    String op = String.valueOf(r.params.get("operation"));
    if (!value.isObject()) throw error("PROTOCOL_ERROR");
    if (r.kind.equals("remotePreview")) {
      switch (op) {
        case "create":
        case "manifest":
          ObjectNode out =
              pick(value, "previewSessionId kind mimeType sourceVersion size expiresAt entryPath");
          out.set(
              "policy",
              pick(
                  value.path("policy"),
                  "sourceRead sourceRange derivedView derivedExport nativeOpen clipboard"));
          if (op.equals("manifest")
              && !text(value, "previewSessionId")
                  .equals(String.valueOf(r.params.get("previewSessionId"))))
            throw error("PROTOCOL_ERROR");
          return out;
        case "read":
          ObjectNode bytes =
              pick(
                  value,
                  "bytes size status mimeType sourceVersion sourceVersionEvidence"
                      + " ownerPreviewSessionId ownerSourceSize");
          bytes.set(
              "headers",
              pick(
                  value.path("headers"),
                  "content-type content-range accept-ranges etag last-modified"
                      + " content-security-policy x-preview-source-version x-content-type-options"
                      + " referrer-policy"));
          return bytes;
        case "touch":
          ObjectNode touched = pick(value, "alive");
          if (value.path("alive").asBoolean()) {
            com.aliyun.wuying.sdk.model.NativeContractRequest q =
                new com.aliyun.wuying.sdk.model.NativeContractRequest();
            q.kind = r.kind;
            q.params.putAll(r.params);
            q.params.put("operation", "manifest");
            touched.set("descriptor", resource(q, value.path("descriptor")));
          }
          return touched;
        case "release":
          return pick(value, "released");
        default:
          throw error("INVALID_ARGUMENT");
      }
    }
    if (op.equals("download")) return pick(value, "bytes size mimeType fileName");
    ObjectNode out =
        pick(
            value,
            "workspace relativePath query truncated kind size modifiedAt content dataUrl mimeType");
    if (op.equals("tree") || op.equals("search"))
      out.set("entries", entries(value.path("entries"), 0, new int[] {0}));
    return out;
  }

  static ArrayNode entries(JsonNode value, int depth, int[] count) {
    if (!value.isArray() || depth > 8) throw error("PROTOCOL_ERROR");
    ArrayNode out = Json.array();
    for (JsonNode row : value) {
      if (++count[0] > 5000) throw error("UNSUPPORTED");
      ObjectNode entry = pick(row, "name relativePath kind size modifiedAt");
      if (row.has("children"))
        entry.set("children", entries(row.path("children"), depth + 1, count));
      out.add(entry);
    }
    return out;
  }
}
