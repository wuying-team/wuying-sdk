package com.aliyun.wuying.sdk;

import com.aliyun.wuying.sdk.model.BusinessException;
import java.time.Duration;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/** A local cancellation and deadline scope. Cancellation never sends a remote cancel. */
public final class CallContext implements AutoCloseable {
    private final long startNanos = System.nanoTime();
    private final long timeoutNanos;
    private final AtomicBoolean cancelled = new AtomicBoolean();
    private final AtomicLong ids = new AtomicLong();
    private final ConcurrentHashMap<Long, Runnable> listeners = new ConcurrentHashMap<>();
    private AutoCloseable parentRegistration;
    private volatile String traceId;

    private CallContext(Duration timeout) {
        if (timeout == null || timeout.isNegative() || timeout.isZero()) {
            throw new BusinessException("INVALID_ARGUMENT", "not_started");
        }
        long nanos;
        try { nanos = timeout.toNanos(); }
        catch (ArithmeticException e) { nanos = Long.MAX_VALUE; }
        timeoutNanos = nanos;
    }

    public static CallContext withTimeout(Duration timeout) { return new CallContext(timeout); }
    public static CallContext defaults() { return withTimeout(Duration.ofSeconds(30)); }
    /** Optional request correlation only; this value never serves as an idempotency key. */
    public CallContext traceId(String value) {
        if (value != null) {
            if (value.isEmpty() || value.length() > 128)
                throw new BusinessException("INVALID_ARGUMENT", "not_started");
            for (int i = 0; i < value.length(); i++) {
                if (value.charAt(i) < 33 || value.charAt(i) > 126)
                    throw new BusinessException("INVALID_ARGUMENT", "not_started");
            }
        }
        traceId = value;
        return this;
    }
    public String getTraceId() { return traceId; }
    public CallContext child(Duration cap) {
        check(false); if (cap == null || cap.isNegative() || cap.isZero()) { throw new BusinessException("INVALID_ARGUMENT", "not_started"); } long limit;
        try { limit = cap.toNanos(); } catch (ArithmeticException e) { limit = Long.MAX_VALUE; }
        long remaining = remainingNanos(); if (remaining == 0) { throw new BusinessException("TIMEOUT", "not_started"); }
        CallContext child = withTimeout(Duration.ofNanos(Math.min(remaining, limit)));
        child.traceId = traceId;
        child.parentRegistration = onCancel(child::cancel); return child;
    }
    public long remainingNanos() {
        long elapsed = System.nanoTime() - startNanos;
        return elapsed >= timeoutNanos ? 0 : timeoutNanos - elapsed;
    }
    public boolean isCancelled() { return cancelled.get(); }
    public void check(boolean mayHaveExecuted) {
        String outcome = mayHaveExecuted ? "unknown" : "not_started";
        if (isCancelled()) { throw new BusinessException("CANCELLED", outcome, false, traceId); }
        if (remainingNanos() == 0) { throw new BusinessException("TIMEOUT", outcome, true, traceId); }
    }

    /** Register a local cleanup hook; returned registration removes only this hook. */
    public AutoCloseable onCancel(Runnable listener) {
        if (listener == null) { throw new IllegalArgumentException("listener is required"); }
        long id = ids.incrementAndGet();
        AtomicBoolean fired = new AtomicBoolean();
        Runnable once = () -> { if (fired.compareAndSet(false, true)) { listener.run(); } };
        listeners.put(id, once);
        if (cancelled.get()) {
            Runnable found = listeners.remove(id);
            if (found != null) { invoke(found); }
        }
        return () -> listeners.remove(id);
    }

    public void cancel() {
        if (!cancelled.compareAndSet(false, true)) { return; }
        if (parentRegistration != null) { try { parentRegistration.close(); } catch (Exception ignored) { } }
        listeners.forEach((id, listener) -> {
            if (listeners.remove(id, listener)) { invoke(listener); }
        });
    }
    private static void invoke(Runnable listener) {
        try { listener.run(); } catch (RuntimeException ignored) { /* Isolate local cleanup hooks. */ }
    }
    @Override public void close() { cancel(); }
}
