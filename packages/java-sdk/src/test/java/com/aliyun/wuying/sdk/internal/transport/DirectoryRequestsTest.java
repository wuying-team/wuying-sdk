package com.aliyun.wuying.sdk.internal.transport;

import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.*;
import com.aliyun.wuying.sdk.internal.Lifetime;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.BusinessException;

import org.junit.jupiter.api.*;

import java.time.Duration;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;

class DirectoryRequestsTest {
    @Test
    void cancelledWaiterCannotReleaseNetworkLane() throws Exception {
        CountDownLatch entered = new CountDownLatch(1), release = new CountDownLatch(1);
        AtomicInteger active = new AtomicInteger(),
                peak = new AtomicInteger(),
                calls = new AtomicInteger();
        ExecutorService users = Executors.newFixedThreadPool(2);
        try (Lifetime life = new Lifetime();
                DirectoryRequests lane =
                        new DirectoryRequests(
                                life,
                                () -> 1L,
                                (ctx, op, p, gen) -> {
                                    int n = active.incrementAndGet();
                                    peak.accumulateAndGet(n, Math::max);
                                    int call = calls.incrementAndGet();
                                    try {
                                        if (call == 1) {
                                            entered.countDown();
                                            assertTrue(release.await(3, TimeUnit.SECONDS));
                                        }
                                        return Json.object();
                                    } catch (InterruptedException e) {
                                        throw new AssertionError(e);
                                    } finally {
                                        active.decrementAndGet();
                                    }
                                });
                CallContext shortWait = CallContext.withTimeout(Duration.ofMillis(100));
                CallContext longWait = CallContext.withTimeout(Duration.ofSeconds(4))) {
            Future<?> first =
                    users.submit(
                            () ->
                                    assertThrows(
                                            BusinessException.class,
                                            () ->
                                                    lane.call(
                                                            shortWait,
                                                            "first",
                                                            Json.object(),
                                                            false)));
            assertTrue(entered.await(2, TimeUnit.SECONDS));
            first.get(2, TimeUnit.SECONDS);
            Future<?> second =
                    users.submit(() -> lane.call(longWait, "second", Json.object(), false));
            Thread.sleep(50);
            assertEquals(1, calls.get());
            release.countDown();
            second.get(2, TimeUnit.SECONDS);
            assertEquals(1, peak.get());
            assertEquals(2, calls.get());
        } finally {
            release.countDown();
            users.shutdownNow();
        }
    }

    @Test
    void resultFromOldConnectionGenerationIsRejected() {
        AtomicLong generation = new AtomicLong(1);
        try (Lifetime life = new Lifetime();
                DirectoryRequests lane =
                        new DirectoryRequests(
                                life,
                                generation::get,
                                (c, op, p, g) -> {
                                    generation.incrementAndGet();
                                    return Json.object();
                                });
                CallContext ctx = CallContext.defaults()) {
            assertEquals(
                    "LOCAL_OFFLINE",
                    assertThrows(
                                    BusinessException.class,
                                    () -> lane.call(ctx, "old", Json.object(), false))
                            .getCode());
        }
    }
}
