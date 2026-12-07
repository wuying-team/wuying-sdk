package com.aliyun.wuying.sdk.manager;

import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.CallContext;
import java.time.Duration;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;

class NativeStreamBudgetTest {
  @Test
  void preservesOriginalHourObservationAndCallerShorterDeadline() {
    try (CallContext parent = CallContext.withTimeout(Duration.ofHours(1));
        CallContext stream = NativeStreamBudget.context(parent)) {
      assertTrue(stream.remainingNanos() > TimeUnit.MINUTES.toNanos(59));
      assertTrue(stream.remainingNanos() <= TimeUnit.HOURS.toNanos(1));
    }
    try (CallContext parent = CallContext.withTimeout(Duration.ofSeconds(5));
        CallContext stream = NativeStreamBudget.context(parent)) {
      assertTrue(stream.remainingNanos() <= TimeUnit.SECONDS.toNanos(5));
      parent.cancel();
      assertTrue(stream.isCancelled());
    }
  }
}
