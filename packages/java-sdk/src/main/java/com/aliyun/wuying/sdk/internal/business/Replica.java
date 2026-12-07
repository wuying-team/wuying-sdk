package com.aliyun.wuying.sdk.internal.business;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.internal.store.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.*;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.function.*;
import java.math.BigInteger;
import static com.aliyun.wuying.sdk.internal.business.Values.*;

/** Validates source/binding and commits an entire outbox batch plus its checkpoint. */
public final class Replica {
    public static final String OUTBOX = "gateway.outbox.agmessage.v1";
    private final Database db;
    private final MessageState transport;
    private final String scope, machine;
    private final BiPredicate<String,String> visible;
    private final BooleanSupplier current, previewCurrent;
    private static final int PREVIEW_ROWS=256, PREVIEW_BYTES=1048576, PREVIEW_PAYLOAD=32768;
    private static final long PREVIEW_TTL_NANOS=120000000000L;
    private static final class Preview {
        final JsonNode row; final String group, member; final long at; final int bytes;
        Preview(JsonNode row,String group,String member,long at,int bytes){this.row=row;this.group=group;this.member=member;this.at=at;this.bytes=bytes;}
    }
    private final LinkedHashMap<String,Preview> previews=new LinkedHashMap<>();
    private int previewBytes;

    public Replica(Database db, MessageState transport, String runtime, String installation, String machine,
                   BiPredicate<String,String> visible, BooleanSupplier current) {
        this(db,transport,runtime,installation,machine,visible,current,current);
    }
    Replica(Database db,MessageState transport,String runtime,String installation,String machine,
            BiPredicate<String,String> visible,BooleanSupplier current,BooleanSupplier previewCurrent){
        this.db=db;this.transport=transport;this.machine=machine;this.visible=visible;this.current=current;this.previewCurrent=previewCurrent;
        scope=transport.scope+"/business/"+hash(Json.tree(Arrays.asList(runtime,installation)));
    }
    /** Provisional display facts only; no Inbox/business row/checkpoint is written. */
    public synchronized boolean preview(JsonNode group,JsonNode message){
        if(!current.getAsBoolean()||!previewCurrent.getAsBoolean())return false;
        JsonNode envelope=message.path("data");String groupId=text(group,"groupId"),root=text(envelope,"rootConversationId");
        JsonNode member=transport.group(groupId);
        if(root.isEmpty()||!text(envelope,"machineId").equals(machine)||!text(message,"senderUserId").equals(machine)
                ||!text(group,"controllerUserId").equals(machine)||!text(group,"conversationId").equals(root)
                ||member==null||!text(member,"controllerUserId").equals(machine)||!text(member,"conversationId").equals(root)||!member.path("visible").asBoolean()||!text(member,"membershipGeneration").equals(text(group,"membershipGeneration"))||!visible.test(groupId,root))return false;
        List<JsonNode> incoming=new ArrayList<>();
        if(text(envelope,"type").equals(OUTBOX))incoming.add(envelope.path("row"));
        else if(text(envelope,"type").equals(OUTBOX+".batch")&&envelope.path("rows").isArray()&&envelope.path("rows").size()>=2&&envelope.path("rows").size()<=50)envelope.path("rows").forEach(incoming::add);
        else return false;
        List<JsonNode> accepted=new ArrayList<>();
        try{for(JsonNode raw:incoming){
            JsonNode row=normalize(raw),payload=Projector.payload(row);
            if(!text(row,"Source").equals("hub")||!text(row,"DataType").equals("hub_frame")||!text(row,"RootConversationID").equals(root)
                    ||!text(row,"GroupID").isEmpty()&&!text(row,"GroupID").equals(groupId)
                    ||text(row,"Payload").getBytes(StandardCharsets.UTF_8).length>PREVIEW_PAYLOAD
                    ||!text(payload,"visibility").equals("public")
                    ||raw.hasNonNull("TurnID")&&!text(raw,"TurnID").equals(text(payload,"run_id")))return false;
            accepted.add(row);
        }}catch(RuntimeException invalid){return false;}
        prunePreviews();boolean changed=false;
        for(JsonNode row:accepted){String key=rowKey(row);if(previews.containsKey(key)||db.get(scope,key)!=null)continue;
            int bytes=Json.bytes(row).length;previews.put(key,new Preview(row.deepCopy(),groupId,text(group,"membershipGeneration"),System.nanoTime(),bytes));previewBytes+=bytes;changed=true;
            while(previews.size()>PREVIEW_ROWS||previewBytes>PREVIEW_BYTES){Iterator<Preview> oldest=previews.values().iterator();Preview p=oldest.next();previewBytes-=p.bytes;oldest.remove();}
        }
        return changed;
    }
    synchronized void clearPreviews(){previews.clear();previewBytes=0;}
    private synchronized void prunePreviews(){
        Iterator<Preview> all=previews.values().iterator();long now=System.nanoTime();
        while(all.hasNext()){Preview p=all.next();JsonNode g=transport.group(p.group);
            if(!previewCurrent.getAsBoolean()||now-p.at>=PREVIEW_TTL_NANOS||g==null||!g.path("visible").asBoolean()||!text(g,"membershipGeneration").equals(p.member)||!visible.test(p.group,text(p.row,"RootConversationID"))){previewBytes-=p.bytes;all.remove();}
        }
    }
    public String scope() { return scope; }
    public void receive(CallContext ctx, JsonNode group, JsonNode message) {
        JsonNode e = message.path("data"); String id = text(group, "groupId"), root = text(e, "rootConversationId");
        require(current.getAsBoolean() && text(e, "machineId").equals(machine) && text(message, "senderUserId").equals(machine)
                && text(group, "controllerUserId").equals(machine) && visible.test(id, root), "FORBIDDEN");
        BigInteger generation = MessageState.seq(group.get("membershipGeneration"));
        if (text(e, "type").equals(OUTBOX + ".chunk")) { chunk(ctx, id, generation, e); }
        else { apply(ctx, id, generation, e, Collections.emptyList()); }
    }
    private void apply(CallContext ctx, String group, BigInteger generation, JsonNode envelope, List<String> cleanup) {
        List<JsonNode> rows = new ArrayList<>(); String type = text(envelope, "type"), root = text(envelope, "rootConversationId");
        if (type.equals(OUTBOX)) { rows.add(normalize(envelope.path("row"))); }
        else if (type.equals(OUTBOX + ".batch") && envelope.path("rows").isArray() && envelope.path("rows").size() >= 2 && envelope.path("rows").size() <= 50) { for (JsonNode row : envelope.path("rows")) { rows.add(normalize(row)); } }
        else { throw error("PROTOCOL_ERROR"); }
        require(!root.isEmpty() && text(envelope, "machineId").equals(machine), "FORBIDDEN"); String previous = "0", source = "";
        for (JsonNode row : rows) {
            String id = uint(row.get("ID")); require(compare(id, previous) > 0 && (source.isEmpty() || source.equals(text(row, "Source"))), "PROTOCOL_ERROR"); previous = id; source = text(row, "Source");
            require(text(row, "RootConversationID").equals(root) && (text(row, "GroupID").isEmpty() || text(row, "GroupID").equals(group)), "FORBIDDEN");
            JsonNode p = Projector.payload(row); require(!text(row, "Source").equals("store") || text(p, "root_conversation_id").isEmpty() || text(p, "root_conversation_id").equals(root), "FORBIDDEN");
            require(text(row, "Payload").getBytes(StandardCharsets.UTF_8).length <= 2 * 1024 * 1024, "PROTOCOL_ERROR");
        }
        final String checkpoint = "checkpoint/" + hash(Json.tree(Arrays.asList(group, source))), last = previous;
        db.transaction(ctx, tx -> {
            require(current.getAsBoolean(), "FORBIDDEN"); JsonNode member = tx.get(transport.scope, "group/" + group);
            require(member != null && member.path("visible").asBoolean() && text(member, "conversationId").equals(root) && MessageState.seq(member.get("membershipGeneration")).equals(generation), "FORBIDDEN");
            JsonNode oldCheckpoint = tx.get(scope, checkpoint); String applied = oldCheckpoint == null ? "0" : oldCheckpoint.asText();
            for (JsonNode row : rows) {
                String key = rowKey(row); JsonNode old = tx.get(scope, key);
                if (old != null) {
                    int comparison = compare(text(old.path("row"), "ID"), text(row, "ID")); if (comparison > 0) { continue; }
                    if (comparison == 0) { require(Json.same(old.path("row"), row), "PROTOCOL_ERROR"); continue; }
                }
                if (compare(text(row, "ID"), applied) <= 0) { continue; }
                tx.put(scope, key, object("group", group, "row", row));
            }
            for (String key : cleanup) { tx.remove(scope, key); }
            if (compare(last, applied) > 0) { tx.put(scope, checkpoint, Json.tree(last)); }
            require(current.getAsBoolean(), "FORBIDDEN"); return null;
        });
    }
    private static JsonNode normalize(JsonNode row) {
        ObjectNode result = Json.object(); for (String key : new String[]{"Source", "DataType", "EntityKey", "Payload", "RootConversationID", "GroupID"}) { result.put(key, text(row, key)); }
        result.put("ID", uint(row.get("ID"))); return result;
    }
    private static String rowKey(JsonNode row) {
        String type = text(row, "DataType"); if (Projector.item(type)) { type = "turn_item"; }
        List<String> parts = new ArrayList<>(Arrays.asList(text(row, "Source"), type, text(row, "EntityKey")));
        if (text(row, "Source").equals("hub")) { parts.add(text(row, "RootConversationID")); parts.add(text(row, "ID")); }
        return "row/" + new String(Json.bytes(parts), StandardCharsets.UTF_8);
    }
    private void chunk(CallContext ctx, String group, BigInteger generation, JsonNode e) {
        int count = e.path("count").asInt(), index = e.path("index").asInt(-1); String source = text(e, "source"), id = uint(e.get("outboxId")), sha = text(e, "sha256");
        require(count >= 2 && count <= 64 && index >= 0 && index < count && text(e, "encoding").equals("base64") && sha.matches("[a-f0-9]{64}") && Arrays.asList("store", "hub", "agent").contains(source), "PROTOCOL_ERROR");
        byte[] part = decodePart(text(e, "data")); require(part.length >= 1 && part.length <= 18 * 1024, "PROTOCOL_ERROR");
        String prefix = "chunk/" + hash(Json.tree(Arrays.asList(group, generation.toString(), source, id, sha))) + "/"; List<String> cleanup = new ArrayList<>();
        byte[] full = db.transaction(ctx, tx -> {
            require(current.getAsBoolean(), "FORBIDDEN"); JsonNode member = tx.get(transport.scope, "group/" + group);
            require(member != null && member.path("visible").asBoolean() && MessageState.seq(member.get("membershipGeneration")).equals(generation), "FORBIDDEN");
            String key = prefix + index; JsonNode old = tx.get(scope, key); require(old == null || Json.same(old, e), "PROTOCOL_ERROR"); tx.put(scope, key, e);
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            for (int i = 0; i < count; i++) {
                String k = prefix + i; JsonNode chunk = tx.get(scope, k); if (chunk == null) { return null; }
                require(text(chunk, "machineId").equals(machine) && text(chunk, "rootConversationId").equals(text(e, "rootConversationId")) && chunk.path("count").asInt() == count && chunk.path("index").asInt(-1) == i && text(chunk, "source").equals(source), "PROTOCOL_ERROR");
                byte[] value = decodePart(text(chunk, "data")); bytes.write(value, 0, value.length); cleanup.add(k); require(bytes.size() <= 1000000, "PROTOCOL_ERROR");
            }
            return bytes.toByteArray();
        });
        if (full == null) { return; } require(Json.hash(full).substring(7).equals(sha), "PROTOCOL_ERROR"); JsonNode assembled = Json.parse(full);
        require(text(assembled, "type").equals(OUTBOX) && text(assembled, "machineId").equals(machine) && text(assembled, "rootConversationId").equals(text(e, "rootConversationId"))
                && text(assembled.path("row"), "ID").equals(id) && text(assembled.path("row"), "Source").equals(source), "PROTOCOL_ERROR"); apply(ctx, group, generation, assembled, cleanup);
    }
    private static byte[] decodePart(String value) {
        try { byte[] bytes = Base64.getDecoder().decode(value); require(Base64.getEncoder().encodeToString(bytes).equals(value), "PROTOCOL_ERROR"); return bytes; }
        catch (IllegalArgumentException e) { throw error("PROTOCOL_ERROR"); }
    }
    public List<JsonNode> rows() {
        require(current.getAsBoolean(), "FORBIDDEN"); List<JsonNode> rows = new ArrayList<>();
        for (JsonNode archived : db.scan(scope, "row/").values()) { JsonNode row = archived.path("row"); if (visible.test(text(archived, "group"), text(row, "RootConversationID"))) { rows.add(row.deepCopy()); } }
        synchronized(this){prunePreviews();Set<String> durable=new HashSet<>();for(JsonNode row:rows)durable.add(rowKey(row));
            Iterator<Map.Entry<String,Preview>> all=previews.entrySet().iterator();while(all.hasNext()){Map.Entry<String,Preview> p=all.next();if(durable.contains(p.getKey())){previewBytes-=p.getValue().bytes;all.remove();}else rows.add(p.getValue().row.deepCopy());}}
        require(current.getAsBoolean(), "FORBIDDEN"); return rows;
    }
    public String version(List<JsonNode> rows) { List<String> encoded = new ArrayList<>(); for (JsonNode row : rows) { encoded.add(new String(Json.bytes(stable(row)), StandardCharsets.UTF_8)); } Collections.sort(encoded); return hash(Json.tree(encoded)); }
    private static void require(boolean condition, String code) { if (!condition) { throw error(code); } }
}
