package com.aliyun.wuying.sdk.internal.business;

import java.util.*;
import java.util.concurrent.*;
import java.util.function.*;

/** SDK-owned lease probes; no route copies, request replay, or work on the SDK timer. */
final class NativeRuntimeHeartbeat<T> implements AutoCloseable {
  static final int MAX_TARGETS = 32;
  private final Set<T> active = ConcurrentHashMap.newKeySet();
  private final ThreadPoolExecutor workers =
      new ThreadPoolExecutor(
          0,
          MAX_TARGETS,
          30,
          TimeUnit.SECONDS,
          new SynchronousQueue<>(),
          r -> {
            Thread t = new Thread(r, "wuying-runtime-lease");
            t.setDaemon(true);
            return t;
          });
  private final Predicate<T> current;
  private final Consumer<T> probe, invalidate;
  private volatile boolean closed;

  NativeRuntimeHeartbeat(Predicate<T> current, Consumer<T> probe, Consumer<T> invalidate) {
    this.current = current;
    this.probe = probe;
    this.invalidate = invalidate;
  }

  void tick(Collection<T> targets) {
    if (closed) return;
    for (T target : targets) {
      if (closed) return;
      if (!active.add(target)) continue;
      try {
        workers.execute(
            () -> {
              try {
                if (closed) return;
                if (!current.test(target)) {
                  invalidate.accept(target);
                  return;
                }
                probe.accept(target);
              } catch (RuntimeException failure) {
                if (!closed) invalidate.accept(target);
              } finally {
                active.remove(target);
              }
            });
      } catch (RejectedExecutionException busy) {
        active.remove(target);
      }
    }
  }

  public void close() {
    closed = true;
    workers.shutdownNow();
    active.clear();
  }
}
