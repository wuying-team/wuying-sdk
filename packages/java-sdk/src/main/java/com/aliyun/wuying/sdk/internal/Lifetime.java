package com.aliyun.wuying.sdk.internal;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.model.BusinessException;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

/** One Client's resource ownership and shutdown fence. */
public final class Lifetime implements AutoCloseable {
    private final AtomicBoolean closed = new AtomicBoolean();
    private final Set<AutoCloseable> resources = ConcurrentHashMap.newKeySet();
    public void check() { if (closed.get()) { throw new BusinessException("CLIENT_CLOSED", "not_started"); } }
    public void check(CallContext context) {
        check(); if (context == null) { throw new BusinessException("INVALID_ARGUMENT", "not_started"); } context.check(false);
    }
    public boolean isClosed() { return closed.get(); }
    public AutoCloseable register(AutoCloseable resource) {
        resources.add(resource);
        if (closed.get()) { if (resources.remove(resource)) { release(resource); } check(); }
        return () -> resources.remove(resource);
    }
    private static void release(AutoCloseable resource) { try { resource.close(); } catch (Exception ignored) { } }
    @Override public void close() {
        if (closed.compareAndSet(false, true)) {
            for (AutoCloseable resource : resources) { if (resources.remove(resource)) { release(resource); } }
        }
    }
}
