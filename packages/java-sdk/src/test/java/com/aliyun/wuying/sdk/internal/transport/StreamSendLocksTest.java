package com.aliyun.wuying.sdk.internal.transport;
import com.aliyun.wuying.sdk.*;
import com.aliyun.wuying.sdk.internal.Lifetime;
import org.junit.jupiter.api.Test;
import java.time.Duration;
import java.util.concurrent.*;
import static org.junit.jupiter.api.Assertions.*;
class StreamSendLocksTest {
    @Test void oneStreamHoldsGateThroughExchangeWhileOtherStreamsRemainIndependent() throws Exception {
        StreamSendLocks locks=new StreamSendLocks(); Lifetime life=new Lifetime(); ExecutorService executor=Executors.newFixedThreadPool(2); CountDownLatch attempted=new CountDownLatch(1), acquired=new CountDownLatch(1);
        try(CallContext context=CallContext.defaults(); AutoCloseable first=locks.acquire(context,"group-stream",life)) {
            Future<?> second=executor.submit(() -> { attempted.countDown(); try(AutoCloseable ignored=locks.acquire(context,"group-stream",life)) { acquired.countDown(); } catch(Exception e) { throw new AssertionError(e); } }); assertTrue(attempted.await(1,TimeUnit.SECONDS));
            try(AutoCloseable independent=locks.acquire(context,"different-stream",life)) { assertEquals(1,acquired.getCount()); }
            first.close(); assertTrue(acquired.await(1,TimeUnit.SECONDS)); second.get(1,TimeUnit.SECONDS);
        } finally { executor.shutdownNow(); life.close(); }
    }
}
