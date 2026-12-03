package com.aliyun.wuying.sdk.internal.transport;
import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.protocol.*;
import com.aliyun.wuying.sdk.internal.store.MessageState;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.*;
import static com.aliyun.wuying.sdk.internal.protocol.JsonValues.*;
/** Ephemeral stream cursor and bounded gap repair; never writes durable received/applied cursors. */
final class StreamReceiver implements AutoCloseable {
    interface History { JsonNode get(CallContext ctx,String group,String sender,String stream,String after,int max); }
    private static final class Track {
        final String group,sender,id,member; long next = 1,end,target,at; boolean broken,queued,stalled,receiving;
        int replayAttempts;
        final Set<String> notified = new HashSet<>();
        final LinkedHashMap<Long,String> seen = new LinkedHashMap<>(); final TreeMap<Long,JsonNode> pending = new TreeMap<>(); int bytes;
        Track(JsonNode group,JsonNode packet) { this.group = text(group,"groupId"); sender = text(packet,"senderUserId"); id = text(packet.path("stream"),"id"); member = text(group,"membershipGeneration"); at = System.nanoTime(); }
    }
    private final LinkedHashMap<String,Track> tracks = new LinkedHashMap<>(64,0.75f,true);
    private final ThreadPoolExecutor replay, events;
    private final AtomicLong eventBytes = new AtomicLong();
    private final Function<String,JsonNode> groups;
    private final Predicate<String> active;
    private final LongSupplier generation;
    private final History history;
    private final BiConsumer<JsonNode,JsonNode> output;
    private final Consumer<BusinessException> errors;
    private volatile boolean closed; private int buffered;
    StreamReceiver(Function<String,JsonNode> groups,Predicate<String> active,LongSupplier generation,History history,BiConsumer<JsonNode,JsonNode> output,Consumer<BusinessException> errors) {
        this.groups = groups; this.active = active; this.generation = generation; this.history = history; this.output = output; this.errors = errors;
        replay = pool(2,256,"replay"); events = pool(1,128,"events");
    }
    private static ThreadPoolExecutor pool(int count,int capacity,String name) { return new ThreadPoolExecutor(count,count,0,TimeUnit.SECONDS,new ArrayBlockingQueue<>(capacity),r -> { Thread t = new Thread(r,"wuying-stream-"+name); t.setDaemon(true); return t; },new ThreadPoolExecutor.AbortPolicy()); }
    private static String key(String group,String sender,String id) { return hash(Json.tree(Arrays.asList(group,sender,id))); }
    private boolean current(Track t) { JsonNode g = groups.apply(t.group); return !closed && g != null && g.path("visible").asBoolean() && text(g,"membershipGeneration").equals(t.member) && active.test(t.group); }
    synchronized void receive(JsonNode group,JsonNode packet) { admit(group,packet,null,false); }
    private boolean admit(JsonNode group,JsonNode packet,Track expected,boolean fromReplay) {
        if (closed || !active.test(text(group,"groupId"))) { return false; }
        AgMessageCodec.stream(packet.path("stream")); String key = key(text(group,"groupId"),text(packet,"senderUserId"),text(packet.path("stream"),"id")); Track track = tracks.get(key);
        if (fromReplay && track != expected) { return false; }
        if (track != null && !text(group,"membershipGeneration").equals(track.member)) { buffered -= track.bytes; tracks.remove(key); track = null; }
        if (track == null) {
            track = track(group,packet);
        }
        Track t = track; if (!current(t)) { return false; } t.at = System.nanoTime(); t.receiving = true;
        long seq = Long.parseLong(text(packet.path("stream"),"seq")); String phase = text(packet.path("stream"),"phase"); String mark = hash(object("message",text(packet,"messageId"),"client",text(packet,"clientMessageId"),"stream",packet.path("stream"),"data",packet.path("data")));
        String prior = t.seen.get(seq); if (prior != null) { if (!prior.equals(mark)) { errors.accept(error("MESSAGE_CONFLICT")); } return false; }
        if (t.broken || seq < t.next) { return false; } if (t.end != 0 && seq > t.end || phase.equals("end") && !t.pending.tailMap(seq,false).isEmpty()) { errors.accept(error("MESSAGE_CONFLICT")); return false; }
        // Replay origin belongs to the local delivered packet, never to wire validation/hash.
        packet = packet.deepCopy();
        ((ObjectNode)packet).put("replayed", fromReplay);
        int bytes = Json.bytes(packet).length;
        if (seq > t.next && (t.pending.size() >= 256 || t.bytes + bytes > 1048576 || buffered + bytes > 8388608)) { errors.accept(error("OVERLOADED")); if (!fromReplay) { schedule(t); } return false; }
        t.target = Math.max(t.target, seq);
        if (!fromReplay && t.replayAttempts >= 5) t.replayAttempts = 4;
        if (phase.equals("end")) { t.end = Math.max(t.end,seq); } t.seen.put(seq,mark); if (t.seen.size() > 4096) { t.seen.remove(t.seen.keySet().iterator().next()); }
        if (seq == t.next) {
            emit(t,packet); t.next++; t.replayAttempts = 0; t.stalled = false;
            drainPending(t);
            finish(t);
        } else { t.pending.put(seq,packet.deepCopy()); t.bytes += bytes; buffered += bytes; }
        if (!fromReplay && needsReplay(t)) { schedule(t); } return true;
    }
    private void emit(Track t,JsonNode packet) {
        int bytes = Json.bytes(packet).length; if (eventBytes.addAndGet(bytes) > 1048576) { eventBytes.addAndGet(-bytes); t.broken = true; errors.accept(error("OVERLOADED")); return; }
        try { events.execute(() -> { try { synchronized (this) { if (!current(t)) { return; } } output.accept(groups.apply(t.group),packet.deepCopy()); } catch (RuntimeException e) { errors.accept(error("REMOTE_ERROR")); } finally { eventBytes.addAndGet(-bytes); } }); }
        catch (RejectedExecutionException e) { eventBytes.addAndGet(-bytes); t.broken = true; errors.accept(error("OVERLOADED")); }
    }
    private boolean needsReplay(Track t) {
        return t.receiving && !t.broken && !t.notified.contains("closed")
                && (!t.pending.isEmpty() || t.next - 1 < t.target);
    }
    private Track track(JsonNode group,JsonNode packet) {
        int count = 0; String oldest = null;
        for (Map.Entry<String,Track> row : tracks.entrySet()) {
            if (row.getValue().group.equals(text(group,"groupId"))) {
                count++; if (oldest == null) oldest = row.getKey();
            }
        }
        if (count >= 64 && oldest != null) buffered -= tracks.remove(oldest).bytes;
        if (tracks.size() >= 1024) buffered -= tracks.remove(tracks.keySet().iterator().next()).bytes;
        Track value = new Track(group,packet);
        tracks.put(key(value.group,value.sender,value.id),value);
        return value;
    }
    /** Explicit state/history queries retain watermarks without downloading unreceived streams. */
    synchronized void observe(JsonNode state) {
        if (closed) return;
        JsonNode group = groups.apply(text(state,"groupId"));
        if (group == null || !group.path("visible").asBoolean()) return;
        String key = key(text(state,"groupId"),text(state,"senderUserId"),text(state,"streamId"));
        Track track = tracks.get(key);
        if (track != null && !text(group,"membershipGeneration").equals(track.member)) {
            buffered -= track.bytes; tracks.remove(key); track = null;
        }
        if (track == null) track = track(group,object("senderUserId",text(state,"senderUserId"),
                "stream",object("id",text(state,"streamId"))));
        track.target = Math.max(track.target,safe(state.path("maxSeq")));
        String status = text(state,"status");
        if (status.equals("closed")) track.end = Math.max(track.end,safe(state.path("maxSeq")));
        else if (status.equals("truncated") || status.equals("not_found")) {
            lifecycle(track,status);
            if (status.equals("not_found")) track.broken = true;
        }
        finish(track);
        if (needsReplay(track)) schedule(track);
    }
    /** Directory reads never create new receiver tracks or evict live streams. */
    synchronized void observeKnown(JsonNode state) {
        if (tracks.containsKey(key(text(state,"groupId"),text(state,"senderUserId"),text(state,"streamId"))))
            observe(state);
    }
    private void finish(Track t) {
        if (t.end != 0 && t.next > t.end && t.next > t.target && t.pending.isEmpty()) lifecycle(t,"closed");
    }
    /** Advancing the retention floor can make an already-buffered packet contiguous. */
    private void drainPending(Track t) {
        while (t.pending.containsKey(t.next)) {
            JsonNode next = t.pending.remove(t.next);
            int size = Json.bytes(next).length;
            t.bytes -= size; buffered -= size;
            emit(t,next); t.next++;
        }
    }
    private void schedule(Track t) {
        if (closed || t.queued || t.broken || t.notified.contains("closed")) return;
        if (t.replayAttempts >= 5) {
            if (!t.stalled) { t.stalled = true; errors.accept(error("INTERNAL")); }
            return;
        }
        t.queued = true; t.replayAttempts++;
        try { replay.execute(() -> repair(t)); }
        catch (RejectedExecutionException e) { t.queued = false; errors.accept(error("OVERLOADED")); }
    }
    synchronized void reconnect() { for (Track t : tracks.values()) { if (t.receiving && current(t)) { t.replayAttempts = 0; t.stalled = false; schedule(t); } } }
    private void repair(Track t) {
        long gen = generation.getAsLong(); boolean requeue = false; try (CallContext ctx = CallContext.withTimeout(java.time.Duration.ofMinutes(2))) {
            for (int page = 0; page < 64; page++) {
                long after; synchronized (this) { if (!current(t) || t.broken || generation.getAsLong() != gen || gen == 0) { return; } after = t.next-1; if (t.end != 0 && after >= t.end) { return; } }
                JsonNode result = history.get(ctx,t.group,t.sender,t.id,String.valueOf(after),500); String status = text(result,"status");
                synchronized (this) {
                    if (!current(t) || generation.getAsLong() != gen) { return; }
                    long min = safe(result.path("minSeq")), highest = safe(result.path("maxSeq"));
                    t.target = Math.max(t.target, highest);
                    if (status.equals("closed")) t.end = Math.max(t.end, highest);
                    if (status.equals("not_found")) { t.broken = true; lifecycle(t,status); return; }
                    if (status.equals("truncated")) {
                        lifecycle(t,"truncated");
                        if (min > t.next) {
                            Iterator<Map.Entry<Long, JsonNode>> pending = t.pending.entrySet().iterator();
                            while (pending.hasNext()) {
                                Map.Entry<Long, JsonNode> entry = pending.next();
                                if (entry.getKey() >= min) break;
                                int size = Json.bytes(entry.getValue()).length;
                                t.bytes -= size; buffered -= size; t.seen.remove(entry.getKey()); pending.remove();
                            }
                            t.next = min; t.replayAttempts = 0;
                            drainPending(t); finish(t);
                            if (t.notified.contains("closed")) return;
                            continue;
                        }
                    }
                }
                for (JsonNode record : result.path("records")) { synchronized (this) { if (!current(t) || generation.getAsLong() != gen) { return; } admit(groups.apply(t.group),record,t,true); } }
                synchronized (this) {
                    finish(t);
                    if (t.notified.contains("closed") || !result.path("more").asBoolean()) return;
                    if (t.next-1 <= after) { throw error("CONFLICT"); }
                }
            } requeue = true;
        } catch (BusinessException e) { errors.accept(e); }
        finally { synchronized (this) { t.queued = false; if (!closed && (requeue || needsReplay(t) || gen != generation.getAsLong()) && current(t)) { schedule(t); } } }
    }
    private void lifecycle(Track t,String status) { if (t.notified.add(status)) emit(t,object("type","lifecycle","status",status,"groupId",t.group,"senderUserId",t.sender,"streamId",t.id)); }
    static long safe(JsonNode node) { String s = text(node); if (!s.matches("0|[1-9][0-9]{0,15}")) { throw error("INVALID_ARGUMENT"); } long value = Long.parseLong(s); if (value > 9007199254740991L) { throw error("INVALID_ARGUMENT"); } return value; }
    static JsonNode validatePage(JsonNode raw,String group,String sender,String stream,String after,int max) {
        if (!raw.isObject()) { throw error("INVALID_ARGUMENT"); } ObjectNode result = ((ObjectNode)raw).deepCopy(); for (Map.Entry<String,String> binding : new LinkedHashMap<String,String>() {{ put("groupId",group); put("senderUserId",sender); put("streamId",stream); }}.entrySet()) { if (!text(result,binding.getKey()).isEmpty() && !text(result,binding.getKey()).equals(binding.getValue())) { throw error("CONFLICT"); } result.put(binding.getKey(),binding.getValue()); }
        String status = text(result,"status"); if (!Arrays.asList("active","closing","closed","truncated","not_found").contains(status)) { throw error("INVALID_ARGUMENT"); }
        long min = safe(result.path("minSeq")), highest = safe(result.path("maxSeq")), next = 0; safe(Json.tree(after)); if (min > highest && highest != 0 || !result.path("records").isArray() || result.path("records").size() > max || !result.path("more").isBoolean() || result.path("more").asBoolean() && result.path("records").isEmpty()) { throw error("INVALID_ARGUMENT"); }
        for (JsonNode record : result.path("records")) { AgMessageCodec.decode(Json.bytes(record),false); long seq = safe(record.path("stream").path("seq")); if (!text(record,"t").equals("delivery") || !text(record,"deliveryClass").equals("transient") || !record.has("stream") || !text(record,"groupId").equals(group) || !text(record,"senderUserId").equals(sender) || !text(record.path("stream"),"id").equals(stream) || seq <= next || seq > highest) { throw error("CONFLICT"); } next = seq; }
        if (!result.path("records").isEmpty() && safe(result.path("nextAfterSeq")) != next) { throw error("INVALID_ARGUMENT"); } return result;
    }
    private static BusinessException error(String code) { return new BusinessException(code,"not_started"); }
    @Override public synchronized void close() { closed = true; tracks.clear(); buffered = 0; replay.shutdownNow(); events.shutdownNow(); }
}
