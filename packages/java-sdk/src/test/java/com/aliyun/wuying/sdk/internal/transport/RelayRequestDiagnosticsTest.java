package com.aliyun.wuying.sdk.internal.transport;

import static org.junit.jupiter.api.Assertions.*;
import com.aliyun.wuying.sdk.config.Logger;
import org.junit.jupiter.api.Test;
import java.lang.reflect.Field;
import java.util.concurrent.*;

class RelayRequestDiagnosticsTest {
    @Test void slowLoggerIsIsolatedByBoundedQueueAndDisabledSinkDoesNotRun() throws Exception {
        CountDownLatch entered = new CountDownLatch(1), release = new CountDownLatch(1);
        Logger slow = new Logger() {
            public void info(String m, Object... v) { }
            public void warn(String m, Object... v) { }
            public void error(String m, Object... v) { }
            public void debug(String m, Object... v) {
                entered.countDown();
                try { release.await(10, TimeUnit.SECONDS); }
                catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
            }
        };
        try (RelayRequestDiagnostics diagnostics = new RelayRequestDiagnostics(true, slow);
                RelayRequestDiagnostics disabled = new RelayRequestDiagnostics(false, slow)) {
            assertNull(disabled.create("none", "", "", 1));
            RelayRequestDiagnostics.Trace trace = diagnostics.create("request", "session", "instance", 1);
            assertTrue(entered.await(3, TimeUnit.SECONDS));
            for (int i = 0; i < 2000; i++) trace.emit("enqueued", false);
            Field f = RelayRequestDiagnostics.class.getDeclaredField("output"); f.setAccessible(true);
            ThreadPoolExecutor worker = (ThreadPoolExecutor)f.get(diagnostics);
            assertEquals(128, worker.getQueue().size());
            assertEquals(1, worker.getActiveCount());
        } finally { release.countDown(); }
    }
}
