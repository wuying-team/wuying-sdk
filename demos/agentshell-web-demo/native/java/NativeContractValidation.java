package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import java.net.*;
import java.util.*;

public final class NativeContractValidation {
  public static void check(NativeContractRequest r, boolean write) {
    if (r == null
        || r.params == null
        || r.conversationId == null
        || r.conversationId.length() > 256) throw error("INVALID_ARGUMENT");
    Map<String, String> fields = new HashMap<>();
    String[][] read = {
      {"agentRoutingConfig", ""},
      {"catalogMetadata", ""},
      {
        "conversationHistorySnapshot",
        "conversationId includeTurnResults includeArtifacts includeFileSnapshots"
      },
      {"pendingInteractionSnapshot", "conversationId"},
      {"decisionEvents", "conversationId"},
      {"nativeAttachmentPreview", "attachmentId conversationId"},
      {"workspaceFiles", "conversationId operation parameters"},
      {
        "remotePreview",
        "conversationId operation relativePath attachmentId previewSessionId resourcePath range"
      }
    };
    String[][] mutations = {
      {"artifact.save", "conversationId id kind data turnId status title messageId createdAt"},
      {"nativeAttachmentDelete", "attachmentId conversationId"},
      {"ownerAttachmentUploadBytes", "conversationId fileName mime bytesBase64 source"},
      {
        "ownerDraftCloudStage",
        "draftId conversationId uploadId fileName size mime sourceOssUrl sourceOrigin sourceFileId"
            + " sourceWyDriveId source"
      },
      {"conversation.delete", "conversationId"},
      {"conversation.fork", "conversationId turnId targetConversationId"},
      {"conversation.promote", "conversationId"},
      {"conversation.context", "conversationId sourceMode targetMode trigger"}
    };
    for (String[] row : write ? mutations : read) fields.put(row[0], row[1]);
    if (r.runtimeId == null
        || r.runtimeId.isEmpty()
        || r.runtimeId.length() > 256
        || !fields.containsKey(r.kind)) throw error("INVALID_ARGUMENT");
    String allowed = " " + fields.get(r.kind) + " ";
    for (String key : r.params.keySet())
      if (!allowed.contains(" " + key + " ")) throw error("INVALID_ARGUMENT");
    JsonNode p = Json.tree(r.params);
    if (p.has("conversationId") && !p.path("conversationId").asText().equals(r.conversationId))
      throw error("FORBIDDEN");
    if (r.kind.equals("workspaceFiles")) {
      String keys;
      switch (text(p, "operation")) {
        case "tree":
          keys = "path maxDepth maxEntries includeHidden";
          break;
        case "preview":
          keys = "path maxTextBytes maxMediaBytes";
          break;
        case "search":
          keys = "query maxResults includeHidden";
          break;
        case "download":
          keys = "path";
          break;
        default:
          throw error("INVALID_ARGUMENT");
      }
      String names = " " + keys + " ";
      p.path("parameters")
          .fieldNames()
          .forEachRemaining(
              key -> {
                if (!names.contains(" " + key + " ")) throw error("INVALID_ARGUMENT");
              });
    }
    if (r.kind.equals("remotePreview")) {
      String op = text(p, "operation");
      if (!Arrays.asList("create", "read", "touch", "release", "manifest").contains(op))
        throw error("INVALID_ARGUMENT");
      if (op.equals("read")) {
        String path = text(p, "resourcePath");
        try {
          URI u = URI.create(path);
          if (u.isAbsolute()
              || u.getFragment() != null
              || u.getUserInfo() != null
              || !path.equals("asset") && !path.startsWith("resources/")
              || u.getPath().contains("\\")
              || Arrays.asList(u.getPath().split("/")).contains("..")
              || Arrays.asList(u.getPath().split("/")).contains("."))
            throw error("INVALID_ARGUMENT");
          if (u.getRawQuery() != null)
            for (String item : u.getRawQuery().split("&"))
              if (URLDecoder.decode(item.split("=", 2)[0], "UTF-8").equals("sessionId"))
                throw error("INVALID_ARGUMENT");
        } catch (Exception e) {
          throw error("INVALID_ARGUMENT");
        }
        if (p.has("range")) {
          JsonNode range = p.path("range");
          double begin = range.path("begin").asDouble(-1), end = range.path("end").asDouble(-1);
          if (!range.isObject()
              || range.size() != 2
              || begin < 0
              || end <= begin
              || end - begin > 1048576
              || end > 1073741824
              || begin != Math.rint(begin)
              || end != Math.rint(end)) throw error("INVALID_ARGUMENT");
        } else if (path.equals("asset")) throw error("INVALID_ARGUMENT");
      }
    }
    if (Json.bytes(p).length > 16 * 1024 * 1024) throw error("INVALID_ARGUMENT");
  }
}
