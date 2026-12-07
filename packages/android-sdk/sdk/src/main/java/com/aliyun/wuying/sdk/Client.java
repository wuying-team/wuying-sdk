package com.aliyun.wuying.sdk;

import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayDeque;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.Executor;
import java.nio.charset.StandardCharsets;

/** Native conversion and local request lifetime only. Go owns all business state. */
public final class Client implements AutoCloseable {
    public interface Listener { void onEvent(SDKEvent event); }
    private final MobileEngine engine;
    private final Executor callbacks;
    private final Set<Request> requests = new HashSet<>();
    private boolean closed;
    public Client(MobileEngine engine, Executor callbacks) { this.engine = engine; this.callbacks = callbacks; }
    public Request request(String method, JSONObject request, Listener listener) throws SDKFailure {
        return request(method, request, null, null, 0, listener);
    }
    public Request request(String method, JSONObject request, String mutationId, byte[] data, long timeoutMillis, Listener listener) throws SDKFailure {
        if (listener == null) throw new SDKFailure("INVALID_ARGUMENT", "not_started", false, null);
        String json;
        try {
            JSONObject envelope = new JSONObject().put("request", request == null ? new JSONObject() : request);
            if (mutationId != null) envelope.put("options", new JSONArray().put(new JSONObject().put("mutationId", mutationId)));
            json = envelope.toString();
        } catch (Exception e) { throw new SDKFailure("INVALID_ARGUMENT", "not_started", false, null); }
        Request token = new Request(listener);
        synchronized (this) {
            if (closed) throw new SDKFailure("CLIENT_CLOSED", "not_started", false, null);
            if (requests.size() >= 64) throw new SDKFailure("RESOURCE_EXHAUSTED", "not_started", false, null);
            requests.add(token);
        }
        try { token.attach(engine.start(method, json, data, timeoutMillis, token::receive)); }
        catch (SDKFailure | RuntimeException e) { token.cancel(); throw e; }
        return token;
    }
    @Override public void close() throws SDKFailure {
        Request[] active;
        synchronized (this) { if (closed) return; closed = true; active = requests.toArray(new Request[0]); }
        for (Request request : active) request.cancel();
        engine.close();
    }
    /** Cancel stops local delivery and waiting. It never requests remote cancellation. */
    public final class Request implements MobileEngine.LocalOperation, AutoCloseable {
        private final Listener listener;
        private final ArrayDeque<SDKEvent> pending = new ArrayDeque<>();
        private final ArrayDeque<Integer> sizes = new ArrayDeque<>();
        private int pendingBytes;
        private MobileEngine.LocalOperation nativeOperation;
        private boolean stopped, ending, draining;
        Request(Listener listener) { this.listener = listener; }
        void attach(MobileEngine.LocalOperation operation) {
            boolean cancel;
            synchronized (this) { cancel = stopped || ending; if (!cancel) nativeOperation = operation; }
            if (cancel) operation.cancel();
        }
        void receive(String json) {
            SDKEvent event;
            try { event = SDKEvent.decode(json); }
            catch (SDKFailure failure) { event = new SDKEvent("error", null, failure, true); }
            MobileEngine.LocalOperation cancel = null;
            boolean schedule;
            int size = json == null ? 0 : json.getBytes(StandardCharsets.UTF_8).length;
            synchronized (this) {
                if (stopped || ending) return;
                if (pending.size() >= 64 || pendingBytes + size > 8 * 1024 * 1024) {
                    pending.clear(); sizes.clear(); pendingBytes = 0; sizes.add(0); pending.add(new SDKEvent("error", null, new SDKFailure("CALLBACK_OVERFLOW", "unknown", false, null), true));
                    ending = true; cancel = nativeOperation; nativeOperation = null;
                } else { pending.add(event); sizes.add(size); pendingBytes += size; if (event.terminal) ending = true; }
                schedule = !draining; draining = true;
            }
            if (cancel != null) cancel.cancel();
            if (schedule) scheduleDrain();
        }
        private void scheduleDrain() {
            try { callbacks.execute(this::drain); }
            catch (RuntimeException e) { cancel(); }
        }
        private void drain() {
            SDKEvent event;
            synchronized (this) { if (stopped || pending.isEmpty()) { draining = false; return; } event = pending.remove(); pendingBytes -= sizes.remove(); }
            try { listener.onEvent(event); }
            catch (RuntimeException e) { cancel(); return; }
            if (event.terminal) { cancel(); return; }
            scheduleDrain();
        }
        @Override public void cancel() {
            MobileEngine.LocalOperation operation;
            synchronized (this) { if (stopped) return; stopped = true; pending.clear(); sizes.clear(); pendingBytes = 0; operation = nativeOperation; nativeOperation = null; }
            if (operation != null) operation.cancel();
            synchronized (Client.this) { requests.remove(this); }
        }
        @Override public void close() { cancel(); }
    }
}
