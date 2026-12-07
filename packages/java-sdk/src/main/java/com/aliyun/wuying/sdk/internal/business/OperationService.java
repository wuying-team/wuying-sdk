package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;

/**
 * Durable mutation receipts. Unknown work is reconciled by query, never replayed as a new command.
 */
public final class OperationService {
    private final BusinessService service;
    private final Set<String> running = ConcurrentHashMap.newKeySet();
    private final ThreadLocal<ObjectNode> active = new ThreadLocal<>();
    private final ThreadLocal<String[]> location = new ThreadLocal<>();

    public OperationService(BusinessService service) {
        this.service = service;
    }

    private String key(String runtime, String id) {
        NodeQueries.required(runtime);
        if (id == null || !id.matches("[A-Za-z0-9][A-Za-z0-9._:-]{0,127}"))
            throw error("INVALID_ARGUMENT");
        return "mutation/" + hash(Json.tree(Arrays.asList(runtime, id)));
    }

    public JsonNode execute(
            CallContext c,
            ConversationRef ref,
            String kind,
            JsonNode request,
            MutationOptions options,
            Function<String, JsonNode> work) {
        BusinessService.Target target = service.runtime(c, ref.runtimeId);
        if (ref.conversationId != null && !ref.conversationId.isEmpty()) service.activateConversation(c, ref);
        String id =
                options == null || options.mutationId == null || options.mutationId.isEmpty()
                        ? UUID.randomUUID().toString()
                        : options.mutationId;
        String key = key(ref.runtimeId, id), scope = service.messaging(c).state().scope;
        final boolean[] created = {false};
        String digest =
                hash(
                        object(
                                "kind",
                                kind,
                                "runtimeId",
                                ref.runtimeId,
                                "conversationId",
                                ref.conversationId,
                                "params",
                                request));
        ObjectNode record =
                service.database.transaction(
                        c,
                        tx -> {
                            JsonNode old = tx.get(scope, key);
                            if (old != null) {
                                if (!text(old, "hash").equals(digest)
                                        || !text(old, "installation").equals(target.installation))
                                    throw error("CONFLICT");
                                return (ObjectNode) old.deepCopy();
                            }
                            created[0] = true;
                            ObjectNode row =
                                    object(
                                            "runtimeId",
                                            ref.runtimeId,
                                            "conversationId",
                                            ref.conversationId,
                                            "clientCommandId",
                                            id,
                                            "wireId",
                                            UUID.randomUUID().toString(),
                                            "kind",
                                            kind,
                                            "installation",
                                            target.installation,
                                            "machine",
                                            target.machine,
                                            "hash",
                                            digest,
                                            "state",
                                            "pending",
                                            "failureEffect",
                                            "unknown");
                            ObjectNode identity = Json.object();
                            for (String field :
                                    new String[] {
                                        "interactionId",
                                        "ownerConversationId",
                                        "turnId",
                                        "expectedVersion",
                                        "memberId",
                                        "clientMessageId"
                                    })
                                if (request.has(field)) identity.set(field, request.get(field));
                            if (request.path("members").isArray()) {
                                com.fasterxml.jackson.databind.node.ArrayNode keys = Json.array();
                                for (JsonNode m : request.path("members"))
                                    if (m.hasNonNull("clientMemberKey"))
                                        keys.add(
                                                object(
                                                        "clientMemberKey",
                                                        m.get("clientMemberKey")));
                                identity.set("members", keys);
                            }
                            row.set("identity", identity);
                            tx.put(scope, key, row);
                            return row;
                        });
        if (text(record, "state").equals("succeeded")) return record.path("result").deepCopy();
        if (text(record, "state").equals("failed"))
            throw new BusinessException(
                    text(record, "errorCode"),
                    text(record, "failureEffect").equals("none") ? "not_started" : "confirmed");
        if (!running.add(key))
            throw new BusinessException(
                    "OUTCOME_UNKNOWN", "unknown", false, text(record, "wireId"));
        try {
            // A previously persisted pending record can only be queried; never call work twice.
            if (!created[0]) {
                reconcile(c, scope, key, record);
                if (text(record, "state").equals("succeeded"))
                    return record.path("result").deepCopy();
                throw new BusinessException(
                        "OUTCOME_UNKNOWN", "unknown", false, text(record, "wireId"));
            }
            record.put("dispatched", true);
            service.database.put(scope, key, record);
            active.set(record);
            location.set(new String[] {scope, key});
            JsonNode result = work.apply(text(record, "wireId"));
            if (!service.current(target)) throw new BusinessException("OUTCOME_UNKNOWN", "unknown");
            record.put("state", "succeeded");
            record.set("result", result.deepCopy());
            service.database.put(scope, key, record);
            service.changed();
            return result;
        } catch (BusinessException e) {
            if (e.getOutcome().equals("confirmed") || e.getOutcome().equals("not_started")) {
                record.put("state", "failed")
                        .put("errorCode", e.getCode())
                        .put(
                                "failureEffect",
                                e.getOutcome().equals("not_started") ? "none" : "unknown");
                service.database.put(scope, key, record);
            }
            throw e;
        } finally {
            active.remove();
            location.remove();
            running.remove(key);
        }
    }

    public CommandReceipt lookup(CallContext c, CommandReceiptRef request) {
        String scope = service.messaging(c).state().scope,
                key = key(request.runtimeId, request.clientCommandId);
        BusinessService.Target target = service.runtime(c, request.runtimeId);
        JsonNode found = service.database.get(scope, key);
        if (found == null)
            return Json.convert(
                    object(
                            "runtimeId",
                            request.runtimeId,
                            "conversationId",
                            request.conversationId,
                            "clientCommandId",
                            request.clientCommandId,
                            "state",
                            "unknown",
                            "failureEffect",
                            "unknown"),
                    CommandReceipt.class);
        ObjectNode record = (ObjectNode) found.deepCopy();
        if (!text(record, "installation").equals(target.installation)
                || request.conversationId != null
                        && !request.conversationId.isEmpty()
                        && !request.conversationId.equals(text(record, "conversationId")))
            throw error("FORBIDDEN");
        if (text(record, "state").equals("pending") && !running.contains(key))
            reconcile(c, scope, key, record);
        ObjectNode result =
                object(
                        "runtimeId",
                        request.runtimeId,
                        "conversationId",
                        record.path("conversationId"),
                        "clientCommandId",
                        request.clientCommandId,
                        "state",
                        text(record, "state").equals("pending") && !running.contains(key)
                                ? "unknown"
                                : text(record, "state"));
        for (String field :
                new String[] {"result", "errorCode", "failureEffect", "traceId", "retryable"})
            if (record.has(field)) result.set(field, record.get(field));
        return Json.convert(result, CommandReceipt.class);
    }

    public CommandReceipt question(CallContext c, QuestionResponseRef request) {
        for (String value :
                new String[] {
                    request.runtimeId,
                    request.conversationId,
                    request.interactionId,
                    request.ownerConversationId,
                    request.turnId,
                    request.expectedVersion,
                    request.clientCommandId
                }) NodeQueries.required(value);
        String scope = service.messaging(c).state().scope;
        JsonNode stored =
                service.database.get(scope, key(request.runtimeId, request.clientCommandId));
        if (stored != null) {
            if (!text(stored, "kind").equals("interaction.question")) throw error("FORBIDDEN");
            JsonNode expected = Json.tree(request);
            for (String field :
                    new String[] {
                        "interactionId", "ownerConversationId", "turnId", "expectedVersion"
                    })
                if (!text(stored.path("identity"), field).equals(text(expected, field)))
                    throw error("FORBIDDEN");
        }
        CommandReceiptRef ref = new CommandReceiptRef();
        ref.runtimeId = request.runtimeId;
        ref.conversationId = request.conversationId;
        ref.clientCommandId = request.clientCommandId;
        return lookup(c, ref);
    }

    /**
     * Save only correlation metadata before the write RPC. No prompt, answer, file or token is
     * stored here.
     */
    public void bindWire(String id, String method, JsonNode params) {
        ObjectNode row = active.get();
        if (row == null || !text(row, "wireId").equals(id)) return;
        ObjectNode wire = object("method", method);
        for (String field :
                new String[] {
                    "conversationId",
                    "memberId",
                    "clientUserMessageId",
                    "turnId",
                    "interactionId",
                    "permissionId",
                    "questionId"
                }) if (params.has(field)) wire.set(field, params.get(field));
        if (text(row, "kind").startsWith("interaction.")) {
            ObjectNode identity = (ObjectNode) row.path("identity");
            identity.put("ownerConversationId", text(params, "conversationId"))
                    .put("turnId", text(params, "turnId"));
        }
        row.set("wire", wire);
        String[] at = location.get();
        service.database.put(at[0], at[1], row);
    }

    public static ObjectNode created(
            JsonNode raw, String runtime, String conversation, JsonNode request) {
        if (!text(raw.path("conversation"), "id").equals(conversation))
            throw new BusinessException("PROTOCOL_ERROR", "unknown");
        ObjectNode out = object("runtimeId", runtime, "conversationId", conversation);
        Set<String> expected = new HashSet<>();
        for (JsonNode member : request.path("members"))
            if (!text(member, "clientMemberKey").isEmpty())
                expected.add(text(member, "clientMemberKey"));
        if (!expected.isEmpty()) {
            com.fasterxml.jackson.databind.node.ArrayNode mappings = Json.array();
            Set<String> seen = new HashSet<>(), ids = new HashSet<>();
            for (JsonNode member : raw.path("members")) {
                JsonNode card = parse(member.get("agentCard"));
                String client = text(card, "wuyingSdkClientMemberKey"), id = text(member, "id");
                if (expected.contains(client) && !id.isEmpty() && seen.add(client) && ids.add(id))
                    mappings.add(object("clientMemberKey", client, "memberId", id));
                if (Arrays.asList("primary_receiver", "coordinator")
                                .contains(first(member, "memberRole", "role"))
                        && !id.isEmpty()) out.put("coordinatorMemberId", id);
            }
            out.set("memberMappings", mappings);
            out.put("mappingState", seen.equals(expected) ? "complete" : "unknown");
        }
        return out;
    }

    /**
     * Recovered results use the same public shapes as immediate returns; unprovable identity stays
     * unknown.
     */
    public static JsonNode normalized(ObjectNode row, JsonNode raw) {
        String runtime = text(row, "runtimeId"),
                conversation = text(row.path("wire"), "conversationId"),
                kind = text(row, "kind");
        if (conversation.isEmpty()) return null;
        ObjectNode ref = object("runtimeId", runtime, "conversationId", conversation);
        if (kind.equals("conversation.create"))
            return created(raw, runtime, conversation, row.path("identity"));
        if (kind.equals("message.send")) {
            if (text(raw, "turnId").isEmpty()
                    || text(raw, "messageId").isEmpty()
                    || text(row.path("wire"), "clientUserMessageId").isEmpty()) return null;
            ref.put("turnId", text(raw, "turnId"))
                    .put(
                            "messageId",
                            fallback(
                                    text(raw.path("conversationMessage"), "id"),
                                    text(raw, "messageId")))
                    .put("clientMessageId", text(row.path("wire"), "clientUserMessageId"));
            return ref;
        }
        if (kind.startsWith("member.")) {
            String id = text(row.path("wire"), "memberId");
            if (id.isEmpty() || !text(raw, "id").equals(id)) return null;
            return ref.put("memberId", id);
        }
        if (kind.equals("turn.steer")) {
            if (!text(raw, "turnId").equals(text(row.path("wire"), "turnId"))
                    || text(raw, "messageId").isEmpty()) return null;
            return ref.put("turnId", text(raw, "turnId"))
                    .put("messageId", text(raw, "messageId"))
                    .put("state", "accepted");
        }
        if (kind.equals("turn.cancel") || kind.equals("execution.cancel"))
            return object("state", raw.path("cancelled").asBoolean() ? "cancelled" : "requested");
        if (Arrays.asList(
                        "conversation.rename",
                        "conversation.pin",
                        "conversation.archive",
                        "conversation.unarchive",
                        "conversation.configure",
                        "conversation.setOption")
                .contains(kind)) return ref;
        if (kind.startsWith("interaction.")) {
            String wireId = first(row.path("wire"), "permissionId", "questionId");
            if (wireId.isEmpty() || !text(raw, "interactionId").equals(wireId)) return null;
            String[] state = Interactions.lifecycle(text(raw, "status"), text(raw, "outcome"));
            if (state[0].equals("unknown")) return null;
            if (kind.equals("interaction.permission") && text(raw, "status").equals("replied"))
                state[1] =
                        Interactions.decision(text(raw, "selectedOptionId")).equals("deny")
                                ? "denied"
                                : "approved";
            return object(
                    "interactionId",
                    row.path("identity").path("interactionId"),
                    "state",
                    Arrays.asList("pending", "resolving").contains(state[0])
                            ? "pending"
                            : "applied",
                    "status",
                    text(raw, "status"),
                    "outcome",
                    state[1],
                    "selectedOptionId",
                    text(raw, "selectedOptionId"),
                    "resolvedAt",
                    text(raw, "resolvedAt"),
                    "isAuto",
                    raw.path("isAuto").asBoolean());
        }
        return null;
    }

    private void reconcile(CallContext c, String scope, String key, ObjectNode record) {
        BusinessService.Target target = service.runtime(c, text(record, "runtimeId"));
        if (!target.installation.equals(text(record, "installation"))
                || !target.machine.equals(text(record, "machine"))) throw error("FORBIDDEN");
        try {
            JsonNode state =
                    service.messaging(c)
                            .relayExchange(
                                    c,
                                    service.messaging(c)
                                            .relayFrame("request_get")
                                            .put("frameId", UUID.randomUUID().toString())
                                            .put("requestId", text(record, "wireId")),
                                    "request_state");
            if (!service.current(target)) throw error("FORBIDDEN");
            if (!text(state, "requestId").equals(text(record, "wireId"))
                    || !text(state.path("data"), "lookup").equals("found")) return;
            JsonNode response = state.path("data").path("result");
            if (!text(response, "requestId").equals(text(record, "wireId"))
                    || !text(response, "senderUserId").equals(target.machine)
                    || !text(response, "status").equals("completed")) return;
            JsonNode rpc = response.path("data");
            if (!text(rpc, "jsonrpc").equals("2.0")
                    || !text(rpc, "id").equals(text(record, "wireId"))
                    || !rpc.has("result")
                    || rpc.hasNonNull("error")) return;
            JsonNode result = normalized(record, rpc.get("result"));
            if (result == null) return;
            record.put("state", "succeeded");
            record.set("result", result);
            service.database.put(scope, key, record);
            service.changed();
        } catch (BusinessException e) {
            service.life.check(c);
            if (e.getCode().equals("FORBIDDEN")) throw e;
        }
    }
}
