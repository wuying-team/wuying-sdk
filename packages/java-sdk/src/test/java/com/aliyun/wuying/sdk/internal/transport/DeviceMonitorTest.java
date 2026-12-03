package com.aliyun.wuying.sdk.internal.transport;
import com.aliyun.wuying.sdk.*;
import com.aliyun.wuying.sdk.internal.protocol.JsonValues;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
class DeviceMonitorTest {
 static class Timer extends ScheduledThreadPoolExecutor { Runnable poll; ScheduledFuture<?> scheduled; Timer() { super(1); } @Override public ScheduledFuture<?> scheduleWithFixedDelay(Runnable command,long delay,long interval,TimeUnit unit) { poll=command; return scheduled=super.scheduleWithFixedDelay(command,1,1,TimeUnit.DAYS); } }
 @Test void authorizationRevocationEmitsExactlyOneUnknownAndStopsPolling() throws Exception {
  Timer timer=new Timer(); AtomicInteger queries=new AtomicInteger(); List<String> events=new ArrayList<>();
  try(DeviceMonitor monitor=new DeviceMonitor((ctx,ids) -> { if(queries.incrementAndGet()>1) { throw JsonValues.error("FORBIDDEN"); } return JsonValues.object("checkedAtMs",1,"states",Collections.singletonList(JsonValues.object("userId","remote","state","online"))); },Runnable::run,Runnable::run,timer); CallContext ctx=CallContext.defaults()) {
   monitor.update(ctx,Collections.singletonList("remote")); monitor.subscribe(state -> events.add((String)state.get("state"))); monitor.connected(true); timer.poll.run(); assertEquals(Arrays.asList("online","unknown"),events); assertEquals(2,queries.get()); assertTrue(timer.scheduled.isCancelled()); monitor.connected(false); assertEquals(2,events.size());
  } finally { timer.shutdownNow(); }
 }
}
