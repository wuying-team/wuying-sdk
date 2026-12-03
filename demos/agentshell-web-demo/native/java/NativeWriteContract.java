package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

/** The operation owner validates and compacts native receipts before recording succeeded. */
public final class NativeWriteContract {
  private static BusinessException bad() {
    return new BusinessException("PROTOCOL_ERROR", "unknown");
  }

  public static JsonNode normalize(NativeContractRequest request, JsonNode value) {
    JsonNode p = Json.tree(request.params);
    String kind = request.kind;
    if (Json.bytes(value).length > 16 * 1024 * 1024) throw bad();
    if (kind.equals("artifact.save")) {
      if (!text(value, "id").equals(text(p, "id"))
          || !value.path("updatedAt").isIntegralNumber()
          || value.path("updatedAt").asLong() < 0) throw bad();
      return NativePublicContract.pick(value, "id updatedAt");
    }
    if (kind.equals("nativeAttachmentDelete")) {
      if (!value.path("ok").asBoolean()) throw bad();
      return object("ok", true);
    }
    if (kind.equals("ownerAttachmentUploadBytes")) {
      if (!text(value, "conversationId").equals(request.conversationId)
          || text(value, "id").isEmpty()
          || !value.has("createdAt")
          || !value.has("updatedAt")
          || text(value, "status").isEmpty()
          || text(value, "kind").isEmpty()) throw bad();
      return NativePublicContract.pick(
          value,
          "id conversationId turnId kind source originalName mime size sha256 localPath"
              + " workspacePath textCachePath previewText metadata retention status createdAt"
              + " updatedAt");
    }
    if (kind.equals("ownerDraftCloudStage")) {
      JsonNode staged = value.path("staged"), attachment = staged.path("attachment");
      if (!text(staged, "draftId").equals(text(p, "draftId"))
          || !text(staged, "status").equals("ready")
          || !text(value.path("transfer"), "state").equals("ready")
          || text(attachment, "id").isEmpty()
          || !text(attachment, "name").equals(text(p, "fileName"))
          || !number(attachment, "size").equals(number(p, "size"))) throw bad();
      return object(
          "staged",
          object(
              "draftId",
              staged.path("draftId"),
              "status",
              "ready",
              "source",
              staged.path("source"),
              "previewText",
              staged.path("previewText"),
              "attachment",
              NativePublicContract.pick(attachment, "id name mime size kind")),
          "transfer",
          object("state", "ready"));
    }
    if (kind.equals("conversation.delete")) {
      if (!text(value, "conversationId").equals(request.conversationId)
          || !value.path("deleted").asBoolean()) throw bad();
      return object("conversationId", request.conversationId, "deleted", true);
    }
    if (kind.equals("conversation.fork") || kind.equals("conversation.promote")) {
      JsonNode conversation =
          value.has("conversation")
              ? value.path("conversation")
              : value.path("session").path("conversation");
      String target = text(value, "targetConversationId");
      if (target.isEmpty()) target = text(conversation, "id");
      if (target.isEmpty()
          || target.equals(request.conversationId)
          || kind.equals("conversation.fork") && !target.equals(text(p, "targetConversationId")))
        throw bad();
      return object(
          "conversationId",
          request.conversationId,
          "targetConversationId",
          target,
          "created",
          value.get("created"),
          "idempotent",
          value.get("idempotent"));
    }
    if (kind.equals("conversation.context")) {
      if (!text(value, "conversation_id").equals(request.conversationId)
          || value.path("schema_version").asInt() != 1
          || !text(value, "source_mode").equals(text(p, "sourceMode"))
          || !text(value, "target_mode").equals(text(p, "targetMode"))) throw bad();
      return object(
          "data",
          NativePublicContract.pick(
              value,
              "schema_version policy handoff_id summary_id conversation_id source_mode target_mode"
                  + " snapshot compressed_summary recent_items task_facts artifact_refs truncation"
                  + " content_hash recovery_attachments recovery trigger session_metadata"
                  + " invocation_context"));
    }
    throw bad();
  }

  public static JsonNode recover(ObjectNode record, JsonNode raw) {
    String kind = text(record, "kind");
    if (!kind.startsWith("native.")) return null;
    try {
      NativeContractRequest request = new NativeContractRequest();
      request.kind = kind.substring(7);
      request.runtimeId = text(record, "runtimeId");
      request.conversationId = text(record.path("wire"), "conversationId");
      JsonNode expected = record.path("identity").path("nativeExpected");
      expected
          .fields()
          .forEachRemaining(
              e -> request.params.put(e.getKey(), Json.convert(e.getValue(), Object.class)));
      return normalize(request, raw);
    } catch (BusinessException e) {
      return null;
    }
  }
}
