package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.util.*;

/** Closed native Shell contract extension under the existing SDK auth/runtime/operation owner. */
public final class NativeContractSupport {
  private static ObjectNode params(NativeContractRequest r) {
    if (r.runtimeId == null || r.runtimeId.isEmpty()) throw error("INVALID_ARGUMENT");
    ObjectNode p = Json.object();
    for (Map.Entry<String, Object> e : r.params.entrySet())
      p.set(e.getKey(), Json.tree(e.getValue()));
    if (!r.conversationId.isEmpty()) {
      if (p.has("conversationId") && !p.path("conversationId").asText().equals(r.conversationId))
        throw error("FORBIDDEN");
      p.put("conversationId", r.conversationId);
    }
    p.remove("runtimeId");
    return p;
  }

  public static Snapshot<JsonNode> read(BusinessService s, CallContext c, NativeContractRequest r) {
    NativeContractValidation.check(r, false);
    if (r.kind.equals("workspaceFiles") || r.kind.equals("remotePreview")) {
      BusinessService.Target before = s.runtime(c, r.runtimeId);
      JsonNode value = NativePublicContract.resource(r, NativeWorkspaceResource.read(s, c, r));
      if (s.runtime(c, r.runtimeId) != before) throw error("FORBIDDEN");
      Projection projection =
          BusinessService.projection("ready", "complete", before.installation, hash(value));
      projection.readinessDomain = "summaries";
      return BusinessService.snapshot(value, projection);
    }
    if (r.kind.equals("decisionEvents")) {
      Projector.View view = s.conversationView(c, r);
      ArrayNode result = Json.array();
      Set<String> deleted = new HashSet<>();
      if (view.entries != null)
        for (Projector.Entry entry : view.entries)
          if (entry.source().equals("store")
              && entry.type().equals("conversation")
              && (text(entry.p, "op").equals("delete")
                  || !number(entry.p, "deleted_at").equals("0")))
            deleted.add(text(entry.p, "conversation_id"));
      if (view.entries != null)
        for (Projector.Entry entry : view.entries) {
          JsonNode p = entry.p, b = p.path("body"), value = b.path("value");
          String owner = text(p, "conversation_id"),
              turn = text(p, "run_id"),
              root = text(p, "presentation_conversation_id"),
              name = text(b, "name");
          if (root.isEmpty() && text(entry.row, "RootConversationID").equals(owner)) root = owner;
          if (!entry.source().equals("hub")
              || !entry.type().equals("hub_frame")
              || !text(p, "visibility").equals("public")
              || !text(p, "frame_type").equals("CUSTOM")
              || !text(b, "type").equals("CUSTOM")
              || !Arrays.asList(
                      "approval.auto-approved",
                      "approval.auto-denied",
                      "agent-gateway.approval.auto-approved.v1",
                      "agent-gateway.approval.auto-denied.v1")
                  .contains(name)
              || !root.equals(r.conversationId)
              || deleted.contains(root)
              || deleted.contains(owner)
              || owner.isEmpty()
              || turn.isEmpty()
              || text(value, "permissionId").isEmpty() && text(value, "toolCallId").isEmpty())
            continue;
          if (value.has("conversationId") && !text(value, "conversationId").equals(owner)
              || value.has("turnId") && !text(value, "turnId").equals(turn)) continue;
          ObjectNode clean = Json.object();
          for (String key :
              Arrays.asList(
                  "conversationId",
                  "permissionId",
                  "toolCallId",
                  "command",
                  "scopeType",
                  "scopeValue",
                  "riskLevel",
                  "reason",
                  "permission",
                  "cwd",
                  "filePath",
                  "detail",
                  "userAuthorization",
                  "title")) if (value.path(key).isTextual()) clean.set(key, value.get(key));
          if (Json.bytes(clean).length > 32768 || result.size() >= 512) throw error("UNSUPPORTED");
          result.add(
              object(
                  "runtimeId",
                  r.runtimeId,
                  "conversationId",
                  root,
                  "ownerConversationId",
                  owner,
                  "turnId",
                  turn,
                  "eventId",
                  "approval:"
                      + hash(
                          Json.tree(
                              Arrays.asList(
                                  r.runtimeId,
                                  root,
                                  owner,
                                  turn,
                                  entry.id(),
                                  number(p, "sequence"),
                                  name))),
                  "sequence",
                  number(p, "sequence"),
                  "name",
                  name,
                  "value",
                  clean));
        }
      return BusinessService.snapshot(result, view.projection);
    }
    ObjectNode p = params(r);
    JsonNode result;
    String method = "";
    if (r.kind.equals("catalogMetadata")) result = s.catalog(c, r.runtimeId).agents.deepCopy();
    else {
      if (r.kind.equals("agentRoutingConfig")) method = "gateway.getAgentRoutingConfig";
      else if (r.kind.equals("pendingInteractionSnapshot"))
        method = "gateway.listPendingInteractions";
      else if (r.kind.equals("nativeAttachmentPreview")) method = "gateway.getAttachmentPreview";
      else if (!r.kind.equals("conversationHistorySnapshot")) throw error("UNSUPPORTED");
      JsonNode capabilities = s.call(c, r.runtimeId, "initialize", object("protocol", "agui"));
      Set<String> methods = new HashSet<>();
      for (JsonNode v : capabilities.path("methods")) methods.add(v.asText());
      if (r.kind.equals("conversationHistorySnapshot")) {
        if (r.conversationId.isEmpty()) throw error("INVALID_ARGUMENT");
        ObjectNode value = Json.object();
        for (String m :
            Arrays.asList(
                "gateway.getSession", "gateway.getArtifacts", "gateway.getFileSnapshots")) {
          if (m.equals("gateway.getArtifacts")
                  && p.has("includeArtifacts")
                  && !p.path("includeArtifacts").asBoolean()
              || m.equals("gateway.getFileSnapshots")
                  && p.has("includeFileSnapshots")
                  && !p.path("includeFileSnapshots").asBoolean()) continue;
          if (!methods.contains(m)) throw error("UNSUPPORTED");
          ObjectNode request = object("conversationId", r.conversationId);
          String key = "session";
          if (m.equals("gateway.getSession")) request.put("projectionOnly", true);
          else if (m.equals("gateway.getArtifacts")) key = "artifacts";
          else key = "fileSnapshots";
          value.set(key, s.call(c, r.runtimeId, m, request));
        }
        result = value;
      } else {
        if (!methods.contains(method)) throw error("UNSUPPORTED");
        if (r.kind.equals("agentRoutingConfig")) p = Json.object();
        result = s.call(c, r.runtimeId, method, p);
      }
    }
    if (Json.bytes(result).length > 16 * 1024 * 1024) throw error("UNSUPPORTED");
    NativeReadOwner.check(r, result);
    result = NativePublicContract.read(r.kind, result, Json.tree(r.params));
    Projection projection =
        BusinessService.projection(
            "ready", "complete", s.runtime(c, r.runtimeId).installation, hash(result));
    projection.readinessDomain = "summaries";
    return BusinessService.snapshot(result, projection);
  }

  public static String method(String kind) {
    switch (kind) {
      case "artifact.save":
        return "gateway.saveArtifact";
      case "nativeAttachmentDelete":
        return "gateway.deleteAttachment";
      case "ownerAttachmentUploadBytes":
        return "gateway.uploadAttachment";
      case "ownerDraftCloudStage":
        return "gateway.stageAttachmentFromCloudFile";
      case "conversation.delete":
        return "gateway.deleteSession";
      case "conversation.fork":
        return "gateway.forkSession";
      case "conversation.promote":
        return "gateway.promoteConversationToGroup";
      case "conversation.context":
        return "gateway.buildConversationContext";
      default:
        throw error("INVALID_ARGUMENT");
    }
  }

  public static JsonNode mutate(BusinessService s, CallContext c, NativeContractRequest r) {
    NativeContractValidation.check(r, true);
    ObjectNode p = params(r);
    if (r.kind.equals("artifact.save") && p.has("messageId")) {
      p.set("msgId", p.get("messageId"));
      p.remove("messageId");
    }
    if (r.kind.equals("ownerDraftCloudStage")) {
      p.put(
          "idempotencyKey",
          hash(
              Json.tree(
                  Arrays.asList(
                      r.runtimeId,
                      s.runtime(c, r.runtimeId).installation,
                      p.path("draftId").asText(),
                      p.path("uploadId").asText()))));
      p.remove("uploadId");
      if (!p.has("source")) p.put("source", "picker");
    }
    return NativeWriteContract.normalize(r, s.call(c, r.runtimeId, method(r.kind), p));
  }

  public static JsonNode committedSummary(JsonNode value, String source) {
    JsonNode p = parse(value);
    if (p.path("contentRedacted").asBoolean())
      return object("artifacts", Json.array(), "contentRedacted", true);
    if (!p.path("artifacts").isArray() || p.path("artifacts").size() > 20) return null;
    ArrayNode files = Json.array();
    for (JsonNode row : p.path("artifacts")) {
      String owner = text(row, "source_conversation_id");
      if (owner.isEmpty()) owner = source;
      String path = text(row, "path");
      if (path.isEmpty()
          || path.matches("(?s).*[\\x00\\r\\n].*")
          || path.length() > 8192
          || owner.isEmpty()
          || owner.length() > 256
          || !source.isEmpty() && !source.equals(owner)) return null;
      ObjectNode file = object("path", path, "sourceConversationId", owner);
      for (String[] key :
          new String[][] {
            {"preview_path", "previewPath"}, {"summary", "summary"}, {"artifact_id", "artifactId"}
          })
        if (row.has(key[0])) {
          if (!row.get(key[0]).isTextual()
              || row.get(key[0]).asText().length() > (key[0].equals("summary") ? 4096 : 8192)
              || !key[0].equals("summary")
                  && row.get(key[0]).asText().matches("(?s).*[\\x00\\r\\n].*")) return null;
          file.set(key[1], row.get(key[0]));
        }
      files.add(file);
    }
    if (Json.bytes(files).length > 262144) return null;
    ObjectNode out = object("artifacts", files);
    if (!source.isEmpty()) out.put("sourceConversationId", source);
    return out;
  }

  public static void redact(Projector.View v, List<Projector.Entry> entries) {
    for (Message message : v.messages) {
      boolean hidden =
          message.committedSummary != null
              && message.committedSummary.path("contentRedacted").asBoolean();
      JsonNode bubble = null;
      for (Projector.Entry e : entries)
        if (e.source().equals("store")
            && e.type().equals("conversation_message")
            && text(e.p, "id").equals(message.messageId)
            && text(e.p, "conversation_id").equals(message.conversationId)) bubble = e.p;
      NativeUserInput.apply(message, bubble, entries);
      if (bubble != null) {
        String owner = text(bubble, "source_conversation_id"), first = "", last = "";
        if (!owner.isEmpty()) {
          for (Projector.Entry e : entries)
            if (e.source().equals("store")
                && Projector.item(e.type())
                && text(e.p, "conversation_id").equals(owner)
                && text(e.p, "turn_id").equals(message.turnId)) {
              if (text(e.p, "msg_id").equals(text(bubble, "start_item_id")))
                first = number(e.p, "position");
              if (text(e.p, "msg_id").equals(text(bubble, "end_item_id")))
                last = number(e.p, "position");
            }
          if (!first.isEmpty() && !last.isEmpty())
            for (Projector.Entry e : entries)
              if (e.source().equals("store")
                  && Projector.item(e.type())
                  && text(e.p, "conversation_id").equals(owner)
                  && text(e.p, "turn_id").equals(message.turnId)
                  && compare(number(e.p, "position"), first) >= 0
                  && compare(number(e.p, "position"), last) <= 0
                  && parse(e.p.get("data_json")).path("contentRedacted").asBoolean()) hidden = true;
        }
      }
      if (hidden) {
        message.blocks.clear();
        message.inputBlocks = null;
        message.controlInputMessageId = null;
        message.committedSummary = object("artifacts", Json.array(), "contentRedacted", true);
        v.items.put(message.messageId, new ArrayList<>());
      }
    }
  }
}
