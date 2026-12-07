package com.aliyun.wuying.sdk.internal.transport;
import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.protocol.*;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.*;
import static com.aliyun.wuying.sdk.internal.protocol.JsonValues.*;
/** Authorized relay liveness only. No device routing or execution state is inferred. */
public final class DeviceMonitor implements AutoCloseable {
    @FunctionalInterface public interface Query { JsonNode query(CallContext context,List<String> ids); }
    private final Query query;
    private final Consumer<Runnable> dispatch;
    private final ScheduledExecutorService timer; private final Executor jobs;
    private final Set<Consumer<Map<String,Object>>> handlers = new HashSet<>();
    private List<String> targets = Collections.emptyList(); private final Map<String,JsonNode> states = new LinkedHashMap<>();
    private ScheduledFuture<?> task; private final AtomicBoolean busy = new AtomicBoolean(); private long generation; private boolean connected,closed;
    public DeviceMonitor(Query query,Consumer<Runnable> dispatch,Executor jobs,ScheduledExecutorService timer) { this.query = query; this.dispatch = dispatch; this.timer = timer; this.jobs=jobs; }
    public static void valid(List<String> ids) { if (ids == null || ids.size()>100 || new HashSet<>(ids).size()!=ids.size()) { throw error("INVALID_ARGUMENT"); } for (String id : ids) { if (id == null || id.isEmpty() || id.length()>128) { throw error("INVALID_ARGUMENT"); } } }
    public List<Map<String,Object>> update(CallContext ctx,List<String> ids) {
        valid(ids); long version; synchronized (this) { if (closed) { throw error("CLIENT_CLOSED"); } version = ++generation; }
        JsonNode result = ids.isEmpty() ? Json.array() : checked(query.query(ctx,ids),ids); List<Map<String,Object>> values = new ArrayList<>();
        synchronized (this) { if (closed || version!=generation) { throw error("CONFLICT"); } Map<String,JsonNode> previous = new HashMap<>(states); targets = new ArrayList<>(ids); states.clear(); for (JsonNode item : result) { states.put(text(item,"userId"),item); values.add(map(item)); if (!text(item,"state").equals(text(previous.get(text(item,"userId")),"state"))) { emit(item); } } restart(); } return values;
    }
    @SuppressWarnings("unchecked") private static Map<String,Object> map(JsonNode node) { return Json.convert(node,Map.class); }
    public static JsonNode checked(JsonNode result,List<String> ids) {
        Map<String,JsonNode> found = new LinkedHashMap<>(); for (JsonNode item : result.path("states")) { String id = text(item,"userId"); if (!ids.contains(id) || found.put(id,object("userId",id,"state",text(item,"state"),"checkedAtMs",result.path("checkedAtMs")))!=null) { throw error("PROTOCOL_ERROR"); } }
        if (found.size()!=ids.size()) { throw error("PROTOCOL_ERROR"); } com.fasterxml.jackson.databind.node.ArrayNode out = Json.array(); for (String id : ids) { out.add(found.get(id)); } return out;
    }
    public synchronized AutoCloseable subscribe(Consumer<Map<String,Object>> handler) { if (handler==null || closed) { throw error(closed ? "CLIENT_CLOSED" : "INVALID_ARGUMENT"); } if (handlers.size()>=128) { throw error("OVERLOADED"); } handlers.add(handler); for (String id : targets) { JsonNode state = states.get(id); dispatch.accept(() -> handler.accept(map(state))); } restart(); return () -> { synchronized (this) { handlers.remove(handler); restart(); } }; }
    public synchronized void connected(boolean value) { if (connected==value) { return; } connected=value; generation++; if (!value) { for (String id : targets) { JsonNode state = object("userId",id,"state","unknown"); states.put(id,state); emit(state); } } restart(); }
    private void restart() { if (task!=null) { task.cancel(false); task=null; } if (!closed && connected && !targets.isEmpty() && !handlers.isEmpty()) { task=timer.scheduleWithFixedDelay(this::poll,0,5,TimeUnit.SECONDS); } }
    private void poll() {
        if (!busy.compareAndSet(false,true)) { return; } List<String> ids; long version; synchronized (this) { ids=new ArrayList<>(targets); version=generation; }
        // A dedicated bounded poll task; never runs RPC on a WS reader or timer thread.
        try { jobs.execute(() -> { try (CallContext context=CallContext.withTimeout(Duration.ofSeconds(5))) {
            JsonNode result; try { result=checked(query.query(context,ids),ids); } catch (BusinessException e) { com.fasterxml.jackson.databind.node.ArrayNode unknown=Json.array(); for (String id:ids) { unknown.add(object("userId",id,"state","unknown")); } result=unknown; if (e.getCode().equals("FORBIDDEN") || e.getCode().equals("UNAUTHORIZED")) { synchronized (this) { if (!closed && connected && version==generation) { for(JsonNode item:unknown) { if(!text(states.get(text(item,"userId")),"state").equals("unknown")) { emit(item); } } generation++; targets=Collections.emptyList(); states.clear(); restart(); } } return; } }
            synchronized (this) { if (closed || generation!=version || !connected) { return; } for (JsonNode item:result) { String id=text(item,"userId"); if (!text(states.get(id),"state").equals(text(item,"state"))) { emit(item); } states.put(id,item); } }
        } finally { busy.set(false); } }); } catch(RejectedExecutionException e) { busy.set(false); }
    }
    private void emit(JsonNode item) { for (Consumer<Map<String,Object>> handler : handlers) { dispatch.accept(() -> handler.accept(map(item))); } }
    @Override public synchronized void close() { closed=true; generation++; handlers.clear(); targets=Collections.emptyList(); states.clear(); if (task!=null) { task.cancel(false); } }
}
