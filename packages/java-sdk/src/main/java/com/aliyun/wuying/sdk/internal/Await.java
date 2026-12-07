package com.aliyun.wuying.sdk.internal;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.model.BusinessException;
import java.util.concurrent.*;
import java.util.concurrent.locks.ReentrantLock;

/** Bounded local waits; cancellation never sends a remote business cancel. */
public final class Await {
    private Await() { }
    public static <T> T get(CallContext ctx, CompletableFuture<T> future, boolean sent) {
        if (ctx == null) { throw new BusinessException("INVALID_ARGUMENT", "not_started"); }
        CompletableFuture<T> waiting = new CompletableFuture<>(); future.whenComplete((value,error) -> { if (error == null) { waiting.complete(value); } else { waiting.completeExceptionally(error); } });
        try (AutoCloseable hook = ctx.onCancel(() -> waiting.completeExceptionally(new BusinessException("CANCELLED", sent ? "unknown" : "not_started")))) {
            ctx.check(sent); return waiting.get(ctx.remainingNanos(), TimeUnit.NANOSECONDS);
        } catch (TimeoutException e) { throw new BusinessException("TIMEOUT", sent ? "unknown" : "not_started"); }
        catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new BusinessException("CANCELLED", sent ? "unknown" : "not_started"); }
        catch (ExecutionException e) { if (e.getCause() instanceof BusinessException) { throw (BusinessException) e.getCause(); } throw new BusinessException("OUTCOME_UNKNOWN", sent ? "unknown" : "not_started"); }
        catch (BusinessException e) { throw e; }
        catch (Exception e) { throw new BusinessException("CANCELLED", sent ? "unknown" : "not_started"); }
    }
    public static void lock(CallContext ctx, ReentrantLock lock, Lifetime life) {
        try {
            while (true) {
                life.check(ctx);
                if (lock.tryLock(Math.min(ctx.remainingNanos(), TimeUnit.MILLISECONDS.toNanos(50)), TimeUnit.NANOSECONDS)) { return; }
            }
        } catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new BusinessException("CANCELLED", "not_started"); }
    }
}
