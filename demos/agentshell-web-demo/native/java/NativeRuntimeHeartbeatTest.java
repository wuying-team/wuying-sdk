package com.aliyun.wuying.sdk.internal.business;

import static org.junit.jupiter.api.Assertions.*;

import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import org.junit.jupiter.api.Test;

class NativeRuntimeHeartbeatTest {
  @Test
  void slowTargetsCannotStarveHealthyLeaseAndCloseInterruptsProbes() throws Exception {
    CountDownLatch entered = new CountDownLatch(4),
        release = new CountDownLatch(1),
        healthy = new CountDownLatch(1),
        interrupted = new CountDownLatch(4);
    AtomicInteger count = new AtomicInteger(), invalidated = new AtomicInteger();
    NativeRuntimeHeartbeat<String> leases =
        new NativeRuntimeHeartbeat<>(
            t -> true,
            t -> {
              count.incrementAndGet();
              if (t.equals("healthy")) {
                healthy.countDown();
                return;
              }
              entered.countDown();
              try {
                release.await();
              } catch (InterruptedException e) {
                interrupted.countDown();
                Thread.currentThread().interrupt();
              }
            },
            t -> invalidated.incrementAndGet());
    try {
      leases.tick(Arrays.asList("slow1", "slow2", "slow3", "slow4"));
      assertTrue(entered.await(2, TimeUnit.SECONDS));
      leases.tick(Arrays.asList("slow1", "slow2", "slow3", "slow4", "healthy"));
      assertTrue(healthy.await(2, TimeUnit.SECONDS));
      assertEquals(5, count.get());
    } finally {
      leases.close();
    }
    assertTrue(interrupted.await(2, TimeUnit.SECONDS));
    leases.tick(Collections.singletonList("after-close"));
    assertEquals(5, count.get());
    assertEquals(0, invalidated.get());
  }

  @Test
  void lateFailureCannotInvalidateReplacementOwner() throws Exception {
    Object old = new Object(), replacement = new Object();
    ConcurrentHashMap<String, Object> routes = new ConcurrentHashMap<>();
    routes.put("runtime", old);
    CountDownLatch entered = new CountDownLatch(1),
        release = new CountDownLatch(1),
        done = new CountDownLatch(1);
    try (NativeRuntimeHeartbeat<Object> leases =
        new NativeRuntimeHeartbeat<>(
            t -> routes.get("runtime") == t,
            t -> {
              entered.countDown();
              try {
                release.await();
              } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
              }
              throw new IllegalStateException();
            },
            t -> {
              routes.remove("runtime", t);
              done.countDown();
            })) {
      leases.tick(Collections.singletonList(old));
      assertTrue(entered.await(2, TimeUnit.SECONDS));
      routes.put("runtime", replacement);
      release.countDown();
      assertTrue(done.await(2, TimeUnit.SECONDS));
      assertSame(replacement, routes.get("runtime"));
    }
  }
}
