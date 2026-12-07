package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import java.util.*;

final class NativeReadOwner {
  static String alias(JsonNode row, String a, String b) {
    if (row.has(a) && row.has(b) && !row.get(a).equals(row.get(b))) throw error("PROTOCOL_ERROR");
    JsonNode v = row.has(a) ? row.get(a) : row.path(b);
    if (!v.isTextual() || v.asText().trim().isEmpty() || v.asText().length() > 256)
      throw error("PROTOCOL_ERROR");
    return v.asText();
  }

  static void rows(JsonNode value, String owner) {
    if (!value.isArray() || value.size() > 10000) throw error("PROTOCOL_ERROR");
    Set<String> seen = new HashSet<>();
    for (JsonNode row : value) {
      NativeResourceValidation.strings(
          row,
          "ID id ConversationID conversationId kind status AgentID agentId EnvironmentType"
              + " environmentType EnvironmentID environmentId Status ResultJSON resultJson turnId"
              + " runId filePath msgId toolCallId beforeHash afterHash beforeBlob afterBlob",
          16 * 1024 * 1024);
      for (String key :
          Arrays.asList(
              "startedAt", "StartedAt", "finishedAt", "FinishedAt", "createdAt", "updatedAt"))
        if (row.hasNonNull(key)) {
          JsonNode stamp = row.path(key);
          boolean valid = NativeResourceValidation.number(stamp);
          if (stamp.isTextual() && stamp.asText().matches("0|[1-9][0-9]{0,15}"))
            valid =
                new java.math.BigInteger(stamp.asText())
                        .compareTo(new java.math.BigInteger("9007199254740991"))
                    <= 0;
          if (!valid) throw error("PROTOCOL_ERROR");
        }
      if (!row.isObject()
          || !seen.add(alias(row, "id", "ID"))
          || owner != null && !alias(row, "conversationId", "ConversationID").equals(owner))
        throw error("PROTOCOL_ERROR");
    }
  }

  static void check(NativeContractRequest r, JsonNode value) {
    String cid = r.conversationId;
    JsonNode params = Json.tree(r.params);
    switch (r.kind) {
      case "conversationHistorySnapshot":
        JsonNode session = value.path("session");
        NativeResourceValidation.strings(
            session.path("conversation"),
            "id name agentId agentName conversationRole parentConversationId directory workspace"
                + " workspaceMode",
            8192);
        if (!text(session.path("conversation"), "id").equals(cid)) throw error("PROTOCOL_ERROR");
        if (session.hasNonNull("readProjection")) throw error("SYNC_NOT_READY");
        rows(session.path("turns"), cid);
        for (String key : Arrays.asList("artifacts", "fileSnapshots")) {
          String flag = key.equals("artifacts") ? "includeArtifacts" : "includeFileSnapshots";
          if (!params.has(flag) || params.path(flag).asBoolean()) {
            JsonNode v = value.path(key);
            rows(v.isArray() ? v : v.path(key), cid);
          }
        }
        if (session.hasNonNull("groupActiveChildren")) {
          JsonNode children = session.path("groupActiveChildren");
          if (!children.isArray() || children.size() > 512) throw error("PROTOCOL_ERROR");
          for (JsonNode child : children)
            if (!text(child, "parentConversationId").equals(cid)
                || !text(child, "conversationRole").equals("child")
                || text(child, "conversationId").isEmpty()
                || text(child, "conversationId").equals(cid)
                || text(child, "turnId").isEmpty()
                || text(child, "memberId").isEmpty()) throw error("PROTOCOL_ERROR");
        }
        break;
      case "pendingInteractionSnapshot":
        if (!value.isArray() || value.size() > 512) throw error("PROTOCOL_ERROR");
        if (Json.bytes(value).length > 1048576) throw error("UNSUPPORTED");
        Set<String> seen = new HashSet<>();
        for (JsonNode row : value) {
          if (!row.isObject()
              || text(row, "id").isEmpty()
              || !seen.add(text(row, "id"))
              || !text(row, "conversationId").equals(cid)
              || text(row, "turnId").isEmpty()) throw error("PROTOCOL_ERROR");
          for (String key : Arrays.asList("sessionID", "sessionId"))
            if (row.has(key) && !text(row, key).equals(cid)) throw error("PROTOCOL_ERROR");
          if (!Arrays.asList("approval", "question").contains(text(row, "interactionType"))
              || Json.bytes(row).length > 32768) throw error("UNSUPPORTED");
        }
        break;
      case "agentRoutingConfig":
        NativeResourceValidation.strings(
            value.path("primaryAgent"), "instanceId catalogId slug", 256);
        break;
      case "catalogMetadata":
        for (JsonNode row : value) {
          NativeResourceValidation.strings(
              row, "id slug catalogId envType envId adapterType type", 256);
          NativeResourceValidation.strings(row.path("routing"), "role mode primaryAgentId", 256);
        }
        break;
      case "nativeAttachmentPreview":
        if (!text(value, "attachmentId").equals(text(params, "attachmentId"))
            || value.hasNonNull("readProjection")) throw error("PROTOCOL_ERROR");
        if (Json.bytes(value).length > 15000000) throw error("UNSUPPORTED");
        for (String key :
            Arrays.asList(
                "kind", "mime", "title", "text", "dataUrl", "localPath", "unavailableReason"))
          if (value.hasNonNull(key) && !value.path(key).isTextual()) throw error("PROTOCOL_ERROR");
        break;
      default:
        break;
    }
  }
}
