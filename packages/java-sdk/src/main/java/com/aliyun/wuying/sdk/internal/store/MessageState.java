package com.aliyun.wuying.sdk.internal.store;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.protocol.*;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.math.BigInteger;
import java.util.*;
import java.util.function.BooleanSupplier;
import java.util.function.Predicate;

/** Atomic Inbox/Outbox and membership fences, scoped to one verified account. */
public final class MessageState {
    public final JsonStore db;
    public final String scope;
    public MessageState(JsonStore db, String scope) { this.db = db; this.scope = scope; }
    public static BigInteger seq(JsonNode value) {
        String text = value == null ? "0" : value.asText();
        if (!text.matches("0|[1-9][0-9]{0,19}")) { throw error("PROTOCOL_ERROR"); }
        BigInteger n = new BigInteger(text); if (n.compareTo(new BigInteger("18446744073709551615")) > 0) { throw error("PROTOCOL_ERROR"); } return n;
    }
    public static String padded(BigInteger seq) { return String.format(Locale.ROOT, "%020d", seq); }
    public ObjectNode group(String id) { JsonNode n = db.get(scope, "group/" + id); return n == null ? null : (ObjectNode) n; }
    public Map<String,JsonNode> groups() { return db.scan(scope, "group/"); }
    public ObjectNode cache(CallContext ctx, JsonNode metadata, BooleanSupplier current) {
        String id = metadata.path("groupId").asText(); if (!AgMessageCodec.group(id)) { throw error("INVALID_ARGUMENT"); }
        return db.transaction(ctx, tx -> {
            require(current.getAsBoolean(), "CANCELLED");
            JsonNode prior = tx.get(scope, "group/" + id); BigInteger generation = seq(metadata.get("membershipGeneration"));
            if (generation.signum() == 0) { throw error("NOT_VIRTUAL_GROUP_MEMBER"); }
            if (prior != null && seq(prior.get("membershipGeneration")).compareTo(generation) > 0) { throw error("STALE_MEMBER_REVISION"); }
            if (prior != null && !prior.path("visible").asBoolean() && seq(prior.get("membershipGeneration")).equals(generation)) { throw error("NOT_VIRTUAL_GROUP_MEMBER"); }
            boolean reset = prior == null || !seq(prior.get("membershipGeneration")).equals(generation);
            if (reset && prior!=null) { cleanup(tx, id); }
            ObjectNode group = reset ? Json.object() : (ObjectNode) prior.deepCopy();
            String received = group.path("receivedSeq").asText(metadata.path("joinedAfterSeq").asText("0"));
            String applied = group.path("appliedSeq").asText(metadata.path("joinedAfterSeq").asText("0"));
            group.setAll((ObjectNode) metadata.deepCopy()); group.put("receivedSeq", received).put("appliedSeq", applied);
            if (!reset) {
                for (String key : new String[]{"controllerUserId", "conversationId", "conversationIdIm"}) {
                    String previous = prior.path(key).asText(), next = metadata.path(key).asText();
                    require(previous.isEmpty() || next.isEmpty() || previous.equals(next), "CONFLICT");
                    if (next.isEmpty() && !previous.isEmpty()) { group.set(key, prior.get(key)); }
                }
                for (String key : new String[]{"memberRevision", "persistedSeq", "joinedAfterSeq", "activityAtMs", "lastMessageAtMs"}) {
                    if (seq(prior.get(key)).compareTo(seq(metadata.get(key))) > 0) { group.set(key, prior.get(key)); }
                }
            }
            group.put("visible", metadata.path("status").asText("ready").equals("ready"));
            group.put("state", reset ? "deferred" : group.path("state").asText("deferred"));
            if (reset) { group.put("targetSeq", "0"); }
            tx.put(scope, "group/" + id, group); return group.deepCopy();
        });
    }
    public void revoke(CallContext ctx, String id, BigInteger generation, BooleanSupplier current) {
        db.transaction(ctx, tx -> {
            require(current.getAsBoolean(), "CANCELLED"); JsonNode old = tx.get(scope, "group/" + id);
            if (old != null && seq(old.get("membershipGeneration")).compareTo(generation) > 0) { return null; }
            cleanup(tx, id); ObjectNode tombstone = old == null ? Json.object() : (ObjectNode) old.deepCopy();
            tombstone.put("groupId", id).put("membershipGeneration", generation.toString()).put("visible", false).put("state", "revoked");
            tx.put(scope, "group/" + id, tombstone); return null;
        });
    }
    private void cleanup(JsonStore.Tx tx, String id) {
        tx.removePrefix(scope, "inbox/" + id + "/"); tx.removePrefix(scope,"localOrigin/"+id+"/"); tx.removePrefix(scope, "streamsend/" + id + "/");
        for (Map.Entry<String,JsonNode> e : tx.scan(scope, "outbound/").entrySet()) { if (e.getValue().path("groupId").asText().equals(id)) { tx.remove(scope, e.getKey()); tx.remove(scope,"outboundReceipt/" + e.getValue().path("clientMessageId").asText()); } }
    }
    public void accept(CallContext ctx, String groupId, BigInteger generation, JsonNode delivery, BooleanSupplier current) { accept(ctx,groupId,generation,delivery,current,""); }
    public void accept(CallContext ctx, String groupId, BigInteger generation, JsonNode delivery, BooleanSupplier current,String selfUser) {
        acceptNew(ctx, groupId, generation, delivery, current, selfUser);
    }
    /** Atomic live-inbox admission result. An observer cannot acknowledge business application. */
    public boolean acceptNew(CallContext ctx, String groupId, BigInteger generation, JsonNode delivery, BooleanSupplier current, String selfUser) {
        return acceptNew(ctx, groupId, generation, delivery, current, selfUser, tx -> false);
    }
    /** The optional owner lookup runs within the same membership-fenced Inbox transaction. */
    public boolean acceptNew(CallContext ctx, String groupId, BigInteger generation, JsonNode delivery, BooleanSupplier current, String selfUser, Predicate<JsonStore.Tx> localEnvelope) {
        BigInteger sequence = seq(delivery.get("seq"));
        return db.transaction(ctx, tx -> {
            ObjectNode group = requireGroup(tx, groupId, generation, current);
            if (sequence.compareTo(seq(group.get("joinedAfterSeq"))) <= 0) { return false; }
            String key = "inbox/" + groupId + "/" + padded(sequence); JsonNode old = tx.get(scope, key);
            if (old != null && !Json.same(old, delivery)) { throw error("MESSAGE_CONFLICT"); }
            if (selfUser != null && !selfUser.isEmpty() && delivery.path("senderUserId").asText().equals(selfUser)) {
                JsonNode own = tx.get(scope, "outbound/" + delivery.path("clientMessageId").asText());
                boolean ordinaryOrigin = own != null && own.path("groupId").asText().equals(groupId)
                        && own.path("deliveryClass").asText().equals("durable") && Json.same(own.path("data"), delivery.path("data"));
                if (ordinaryOrigin || localEnvelope.test(tx))
                    tx.put(scope, "localOrigin/" + groupId + "/" + padded(sequence), Json.tree(true));
            }
            tx.put(scope, key, delivery);
            BigInteger received = seq(group.get("receivedSeq"));
            while (tx.get(scope, "inbox/" + groupId + "/" + padded(received.add(BigInteger.ONE))) != null) { received = received.add(BigInteger.ONE); }
            group.put("receivedSeq", received.toString()); tx.put(scope, "group/" + groupId, group); return old == null;
        });
    }
    public static final class PendingMessage {
        public final JsonNode record; public final boolean localOrigin;
        private PendingMessage(JsonNode record,boolean localOrigin) { this.record=record; this.localOrigin=localOrigin; }
    }
    public JsonNode next(String groupId,BigInteger generation) { PendingMessage pending=nextForApply(groupId,generation); return pending==null ? null : pending.record; }
    public PendingMessage nextForApply(String groupId,BigInteger generation) {
        return db.transaction(null,tx -> { ObjectNode group=requireGroup(tx,groupId,generation,() -> true); BigInteger sequence=seq(group.get("appliedSeq")).add(BigInteger.ONE); JsonNode record=tx.get(scope,"inbox/"+groupId+"/"+padded(sequence)); if(record==null) { return null; } JsonNode origin=tx.get(scope,"localOrigin/"+groupId+"/"+padded(sequence)); return new PendingMessage(record.deepCopy(),origin!=null && origin.asBoolean()); });
    }
    public void checkMembership(CallContext ctx,String groupId,BigInteger generation,BooleanSupplier current) { db.transaction(ctx,tx -> { requireGroup(tx,groupId,generation,current); return null; }); }
    public void applied(CallContext ctx, String groupId, BigInteger generation, BigInteger sequence, BooleanSupplier current) {
        db.transaction(ctx, tx -> {
            ObjectNode group = requireGroup(tx, groupId, generation, current); BigInteger applied = seq(group.get("appliedSeq"));
            require(sequence.equals(applied.add(BigInteger.ONE)) && sequence.compareTo(seq(group.get("receivedSeq"))) <= 0, "CONFLICT");
            group.put("appliedSeq", sequence.toString()); tx.put(scope, "group/" + groupId, group); return null;
        });
    }
    public ObjectNode status(String id, BigInteger generation, BooleanSupplier current, String state, BigInteger target, String error) {
        return db.transaction(null, tx -> {
            ObjectNode g = requireGroup(tx, id, generation, current); g.put("state", state).put("targetSeq", target.toString()).put("errorCode", error);
            tx.put(scope, "group/" + id, g); return g.deepCopy();
        });
    }
    public ObjectNode allocateStream(CallContext ctx, String groupId, String streamId, String phase, JsonNode data, String messageId, BooleanSupplier current) {
        return db.transaction(ctx, tx -> {
            require(tx.get(scope,"outbound/" + messageId) == null, "MESSAGE_CONFLICT");
            JsonNode group = tx.get(scope, "group/" + groupId); require(group != null && group.path("visible").asBoolean() && current.getAsBoolean(), "FORBIDDEN");
            String key = "streamsend/" + groupId + "/" + streamId; JsonNode prior = tx.get(scope, key);
            ObjectNode state = prior == null ? Json.object().put("next", "1").set("unresolved", Json.object()) : (ObjectNode) prior.deepCopy();
            require(!state.path("ended").asBoolean() && !state.path("broken").asBoolean() && !state.path("closing").asBoolean(), "CONFLICT");
            BigInteger next = seq(state.get("next")); require(next.compareTo(Json.SAFE_INTEGER) <= 0 && phase.equals("start") == next.equals(BigInteger.ONE), "CONFLICT");
            require(!phase.equals("end") || state.path("unresolved").size() == 0, "CONFLICT");
            ObjectNode meta = Json.object().put("id", streamId).put("phase", phase).put("seq", next.toString()).put("issuedAtMs", System.currentTimeMillis()); AgMessageCodec.stream(meta);
            ObjectNode env = Json.object().put("groupId", groupId).put("clientMessageId", messageId).put("deliveryClass", "transient"); env.put("_outboxToken",UUID.randomUUID().toString()).put("_membershipGeneration",group.path("membershipGeneration").asText()); env.set("data", data.deepCopy()); env.set("stream", meta);
            tx.put(scope, "outbound/" + messageId, env); state.put("next", next.add(BigInteger.ONE).toString());
            ((ObjectNode) state.get("unresolved")).put(next.toString(), messageId); if (phase.equals("end")) { state.put("closing", true); }
            tx.put(scope, key, state); return env.deepCopy();
        });
    }
    public void settleStream(CallContext ctx,ObjectNode envelope,boolean accepted) { settleStream(ctx,envelope,accepted,null); }
    public void settleStream(CallContext ctx, ObjectNode envelope, boolean accepted, JsonNode receipt) {
        String group = envelope.path("groupId").asText(), stream = envelope.path("stream").path("id").asText();
        db.transaction(ctx, tx -> {
            requireFrozen(tx,envelope);
            String key = "streamsend/" + group + "/" + stream; JsonNode prior = tx.get(scope, key); require(prior != null, "CONFLICT");
            ObjectNode state = (ObjectNode) prior.deepCopy(); ((ObjectNode) state.path("unresolved")).remove(envelope.path("stream").path("seq").asText());
            if (!accepted) { state.put("broken", true); } else if (envelope.path("stream").path("phase").asText().equals("end")) { state.put("ended", true); }
            envelope.put("outcome", accepted ? "accepted" : "broken"); tx.put(scope, "outbound/" + envelope.path("clientMessageId").asText(), envelope); if(receipt!=null) { tx.put(scope,"outboundReceipt/"+envelope.path("clientMessageId").asText(),receipt); } tx.put(scope, key, state); return null;
        });
    }
    /** Freeze identity and membership in the same transaction; never reuse an old acknowledgement. */
    public ObjectNode freezePublish(CallContext ctx,ObjectNode envelope) {
        return db.transaction(ctx,tx -> {
            String key="outbound/"+envelope.path("clientMessageId").asText(); JsonNode old=tx.get(scope,key);
            if(old!=null) { ObjectNode wire=(ObjectNode)old.deepCopy(); wire.remove(Arrays.asList("outcome","_outboxToken","_membershipGeneration")); require(Json.same(wire,envelope),"MESSAGE_CONFLICT"); return (ObjectNode)old.deepCopy(); }
            JsonNode group=tx.get(scope,"group/"+envelope.path("groupId").asText()); if(group!=null) { require(group.path("visible").asBoolean(),"NOT_VIRTUAL_GROUP_MEMBER"); }
            envelope.put("_outboxToken",UUID.randomUUID().toString()).put("_membershipGeneration",group==null ? "0" : group.path("membershipGeneration").asText()); tx.put(scope,key,envelope); return envelope.deepCopy();
        });
    }
    private void requireFrozen(JsonStore.Tx tx,ObjectNode envelope) {
        JsonNode frozen=tx.get(scope,"outbound/"+envelope.path("clientMessageId").asText()); ObjectNode expected=envelope.deepCopy(); expected.remove("outcome"); ObjectNode actual=frozen==null ? Json.object() : (ObjectNode)frozen.deepCopy(); actual.remove("outcome"); require(Json.same(actual,expected),"CONFLICT");
        BigInteger generation=seq(envelope.get("_membershipGeneration")); if(generation.signum()>0) { requireGroup(tx,envelope.path("groupId").asText(),generation,() -> true); }
    }
    public JsonNode publishReceipt(CallContext ctx,ObjectNode envelope) { return db.transaction(ctx,tx -> { requireFrozen(tx,envelope); JsonNode receipt=tx.get(scope,"outboundReceipt/"+envelope.path("clientMessageId").asText()); if(receipt!=null) { require(receipt.path("groupId").asText().equals(envelope.path("groupId").asText()) && receipt.path("clientMessageId").asText().equals(envelope.path("clientMessageId").asText()) && receipt.path("deliveryClass").asText().equals(envelope.path("deliveryClass").asText()),"CONFLICT"); } return receipt; }); }
    public JsonNode confirmReceipt(CallContext ctx,ObjectNode envelope,JsonNode receipt) { return confirmReceipt(ctx,envelope,receipt,false,""); }
    public JsonNode confirmReceipt(CallContext ctx,ObjectNode envelope,JsonNode receipt,boolean mergeOwn,String sender) {
        return db.transaction(ctx,tx -> { requireFrozen(tx,envelope); String receiptKey="outboundReceipt/"+envelope.path("clientMessageId").asText(); JsonNode previous=tx.get(scope,receiptKey); if(previous!=null && previous.path("persisted").asBoolean()) { return previous; } tx.put(scope,receiptKey,receipt);
            if(mergeOwn) { String id=envelope.path("groupId").asText(); JsonNode metadata=tx.get(scope,"group/"+id); require(metadata!=null && metadata.path("visible").asBoolean(),"NOT_VIRTUAL_GROUP_MEMBER"); BigInteger sequence=seq(receipt.get("seq"));
                if(sequence.compareTo(seq(metadata.get("joinedAfterSeq")))>0) { String key="inbox/"+id+"/"+padded(sequence); ObjectNode record=Json.object().put("groupId",id).put("seq",sequence.toString()).put("messageId",receipt.path("serverMessageId").asText()).put("clientMessageId",envelope.path("clientMessageId").asText()).put("senderUserId",sender); record.set("data",envelope.path("data").deepCopy()); JsonNode old=tx.get(scope,key); require(old==null || Json.same(old,record),"MESSAGE_CONFLICT"); tx.put(scope,key,record); tx.put(scope,"localOrigin/"+id+"/"+padded(sequence),Json.tree(true)); ObjectNode group=(ObjectNode)metadata.deepCopy(); BigInteger received=seq(group.get("receivedSeq")); while(tx.get(scope,"inbox/"+id+"/"+padded(received.add(BigInteger.ONE)))!=null) { received=received.add(BigInteger.ONE); } group.put("receivedSeq",received.toString()); tx.put(scope,"group/"+id,group); }
            } return receipt.deepCopy();
        });
    }
    public boolean localOrigin(String group,BigInteger sequence) { JsonNode flag=db.get(scope,"localOrigin/"+group+"/"+padded(sequence)); return flag!=null && flag.asBoolean(); }
    private ObjectNode requireGroup(JsonStore.Tx tx, String id, BigInteger generation, BooleanSupplier current) {
        require(current.getAsBoolean(), "CANCELLED"); JsonNode g = tx.get(scope, "group/" + id);
        require(g != null && g.path("visible").asBoolean(), "NOT_VIRTUAL_GROUP_MEMBER");
        require(seq(g.get("membershipGeneration")).equals(generation), "STALE_MEMBER_REVISION"); return (ObjectNode) g.deepCopy();
    }
    private static void require(boolean condition, String code) { if (!condition) { throw error(code); } }
    private static BusinessException error(String code) { return new BusinessException(code, "not_started"); }
}
