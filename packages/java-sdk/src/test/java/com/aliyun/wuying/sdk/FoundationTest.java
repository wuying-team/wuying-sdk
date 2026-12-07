package com.aliyun.wuying.sdk;

import com.aliyun.wuying.sdk.config.ClientOptions;
import com.aliyun.wuying.sdk.config.SdkConfig;
import com.aliyun.wuying.sdk.model.BusinessException;
import java.io.DataInputStream;
import java.time.Duration;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class FoundationTest {
    @Test void packagedSdkUsesJava8Bytecode() throws Exception {
        try (DataInputStream in = new DataInputStream(CallContext.class.getResourceAsStream("/com/aliyun/wuying/sdk/CallContext.class"))) {
            assertEquals(0xCAFEBABE, in.readInt());
            in.readUnsignedShort();
            assertEquals(52, in.readUnsignedShort());
        }
    }

    @Test void bothRuntimeJobsMustUseTheRequestedJvm() {
        String expected = System.getProperty("wuying.expectedJava");
        if (expected != null) {
            String actual = System.getProperty("java.specification.version");
            assertEquals("8".equals(expected) ? "1.8" : expected, actual);
        }
    }

    @Test void transitiveRuntimeDependenciesCanLoadOnThisJvm() throws Exception {
        assertNotNull(new com.fasterxml.jackson.databind.ObjectMapper());
        okhttp3.OkHttpClient client = new okhttp3.OkHttpClient();
        client.connectionPool().evictAll();
        client.dispatcher().executorService().shutdown();
        assertNotNull(Class.forName("org.sqlite.JDBC"));
        try (java.sql.Connection db = java.sql.DriverManager.getConnection("jdbc:sqlite::memory:");
             java.sql.Statement statement = db.createStatement();
             java.sql.ResultSet result = statement.executeQuery("SELECT 1")) {
            assertTrue(result.next()); assertEquals(1, result.getInt(1));
        }
    }

    @Test void credentialsAreValidatedAndRedacted() {
        BusinessException e = assertThrows(BusinessException.class,
                () -> ClientOptions.builder().loginToken("secret").build());
        assertEquals("INVALID_ARGUMENT", e.getCode());
        assertFalse(e.toString().contains("secret"));
        ClientOptions opts = ClientOptions.builder().authCode("sensitive-code").build();
        assertFalse(opts.toString().contains("sensitive-code"));
        ClientOptions seeded = ClientOptions.builder().loginToken("token").sessionId("s").endUserId("u").build();
        assertEquals("s", seeded.getSessionId());
    }

    @Test void endpointsFailClosedWithoutSendingRequests() {
        assertThrows(BusinessException.class, () -> SdkConfig.builder().appStreamEndpoint(null).build());
        assertThrows(BusinessException.class, () -> SdkConfig.builder().appStreamEndpoint("http://example.com").build());
        assertThrows(BusinessException.class, () -> SdkConfig.builder().appStreamEndpoint("https://user:secret@example.com").build());
        assertThrows(BusinessException.class, () -> SdkConfig.builder().appStreamEndpoint("https://example.com/?token=secret").build());
        assertThrows(BusinessException.class, () -> SdkConfig.builder().clientId("has space").build());
        assertEquals("my-app", SdkConfig.builder().clientId("my-app").build().getClientId());
    }

    @Test void localCancellationIsIdempotentAndIsolatesCleanupFailures() throws Exception {
        CallContext ctx = CallContext.withTimeout(Duration.ofMinutes(1));
        AtomicInteger calls = new AtomicInteger();
        ctx.onCancel(() -> { throw new IllegalStateException("isolated"); });
        ctx.onCancel(calls::incrementAndGet);
        AutoCloseable removed = ctx.onCancel(() -> calls.addAndGet(100));
        removed.close();
        ctx.cancel(); ctx.cancel();
        ctx.onCancel(calls::incrementAndGet);
        assertEquals(2, calls.get());
        assertEquals("not_started", assertThrows(BusinessException.class, () -> ctx.check(false)).getOutcome());
        assertEquals("unknown", assertThrows(BusinessException.class, () -> ctx.check(true)).getOutcome());
    }

    @Test void concurrentRegistrationAndCancellationDoesNotLoseOrRepeatHooks() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(4);
        try {
            for (int round = 0; round < 100; round++) {
                CallContext ctx = CallContext.defaults();
                CountDownLatch done = new CountDownLatch(3);
                AtomicInteger calls = new AtomicInteger();
                pool.execute(() -> { ctx.onCancel(calls::incrementAndGet); done.countDown(); });
                pool.execute(() -> { ctx.onCancel(calls::incrementAndGet); done.countDown(); });
                pool.execute(() -> { ctx.cancel(); done.countDown(); });
                assertTrue(done.await(5, TimeUnit.SECONDS));
                ctx.cancel();
                assertEquals(2, calls.get());
            }
        } finally { pool.shutdownNow(); }
    }

    @Test void expiredAndHugeDeadlinesAreHandledWithoutOverflow() {
        assertThrows(BusinessException.class, () -> CallContext.withTimeout(Duration.ZERO));
        CallContext expired = CallContext.withTimeout(Duration.ofNanos(1));
        assertEquals("TIMEOUT", assertThrows(BusinessException.class, () -> expired.check(false)).getCode());
        assertTrue(CallContext.withTimeout(Duration.ofSeconds(Long.MAX_VALUE)).remainingNanos() > 0);
    }    @org.junit.jupiter.api.Test void rawStreamSubscriptionsAreBoundedAndExpireLocally() throws Exception {
        java.nio.file.Path directory=java.nio.file.Files.createTempDirectory("wuying-stream-outlet-");
        try(WuyingClient client=new WuyingClient(com.aliyun.wuying.sdk.config.ClientOptions.builder().loginToken("fake").sessionId("s").endUserId("u").build(),com.aliyun.wuying.sdk.config.SdkConfig.builder().dataPath(directory.resolve("store.db")).streamingEnabled(true).build()); CallContext shortLife=CallContext.withTimeout(java.time.Duration.ofSeconds(3)); CallContext live=CallContext.defaults()) {
            java.util.List<com.aliyun.wuying.sdk.model.Subscription> subscriptions=new java.util.ArrayList<>(); for(int n=0;n<128;n++) { subscriptions.add(client.subscribeStreamEvents(shortLife,event -> { })); }
            org.junit.jupiter.api.Assertions.assertThrows(com.aliyun.wuying.sdk.model.BusinessException.class,() -> client.subscribeStreamEvents(live,event -> { })); long until=System.nanoTime()+java.util.concurrent.TimeUnit.SECONDS.toNanos(5); boolean released=false; while(System.nanoTime()<until) { try { com.aliyun.wuying.sdk.model.Subscription next=client.subscribeStreamEvents(live,event -> { }); next.unsubscribe(); released=true; break; } catch(com.aliyun.wuying.sdk.model.BusinessException e) { java.util.concurrent.locks.LockSupport.parkNanos(1000000); } } org.junit.jupiter.api.Assertions.assertTrue(released); subscriptions.forEach(com.aliyun.wuying.sdk.model.Subscription::unsubscribe);
        } finally { try(java.util.stream.Stream<java.nio.file.Path> paths=java.nio.file.Files.walk(directory)) { paths.sorted(java.util.Comparator.reverseOrder()).forEach(path -> { try { java.nio.file.Files.delete(path); } catch(java.io.IOException e) { throw new java.io.UncheckedIOException(e); } }); } }
    }

}
