package com.aliyun.wuying.sdk.internal;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.model.BusinessException;
import java.time.Duration;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Function;

/** Instance-local bounded calls for standalone authentication and cloud clients. */
public final class AsyncCalls implements AutoCloseable {
    private final Lifetime life;
    private final Duration timeout;
    private final ThreadPoolExecutor calls;
    public final ScheduledThreadPoolExecutor timer;

    public AsyncCalls(Lifetime life, Duration timeout, String name) {
        this.life = life;
        this.timeout = timeout;
        ThreadFactory threads = work -> {
            Thread thread = new Thread(work, "wuying-" + name);
            thread.setDaemon(true);
            return thread;
        };
        calls = new ThreadPoolExecutor(4, 4, 0, TimeUnit.MILLISECONDS,
                new ArrayBlockingQueue<>(128), threads, new ThreadPoolExecutor.AbortPolicy());
        timer = new ScheduledThreadPoolExecutor(1, threads);
        timer.setRemoveOnCancelPolicy(true);
    }

    public <T> CompletionStage<T> submit(CallContext context, Function<CallContext, T> operation) {
        CompletableFuture<T> result = new CompletableFuture<>();
        final CallContext child;
        try {
            life.check(context);
            child = context.child(timeout);
        } catch (BusinessException failure) {
            result.completeExceptionally(failure);
            return result;
        }
        AtomicBoolean started = new AtomicBoolean();
        final AutoCloseable registration;
        try {
            registration = life.register(() -> {
                result.completeExceptionally(error("CLIENT_CLOSED", started.get(), child));
                child.cancel();
            });
        } catch (BusinessException failure) {
            child.close();
            result.completeExceptionally(failure);
            return result;
        }
        AutoCloseable cancellation = child.onCancel(() -> result.completeExceptionally(error(
                life.isClosed() ? "CLIENT_CLOSED"
                        : child.remainingNanos() == 0 ? "TIMEOUT" : "CANCELLED", started.get(), child)));
        final ScheduledFuture<?> deadline;
        try {
            deadline = timer.schedule(() -> {
                result.completeExceptionally(error("TIMEOUT", started.get(), child));
                child.cancel();
            }, child.remainingNanos(), TimeUnit.NANOSECONDS);
        } catch (RejectedExecutionException failure) {
            close(cancellation);
            close(registration);
            child.close();
            result.completeExceptionally(error("CLIENT_CLOSED", false, child));
            return result;
        }
        result.whenComplete((value, failure) -> {
            deadline.cancel(false);
            close(cancellation);
            close(registration);
            child.close();
        });
        try {
            calls.execute(() -> {
                try {
                    if (result.isDone()) return;
                    life.check(child);
                    started.set(true);
                    T value = operation.apply(child);
                    life.check(child);
                    result.complete(value);
                } catch (BusinessException failure) {
                    result.completeExceptionally(failure);
                } catch (Exception failure) {
                    result.completeExceptionally(error("PROTOCOL_ERROR", started.get(), child));
                } finally {
                    child.close();
                }
            });
        } catch (RejectedExecutionException failure) {
            result.completeExceptionally(error(life.isClosed() ? "CLIENT_CLOSED" : "OVERLOADED", false, child));
            child.close();
        }
        return result;
    }

    private static BusinessException error(String code, boolean started, CallContext context) {
        return new BusinessException(code, started ? "unknown" : "not_started", false, context.getTraceId());
    }

    private static void close(AutoCloseable value) {
        try { value.close(); } catch (Exception ignored) { }
    }

    @Override public void close() {
        life.close();
        calls.shutdownNow();
        timer.shutdownNow();
    }
}
