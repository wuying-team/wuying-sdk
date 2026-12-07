package com.aliyun.wuying.sdk.internal.transport;

import com.aliyun.wuying.sdk.*;
import com.aliyun.wuying.sdk.internal.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.*;

/**
 * One SDK-owned exchange at a time; cancelling a waiter never releases an unsettled network slot.
 */
final class DirectoryRequests implements AutoCloseable {
    interface Exchange {
        JsonNode run(CallContext context, String operation, ObjectNode request, long generation);
    }

    private static final class Job {
        String operation;
        ObjectNode request;
        long generation;
        boolean background;
        CompletableFuture<JsonNode> result = new CompletableFuture<>();
    }

    private final ArrayDeque<Job> queue = new ArrayDeque<>();
    private final ExecutorService worker;
    private final Lifetime life;
    private final LongSupplier generation;
    private final Exchange exchange;
    private boolean active, closed;
    private int foreground;
    private long nextBackground;
    private volatile CallContext current;

    DirectoryRequests(Lifetime life, LongSupplier generation, Exchange exchange) {
        this.life = life;
        this.generation = generation;
        this.exchange = exchange;
        worker =
                Executors.newSingleThreadExecutor(
                        r -> {
                            Thread t = new Thread(r, "wuying-directory-exchanges");
                            t.setDaemon(true);
                            return t;
                        });
    }

    JsonNode call(CallContext context, String operation, ObjectNode request, boolean background) {
        life.check(context);
        if (Json.bytes(request).length > 65536)
            throw new BusinessException("INVALID_ARGUMENT", "not_started");
        Job job = new Job();
        job.operation = operation;
        job.request = request.deepCopy();
        job.generation = generation.getAsLong();
        job.background = background;
        synchronized (this) {
            if (closed) throw new BusinessException("CLIENT_CLOSED", "not_started");
            if (queue.size() >= 64) throw new BusinessException("OVERLOADED", "not_started");
            queue.add(job);
            if (!active) {
                active = true;
                worker.execute(this::drain);
            }
        }
        return Await.get(context, job.result, false);
    }

    private void drain() {
        for (; ; ) {
            Job job;
            synchronized (this) {
                if (closed || queue.isEmpty()) {
                    active = false;
                    return;
                }
                boolean background = foreground >= 8;
                job = null;
                for (Job candidate : queue)
                    if (candidate.background == background) {
                        job = candidate;
                        break;
                    }
                if (job == null) job = queue.peek();
                queue.remove(job);
                foreground = job.background ? 0 : foreground + 1;
            }
            try (CallContext c = CallContext.withTimeout(Duration.ofSeconds(30))) {
                current = c;
                if (job.background) {
                    while (System.nanoTime() < nextBackground) {
                        life.check(c);
                        java.util.concurrent.locks.LockSupport.parkNanos(
                                Math.min(
                                        TimeUnit.MILLISECONDS.toNanos(50),
                                        nextBackground - System.nanoTime()));
                    }
                }
                if (job.generation == 0 || generation.getAsLong() != job.generation)
                    throw new BusinessException("LOCAL_OFFLINE", "not_started");
                JsonNode result = exchange.run(c, job.operation, job.request, job.generation);
                if (generation.getAsLong() != job.generation)
                    throw new BusinessException("LOCAL_OFFLINE", "unknown");
                job.result.complete(result);
            } catch (Throwable e) {
                job.result.completeExceptionally(
                        e instanceof BusinessException
                                ? e
                                : new BusinessException("PROTOCOL_ERROR", "unknown"));
            } finally {
                current = null;
                if (job.background)
                    nextBackground = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(250);
            }
        }
    }

    public synchronized void close() {
        closed = true;
        for (Job job : queue)
            job.result.completeExceptionally(new BusinessException("CLIENT_CLOSED", "not_started"));
        queue.clear();
        CallContext c = current;
        if (c != null) c.cancel();
        worker.shutdownNow();
    }
}
