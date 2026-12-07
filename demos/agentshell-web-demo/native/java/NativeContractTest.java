package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;
import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.*;
import java.util.*;
import org.junit.jupiter.api.Test;

class NativeContractTest {
  @Test
  void interactionCarriesInlineDisplayWithoutPendingRPC() {
    JsonNode frame =
        InteractionsTest.frame(
            "1",
            object(
                "requestId",
                "request",
                "kind",
                "permission",
                "title",
                "exec_command",
                "command",
                "Write-Output FIXTURE",
                "options",
                Arrays.asList("allow-once", "deny"),
                "metadata",
                object(
                    "privateGrant",
                    "discard",
                    "request",
                    object(
                        "intent",
                        object(
                            "toolName",
                            "exec_command",
                            "arguments",
                            object("cmd", "Write-Output FIXTURE"))))));
    Interaction i = InteractionsTest.project(frame).get(0).value;
    assertEquals("request", i.displayDetails.path("id").asText());
    assertEquals("child", i.displayDetails.path("conversationId").asText());
    assertEquals("turn", i.displayDetails.path("turnId").asText());
    assertEquals("Write-Output FIXTURE", i.displayDetails.path("command").asText());
    assertFalse(i.displayDetails.toString().contains("discard"));
  }

  @Test
  void pendingApprovalDisplayKeepsOnlyOwnerRequestDisplaySections() {
    JsonNode row =
        object(
            "id",
            "p",
            "conversationId",
            "owner",
            "turnId",
            "turn",
            "interactionType",
            "approval",
            "command",
            "Write-Output FIXTURE",
            "approvalArguments",
            object("cmd", "Write-Output FIXTURE"),
            "privateGrant",
            "discard",
            "lookup",
            object(
                "privateGrant",
                "discard",
                "request",
                object(
                    "privateGrant",
                    "discard",
                    "intent",
                    object(
                        "toolName",
                        "exec_command",
                        "arguments",
                        object("cmd", "Write-Output FIXTURE"),
                        "sessionScope",
                        object(
                            "description", object("zh", "same scope"), "privateGrant", "discard")),
                    "evaluation",
                    object("risk", "medium", "privateGrant", "discard"))));
    ((ObjectNode) row.path("lookup")).set("review", object("decision", "ask"));
    JsonNode result =
        NativePublicContract.read(
                "pendingInteractionSnapshot", Json.array().add(row), Json.object())
            .get(0);
    assertEquals("Write-Output FIXTURE", result.path("command").asText());
    assertEquals(
        "exec_command", result.path("approvalRequest").path("intent").path("toolName").asText());
    assertEquals("ask", result.path("approvalReview").path("decision").asText());
    assertFalse(result.has("lookup"));
    assertFalse(result.has("privateGrant"));
    assertFalse(result.path("approvalRequest").toString().contains("privateGrant"));
    JsonNode normalized =
        NativePublicContract.inlineApproval(
            object(
                "approvalRequest",
                result.path("approvalRequest"),
                "metadata",
                "{\"command\":\"Write-Output FIXTURE\",\"privateGrant\":\"discard\"}"),
            "p",
            "owner",
            "turn");
    assertEquals(
        "exec_command",
        normalized.path("approvalRequest").path("intent").path("toolName").asText());
    assertEquals("Write-Output FIXTURE", normalized.path("metadata").path("command").asText());
    assertFalse(normalized.toString().contains("discard"));
  }

  @Test
  void pendingQuestionDeadlineUsesGatewayWhileAdmissionFencesRemain() {
    for (String kind : Arrays.asList("question", "permission")) {
      JsonNode frame =
          InteractionsTest.frame(
              "1",
              object(
                  "requestId",
                  "request",
                  "kind",
                  kind,
                  "expiresAtMs",
                  1,
                  "questions",
                  Arrays.asList(
                      object("id", "q", "question", "Fixture?", "options", Arrays.asList("A"))),
                  "options",
                  Arrays.asList("allow-once")));
      Interaction i = InteractionsTest.project(frame).get(0).value;
      String version = i.writeVersion;
      assertFalse(version.isEmpty());
      if (kind.equals("question")) Interactions.checkResponse(i, version, kind);
      else
        assertEquals(
            "CONFLICT",
            assertThrows(
                    BusinessException.class, () -> Interactions.checkResponse(i, version, kind))
                .getCode());
      assertEquals(
          "CONFLICT",
          assertThrows(BusinessException.class, () -> Interactions.checkResponse(i, "stale", kind))
              .getCode());
      if (kind.equals("question")) {
        for (String state : Arrays.asList("resolved", "expired", "resolving", "unknown")) {
          i.state = state;
          assertEquals(
              "CONFLICT",
              assertThrows(
                      BusinessException.class, () -> Interactions.checkResponse(i, version, kind))
                  .getCode());
        }
        i.state = "pending";
        i.writeVersion = "";
        assertEquals(
            "CONFLICT",
            assertThrows(BusinessException.class, () -> Interactions.checkResponse(i, "", kind))
                .getCode());
      }
    }
  }

  private JsonNode wire(Object value) throws Exception {
    java.lang.reflect.Method method =
        Class.forName("com.aliyun.wuying.demo.NativeWire").getDeclaredMethod("value", Object.class);
    method.setAccessible(true);
    return (JsonNode) method.invoke(null, value);
  }

  @Test
  void missingQuestionDetailsAdvertiseTheExistingReadOnlyRecoveryGate() {
    ObjectNode frame =
        (ObjectNode)
            NodeParityTest.row(
                "hub",
                "hub_frame",
                "2",
                object(
                    "conversation_id",
                    "owner",
                    "run_id",
                    "turn",
                    "agent_id",
                    "agent",
                    "visibility",
                    "public",
                    "frame_type",
                    "CUSTOM",
                    "body",
                    object(
                        "type",
                        "CUSTOM",
                        "name",
                        "interaction.requested",
                        "value",
                        object("requestId", "q", "kind", "question"))));
    frame.put("RootConversationID", "owner");
    List<Interactions.Native> result =
        Interactions.project("runtime", Arrays.asList(new Projector.Entry(frame)));
    assertEquals("DETAIL_NOT_SYNCHRONIZED", result.get(0).value.unavailableReason);
    assertTrue(result.get(0).value.writeVersion.isEmpty());
  }

  @Test
  void normalHubQuestionsWithInvalidExpiryNeverExposeAWritableWireCard() throws Exception {
    for (String field : Arrays.asList("expiresAtMs", "expiresAt")) {
      for (JsonNode bad :
          Arrays.asList(
              Json.object(),
              Json.array(),
              Json.tree(true),
              Json.tree(""),
              Json.tree(-1),
              Json.tree("invalid"),
              Json.tree("2026-02-31T00:00:00Z"),
              Json.tree("18446744073709551615"),
              Json.tree(1.5))) {
        ObjectNode request =
            object(
                "requestId",
                "q",
                "kind",
                "question",
                "questions",
                Json.array().add(object("question", "Fixture", "options", Json.array().add("A"))));
        request.set(field, bad);
        ObjectNode frame =
            (ObjectNode)
                NodeParityTest.row(
                    "hub",
                    "hub_frame",
                    "2",
                    object(
                        "conversation_id",
                        "owner",
                        "run_id",
                        "turn",
                        "agent_id",
                        "agent",
                        "visibility",
                        "public",
                        "frame_type",
                        "CUSTOM",
                        "body",
                        object(
                            "type", "CUSTOM", "name", "interaction.requested", "value", request)));
        frame.put("RootConversationID", "owner");
        List<Interactions.Native> result =
            Interactions.project("runtime", Arrays.asList(new Projector.Entry(frame)));
        assertEquals(1, result.size());
        assertTrue(result.get(0).value.writeVersion.isEmpty());
        JsonNode encoded = wire(result.get(0).value);
        assertEquals("unknown", encoded.path("validity").asText());
        assertFalse(encoded.has("writeVersion"));
      }
    }
  }

  @Test
  void recoveredQuestionRejectsExplicitInvalidExpiryBeforeItCanProduceAWritableWireCard() {
    for (JsonNode invalid :
        Arrays.asList(
            Json.object(),
            Json.array(),
            Json.tree(true),
            Json.tree(""),
            Json.tree(-1),
            Json.tree("invalid"),
            Json.tree("2026-02-31T00:00:00Z"),
            Json.tree("18446744073709551615"),
            Json.tree(1.5))) {
      for (String field : Arrays.asList("expiresAtMs", "expiresAt")) {
        ObjectNode raw = object("id", "q");
        raw.set(field, invalid);
        assertThrows(
            BusinessException.class,
            () -> NativeRecoveredInteraction.request(raw, Json.object(), "question"));
        ObjectNode metadata = Json.object();
        metadata.set(field, invalid);
        assertThrows(
            BusinessException.class,
            () ->
                NativeRecoveredInteraction.request(
                    object("id", "q", "expiresAtMs", 4102444800000L), metadata, "question"));
      }
    }
    for (JsonNode valid :
        Arrays.asList(
            Json.tree(0),
            Json.tree("0"),
            Json.tree(4102444800000L),
            Json.tree("2100-01-01T00:00:00Z"))) {
      ObjectNode raw = object("id", "q");
      raw.set("expiresAtMs", valid);
      assertEquals(
          valid,
          NativeRecoveredInteraction.request(raw, Json.object(), "question").get("expiresAtMs"));
    }
    assertFalse(
        NativeRecoveredInteraction.request(object("id", "q"), Json.object(), "question")
            .has("expiresAtMs"));
  }

  @Test
  void recoveredQuestionRetainsExactOwnerDetailsAndCreatesAnActionableWriteFence()
      throws Exception {
    ObjectNode raw = object("id", "question", "expiresAtMs", "4102444800000");
    ObjectNode props =
        object(
            "conversationId",
            "owner",
            "turnId",
            "turn",
            "questions",
            Json.array()
                .add(object("id", "q", "question", "Fixture", "options", Json.array().add("A"))));
    ObjectNode request = NativeRecoveredInteraction.request(raw, props, "question");
    assertFalse(request.has("props"));
    ObjectNode payload =
        object(
            "conversation_id",
            "owner",
            "presentation_conversation_id",
            "owner",
            "run_id",
            "turn",
            "agent_id",
            "agent",
            "visibility",
            "public",
            "frame_type",
            "CUSTOM",
            "body",
            object(
                "type",
                "CUSTOM",
                "name",
                "agent-gateway.interaction.requested.v1",
                "value",
                request));
    JsonNode frame = NodeParityTest.row("hub", "hub_frame", "2", payload);
    ((ObjectNode) frame).put("RootConversationID", "owner");
    List<Interactions.Native> result =
        Interactions.project("runtime", Arrays.asList(new Projector.Entry(frame)));
    assertEquals(1, result.size());
    assertEquals("owner", result.get(0).value.ownerConversationId);
    assertEquals("turn", result.get(0).value.turnId);
    assertEquals("agent", result.get(0).value.agentId);
    assertEquals(1, result.get(0).value.questions.size());
    assertEquals("q", result.get(0).value.questions.get(0).questionId);
    assertFalse(result.get(0).value.writeVersion.isEmpty());
    assertEquals("4102444800000", wire(result.get(0).value).path("expiresAt").asText());
    for (JsonNode expiry :
        Arrays.asList(Json.tree(0), Json.tree("2100-01-01T00:00:00Z"), Json.tree(null))) {
      ObjectNode variation = object("id", "question");
      if (!expiry.isNull()) variation.set("expiresAtMs", expiry);
      ((ObjectNode) payload.path("body"))
          .set("value", NativeRecoveredInteraction.request(variation, props, "question"));
      JsonNode row = NodeParityTest.row("hub", "hub_frame", "2", payload);
      ((ObjectNode) row).put("RootConversationID", "owner");
      List<Interactions.Native> projected =
          Interactions.project("runtime", Arrays.asList(new Projector.Entry(row)));
      assertFalse(projected.get(0).value.writeVersion.isEmpty());
      JsonNode encoded = wire(projected.get(0).value);
      if (expiry.isNull()) assertFalse(encoded.has("expiresAt"));
      else
        assertEquals(
            expiry.asText().equals("0") ? "0" : "4102444800000",
            encoded.path("expiresAt").asText());
    }
    props.put("conversationId", "foreign");
    ObjectNode foreign = NativeRecoveredInteraction.request(raw, props, "question");
    assertEquals("foreign", foreign.path("conversationId").asText());
    assertEquals("owner", request.path("conversationId").asText());
    ((ObjectNode) payload.path("body")).set("value", foreign);
    JsonNode invalid = NodeParityTest.row("hub", "hub_frame", "3", payload);
    ((ObjectNode) invalid).put("RootConversationID", "owner");
    assertTrue(
        Interactions.project("runtime", Arrays.asList(new Projector.Entry(invalid))).isEmpty());
  }

  @Test
  void agentCatalogRequiresCompleteCurrentOwnerAndUsesContentVersion() {
    BusinessService.Target target =
        new BusinessService.Target(
            "runtime", "machine", "tenant", "name", "installation", "session", Json.array(), 1);
    assertThrows(BusinessException.class, () -> NativeAgentCatalog.projection(target, true));
    target.agentsLoaded = true;
    Projection empty = NativeAgentCatalog.projection(target, true);
    assertEquals("ready", empty.phase);
    assertEquals("complete", empty.coverage);
    assertEquals("installation", empty.generation);
    assertThrows(BusinessException.class, () -> NativeAgentCatalog.projection(target, false));
    target.agents = Json.array().add(object("id", "agent", "displayName", "First"));
    Projection first = NativeAgentCatalog.projection(target, true);
    assertNotEquals(empty.viewVersion, first.viewVersion);
    assertEquals(first.viewVersion, NativeAgentCatalog.projection(target, true).viewVersion);
    target.agents = Json.array().add(object("id", "agent", "displayName", "Updated"));
    assertNotEquals(first.viewVersion, NativeAgentCatalog.projection(target, true).viewVersion);
    target.agents = object("agents", Json.array());
    assertThrows(BusinessException.class, () -> NativeAgentCatalog.projection(target, true));
    target.agents = null;
    assertThrows(BusinessException.class, () -> NativeAgentCatalog.projection(target, true));
    BusinessService.Target disconnected =
        new BusinessService.Target(
            "runtime", "machine", "tenant", "name", "installation", "session", Json.array(), 0);
    disconnected.agentsLoaded = true;
    assertThrows(BusinessException.class, () -> NativeAgentCatalog.projection(disconnected, true));
  }

  NativeContractRequest query(String kind) {
    NativeContractRequest r = new NativeContractRequest();
    r.runtimeId = "runtime";
    r.conversationId = "a";
    r.kind = kind;
    return r;
  }

  @Test
  void attachmentTimestampRetainsGatewayStringContract() {
    for (String stamp :
        Arrays.asList("2026-11-08T07:20:33.123456789Z", "2026-11-08T15:20:33+08:00", "0")) {
      JsonNode row =
          NodeParityTest.row(
              "store",
              "attachment",
              "1",
              object(
                  "op",
                  "upsert",
                  "conversation_id",
                  "root",
                  "attachment_id",
                  "a",
                  "created_at",
                  stamp,
                  "updated_at",
                  stamp));
      assertEquals(stamp, Projector.payload(row).path("created_at").asText());
    }
    for (String bad : Arrays.asList("2026-02-31T07:20:33Z", "yesterday", "2026-11-08T07:20:33Z\n"))
      assertThrows(BusinessException.class, () -> NativeAttachmentTime.check(Json.tree(bad)));
    assertThrows(
        BusinessException.class, () -> NativeAttachmentTime.check(object("private", "no")));
    assertThrows(
        BusinessException.class,
        () ->
            Projector.payload(
                NodeParityTest.row(
                    "store",
                    "conversation",
                    "1",
                    object(
                        "op",
                        "upsert",
                        "conversation_id",
                        "root",
                        "created_at",
                        "2026-11-08T07:20:33Z"))));
  }

  @Test
  void readsValidateOwnerBeforeReturningAnything() {
    NativeContractRequest r = query("conversationHistorySnapshot");
    r.params.put("includeArtifacts", false);
    r.params.put("includeFileSnapshots", false);
    ObjectNode session = object("conversation", object("id", "a"), "turns", Json.array());
    NativeReadOwner.check(r, object("session", session));
    ((ObjectNode) session.get("conversation")).put("id", "b");
    assertThrows(
        BusinessException.class, () -> NativeReadOwner.check(r, object("session", session)));
    NativeContractRequest pending = query("pendingInteractionSnapshot");
    assertThrows(
        BusinessException.class,
        () ->
            NativeReadOwner.check(
                pending,
                Json.array()
                    .add(
                        object(
                            "id",
                            "p",
                            "conversationId",
                            "b",
                            "turnId",
                            "t",
                            "interactionType",
                            "approval"))));
    NativeContractRequest preview = query("nativeAttachmentPreview");
    preview.params.put("attachmentId", "wanted");
    assertThrows(
        BusinessException.class,
        () ->
            NativeReadOwner.check(
                preview, object("attachmentId", "foreign", "text", "private-body")));
  }

  @Test
  void resourcesDropPrivateDebugFieldsRecursively() {
    NativeContractRequest r = query("workspaceFiles");
    r.params.put("operation", "tree");
    JsonNode out =
        NativePublicContract.resource(
            r,
            object(
                "workspace",
                "w",
                "truncated",
                false,
                "privateToken",
                "no",
                "entries",
                Json.array()
                    .add(
                        object(
                            "name",
                            "file",
                            "relativePath",
                            "file",
                            "kind",
                            "file",
                            "privateToken",
                            "no"))));
    assertFalse(out.toString().contains("privateToken"));
  }

  @Test
  void receiptsRejectForeignAndCompactBeforeSuccess() {
    NativeContractRequest r = query("conversation.delete");
    assertThrows(
        BusinessException.class,
        () -> NativeWriteContract.normalize(r, object("conversationId", "b", "deleted", true)));
    assertEquals(
        object("conversationId", "a", "deleted", true),
        NativeWriteContract.normalize(
            r, object("conversationId", "a", "deleted", true, "privateToken", "no")));
  }

  @Test
  void itemRedactionOverridesOldSummaryAndOnlyExactSpan() {
    ObjectNode bubble =
        object(
            "op",
            "upsert",
            "conversation_id",
            "a",
            "source_conversation_id",
            "child",
            "id",
            "message",
            "member_id",
            "assistant",
            "turn_id",
            "turn",
            "start_item_id",
            "item",
            "end_item_id",
            "item",
            "execution_status",
            "completed",
            "revision",
            1,
            "summary_output_json",
            object(
                "text",
                "old",
                "artifacts",
                Json.array().add(object("path", "secret.txt", "source_conversation_id", "child"))));
    ObjectNode item =
        object(
            "op",
            "upsert",
            "conversation_id",
            "child",
            "turn_id",
            "turn",
            "msg_id",
            "item",
            "position",
            1,
            "kind",
            "assistant_message",
            "status",
            "completed",
            "data_json",
            object("contentRedacted", true));
    List<JsonNode> rows =
        Arrays.asList(
            NodeParityTest.row("store", "conversation_message", "1", bubble),
            NodeParityTest.row("store", "turn_item", "2", item));
    Projector.View view = Projector.project("runtime", rows);
    assertTrue(view.messages.get(0).blocks.isEmpty());
    assertTrue(view.messages.get(0).committedSummary.path("contentRedacted").asBoolean());
    item.put("turn_id", "another");
    rows.set(1, NodeParityTest.row("store", "turn_item", "2", item));
    view = Projector.project("runtime", rows);
    assertFalse(view.messages.get(0).blocks.isEmpty());
  }

  @Test
  void primaryHistoryMayHaveNullChildList() {
    NativeContractRequest r = query("conversationHistorySnapshot");
    r.params.put("includeArtifacts", false);
    r.params.put("includeFileSnapshots", false);
    JsonNode value =
        object(
            "session",
            object(
                "conversation",
                object("id", "a", "extra", ""),
                "turns",
                Json.array(),
                "groupActiveChildren",
                null));
    NativeReadOwner.check(r, value);
    assertTrue(
        NativePublicContract.read(r.kind, value, Json.tree(r.params))
            .path("session")
            .has("conversation"));
  }

  @Test
  void resourcesRejectPrivateSubtreesInScalarFields() {
    NativeContractRequest r = query("workspaceFiles");
    r.params.put("operation", "tree");
    assertThrows(
        BusinessException.class,
        () ->
            NativePublicContract.resource(
                r,
                object(
                    "workspace",
                    object("privateToken", "secret"),
                    "truncated",
                    false,
                    "entries",
                    Json.array())));
    assertThrows(
        BusinessException.class,
        () ->
            NativePublicContract.resource(
                r,
                object(
                    "workspace",
                    "w",
                    "truncated",
                    false,
                    "entries",
                    Json.array()
                        .add(
                            object(
                                "name",
                                object("privateToken", "secret"),
                                "kind",
                                "file",
                                "relativePath",
                                "x")))));
  }

  @Test
  void detailRedactionClearsPreviousFileMetadata() {
    Message m = new Message();
    m.conversationId = "root";
    m.runtimeId = "runtime";
    m.messageId = "bubble";
    m.turnId = "turn";
    m.committedSummary = object("artifacts", Json.array().add(object("path", "old-private.txt")));
    JsonNode result =
        PresentationProjector.project(
            m,
            object(
                "messageId",
                "bubble",
                "turnId",
                "turn",
                "conversationId",
                "child",
                "items",
                Json.array()
                    .add(
                        object(
                            "id",
                            "item",
                            "turnId",
                            "turn",
                            "conversationId",
                            "child",
                            "position",
                            "1",
                            "kind",
                            "assistant_message",
                            "status",
                            "completed",
                            "visibility",
                            "customer_visible",
                            "data",
                            object("contentRedacted", true)))),
            true);
    assertTrue(result.path("message").path("committedSummary").path("contentRedacted").asBoolean());
    assertFalse(result.toString().contains("old-private.txt"));
  }

  @Test
  void hubCannotRefillRedactedStreamingBubble() {
    for (String hubID : Arrays.asList("wire", "msg_wire")) {
      List<JsonNode> rows = new ArrayList<>();
      rows.add(
          NodeParityTest.row(
              "store",
              "conversation_message",
              "1",
              object(
                  "op",
                  "upsert",
                  "conversation_id",
                  "root",
                  "source_conversation_id",
                  "child",
                  "id",
                  "bubble",
                  "turn_id",
                  "turn",
                  "member_id",
                  "assistant",
                  "start_item_id",
                  "child:msg_wire",
                  "end_item_id",
                  "child:msg_wire",
                  "execution_status",
                  "running",
                  "summary_output_json",
                  object("text", "old-private"))));
      rows.add(
          NodeParityTest.row(
              "store",
              "turn_item",
              "2",
              object(
                  "op",
                  "upsert",
                  "conversation_id",
                  "child",
                  "turn_id",
                  "turn",
                  "msg_id",
                  "child:msg_wire",
                  "position",
                  "1",
                  "kind",
                  "assistant_message",
                  "status",
                  "completed",
                  "data_json",
                  object("id", "msg_wire", "contentRedacted", true))));
      int i = 3;
      for (String type :
          Arrays.asList("TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_END"))
        rows.add(
            NodeParityTest.row(
                "hub",
                "hub_frame",
                String.valueOf(i),
                object(
                    "conversation_id",
                    "child",
                    "presentation_conversation_id",
                    "root",
                    "run_id",
                    "turn",
                    "visibility",
                    "public",
                    "frame_type",
                    type,
                    "sequence",
                    i++,
                    "message_id",
                    hubID,
                    "body",
                    object(
                        "type",
                        type,
                        "runId",
                        "turn",
                        "messageId",
                        hubID,
                        "delta",
                        "old-private",
                        "role",
                        "assistant"))));
      Projector.View view = Projector.project("runtime", rows);
      assertEquals(1, view.messages.size());
      assertTrue(view.messages.get(0).blocks.isEmpty());
      assertTrue(view.activities.isEmpty());
      List<Projector.Entry> entries = new ArrayList<>();
      for (JsonNode row : rows) entries.add(new Projector.Entry(row));
      Set<String> hidden = NativeHubPrivacy.keys(view, entries);
      assertFalse(hidden.contains(NativeHubPrivacy.key("root", "child", "turn", "other")));
      assertFalse(hidden.contains(NativeHubPrivacy.key("other-root", "child", "turn", hubID)));
      assertFalse(hidden.contains(NativeHubPrivacy.key("root", "child", "other-turn", hubID)));
    }
  }
}
