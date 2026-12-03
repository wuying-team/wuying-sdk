package com.aliyun.wuying.sdk.internal.transport;

import com.aliyun.wuying.sdk.config.Logger;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;

/** Per-link bounded, asynchronous write metadata. No frames, payloads or exceptions enter the sink. */
final class RelayRequestDiagnostics implements AutoCloseable {
    private final Logger logger;
    private final ThreadPoolExecutor output;
    private final AtomicLong attempts = new AtomicLong(), dropped = new AtomicLong();
    private final AtomicBoolean closed = new AtomicBoolean();

    RelayRequestDiagnostics(boolean enabled, Logger logger) {
        this.logger = logger;
        output = enabled ? new ThreadPoolExecutor(1, 1, 0, TimeUnit.MILLISECONDS,
                new ArrayBlockingQueue<>(128), r -> {
                    Thread t = new Thread(r, "wuying-relay-diagnostics");
                    t.setDaemon(true); return t;
                }, new ThreadPoolExecutor.AbortPolicy()) : null;
    }

    Trace create(String requestId, String sessionId, String instanceId, long issuedAt) {
        if (output == null || closed.get()) return null;
        Trace trace = new Trace(requestId, sessionId, instanceId, issuedAt, attempts.incrementAndGet());
        trace.emit("created", false);
        return trace;
    }

    final class Trace {
        private final Map<String, Object> base = new LinkedHashMap<>();
        private final long start = System.nanoTime(), created = System.currentTimeMillis();
        Trace(String requestId, String sessionId, String instanceId, long issuedAt, long attempt) {
            base.put("requestId", requestId); base.put("sessionId", sessionId);
            base.put("clientInstanceId", instanceId); base.put("issuedAtMs", issuedAt);
            base.put("createdAtMs", created); base.put("attempt", attempt);
        }
        void emit(String stage, boolean failed) {
            if (closed.get()) return;
            Map<String, Object> event = new LinkedHashMap<>(base);
            event.put("stage", stage); event.put("failed", failed);
            event.put("atMs", stage.equals("created") ? created : System.currentTimeMillis());
            event.put("elapsedUs", stage.equals("created") ? 0L : Math.max(0L, (System.nanoTime() - start) / 1000));
            event.put("writeBoundary", "socket_send_call");
            try {
                output.execute(() -> {
                    if (closed.get()) return;
                    event.put("droppedEvents", dropped.get());
                    try { logger.debug("relay_request_write", Collections.unmodifiableMap(event)); }
                    catch (Throwable ignored) { /* Logging cannot affect transport. */ }
                });
            } catch (RejectedExecutionException ignored) { dropped.incrementAndGet(); }
        }
    }

    @Override public void close() {
        if (closed.compareAndSet(false, true) && output != null) output.shutdownNow();
    }
}
