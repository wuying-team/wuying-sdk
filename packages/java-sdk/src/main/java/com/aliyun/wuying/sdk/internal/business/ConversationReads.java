package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;

import java.util.*;

/**
 * IM-only owner resolution/history. No Gateway control connection is required to read authorized
 * history.
 */
public final class ConversationReads {
    private final BusinessService service;

    public ConversationReads(BusinessService service) {
        this.service = service;
    }

    public ConversationReadBinding resolve(CallContext c, ConversationReadQuery query) {
        NodeQueries.required(query.conversationId);
        if (query.conversationId.length() > 256) throw error("INVALID_ARGUMENT");
        String controller = service.controller(c, query.runtimeId);
        JsonNode group =
                service.messaging(c).resolveConversation(c, query.conversationId, controller);
        String runtime = service.runtimeForController(c, text(group, "controllerUserId"));
        return Json.convert(
                object(
                        "runtimeId",
                        runtime,
                        "conversationId",
                        query.conversationId,
                        "groupId",
                        group.path("groupId"),
                        "controllerUserId",
                        group.path("controllerUserId"),
                        "membershipGeneration",
                        group.path("membershipGeneration"),
                        "joinedAfterSeq",
                        group.path("joinedAfterSeq"),
                        "name",
                        group.path("groupName")),
                ConversationReadBinding.class);
    }

    public Snapshot<ConversationHistory> list(CallContext c, ConversationHistoryQuery query) {
        ConversationReadBinding binding = resolve(c, query);
        if (query.groupId != null
                && !query.groupId.isEmpty()
                && !query.groupId.equals(binding.groupId)) throw error("CONFLICT");
        JsonNode before = service.messaging(c).getDirectoryGroup(c, binding.groupId);
        check(binding, before);
        String scope = service.messaging(c).state().scope;
        String key =
                "readonlyHistory/"
                        + hash(
                                object(
                                        "group",
                                        binding.groupId,
                                        "generation",
                                        binding.membershipGeneration));
        JsonNode cached = service.database.get(scope, key);
        List<JsonNode> rows = new ArrayList<>();
        java.math.BigInteger cursor =
                new java.math.BigInteger(
                        text(before, "joinedAfterSeq").isEmpty()
                                ? "0"
                                : text(before, "joinedAfterSeq"));
        if (cached != null) {
            cursor = new java.math.BigInteger(text(cached, "cursor"));
            for (JsonNode row : cached.path("rows")) rows.add(row.deepCopy());
        }
        HistoryOutbox assembler =
                new HistoryOutbox(
                        binding.conversationId,
                        binding.controllerUserId,
                        binding.groupId,
                        cached == null ? null : cached.get("chunks"));
        java.math.BigInteger target =
                com.aliyun.wuying.sdk.internal.store.MessageState.seq(before.get("persistedSeq"));
        int bytes = Json.bytes(rows).length;
        for (int page = 0; cursor.compareTo(target) < 0 && page < 10000; page++) {
            service.life.check(c);
            JsonNode result =
                    service.messaging(c).history(c, binding.groupId, cursor.toString(), 500);
            if (result.path("records").size() == 0) throw error("SYNC_NOT_READY");
            java.math.BigInteger next = cursor;
            for (JsonNode record : result.path("records")) {
                java.math.BigInteger sequence =
                        com.aliyun.wuying.sdk.internal.store.MessageState.seq(record.get("seq"));
                if (sequence.compareTo(target) > 0) break;
                if (!sequence.equals(next.add(java.math.BigInteger.ONE)))
                    throw error("PROTOCOL_ERROR");
                next = sequence;
                for (JsonNode row : assembler.accept(record)) {
                    rows.add(row.deepCopy());
                    bytes += Json.bytes(row).length;
                }
                if (bytes > 32 * 1024 * 1024 || rows.size() > 100000) throw error("OVERLOADED");
            }
            if (next.compareTo(cursor) <= 0) throw error("PROTOCOL_ERROR");
            cursor = next;
        }
        if (cursor.compareTo(target) < 0) throw error("OVERLOADED");
        JsonNode after = service.messaging(c).getDirectoryGroup(c, binding.groupId);
        check(binding, after);
        service.database.put(
                scope,
                key,
                object("cursor", cursor.toString(), "rows", rows, "chunks", assembler.saved()));
        service.life.check(c);
        rows = latest(rows);
        Projector.View view =
                Projector.project(binding.runtimeId == null ? "" : binding.runtimeId, rows);
        NodeViews.enrich(view);
        ConversationHistory history = new ConversationHistory();
        List<Message> messages = new ArrayList<>();
        for (Message message : view.messages)
            if (message.conversationId.equals(query.conversationId)) messages.add(message);
        messages.sort((a, b) -> compare(a.position, b.position));
        String version = hash(Json.tree(rows));
        Page<Message> page = ConversationManagerPaging.page(c, messages, query, version, binding);
        history.items = page.items;
        history.nextCursor = page.nextCursor;
        for (Conversation conversation : view.conversations)
            if (conversation.conversationId.equals(query.conversationId))
                history.conversation = conversation;
        history.members = view.members.getOrDefault(query.conversationId, Collections.emptyList());
        history.turns = view.turns;
        history.activities = view.activities;
        history.presentations = new ArrayList<>();
        for (Message message : messages) {
            PresentationQuery q = new PresentationQuery();
            q.runtimeId = message.runtimeId;
            q.conversationId = message.conversationId;
            q.messageId = message.messageId;
            JsonNode presentation = service.presentations.cached(view, q);
            if (presentation != null)
                history.presentations.add(Json.convert(presentation, MessagePresentation.class));
        }
        history.turnItems = new ArrayList<>();
        for (List<Item> list : view.items.values()) history.turnItems.addAll(list);
        Projection projection =
                BusinessService.projection(
                        "ready",
                        assembler.complete() ? "complete" : "partial",
                        String.valueOf(binding.membershipGeneration),
                        version);
        return BusinessService.snapshot(history, projection);
    }

    private static List<JsonNode> latest(List<JsonNode> rows) {
        Map<String, JsonNode> latest = new LinkedHashMap<>();
        for (JsonNode row : rows) {
            String source = text(row, "Source"), type = text(row, "DataType");
            if (Projector.item(type)) type = "turn_item";
            String key =
                    hash(
                            Json.tree(
                                    Arrays.asList(
                                            source,
                                            type,
                                            text(row, "EntityKey"),
                                            source.equals("hub") ? text(row, "ID") : "")));
            JsonNode prior = latest.get(key);
            if (prior == null || compare(uint(row.get("ID")), uint(prior.get("ID"))) > 0)
                latest.put(key, row);
        }
        return new ArrayList<>(latest.values());
    }

    private static void check(ConversationReadBinding binding, JsonNode metadata) {
        if (!metadata.path("status").asText().equals("ready")
                || !text(metadata, "conversationId").equals(binding.conversationId)
                || !text(metadata, "controllerUserId").equals(binding.controllerUserId)
                || !com.aliyun.wuying.sdk.internal.store.MessageState.seq(
                                metadata.get("membershipGeneration"))
                        .toString()
                        .equals(String.valueOf(binding.membershipGeneration)))
            throw error("FORBIDDEN");
    }
}
