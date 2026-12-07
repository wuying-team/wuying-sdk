package com.aliyun.wuying.sdk.internal.business;
import com.aliyun.wuying.sdk.*;
import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.ClientEnvironment;
import com.aliyun.wuying.sdk.model.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import java.nio.file.Path;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import static org.junit.jupiter.api.Assertions.*;
class BusinessConcurrencyTest {
    @TempDir Path temp;
    BusinessService service() { return new BusinessService(ClientOptions.builder().loginToken("fake").sessionId("fake").endUserId("fake").build(),SdkConfig.builder().dataPath(temp.resolve("db")).build(),new ClientEnvironment()); }
    static void await(CountDownLatch latch) { try { assertTrue(latch.await(10,TimeUnit.SECONDS)); } catch (InterruptedException e) { Thread.currentThread().interrupt(); } }
    @Test void queuedCancellationCompletesBeforeAnyWorkerIsReleased() throws Exception {
        try (BusinessService service = service(); CallContext scope = CallContext.defaults(); CallContext queued = CallContext.defaults()) { CountDownLatch occupied = new CountDownLatch(8), release = new CountDownLatch(1); List<CompletionStage<Void>> tasks = new ArrayList<>();
            try { for (int n=0;n<8;n++) { tasks.add(service.submit(scope,c -> { occupied.countDown(); await(release); return null; })); } assertTrue(occupied.await(5,TimeUnit.SECONDS)); CompletionStage<Void> waiting = service.submit(queued,c -> { fail("Cancelled queued operation executed"); return null; }); queued.cancel(); ExecutionException failure = assertThrows(ExecutionException.class,() -> waiting.toCompletableFuture().get(1,TimeUnit.SECONDS)); assertEquals("CANCELLED",BusinessService.unwrap(failure).getCode()); }
            finally { release.countDown(); for (CompletionStage<Void> task : tasks) { task.toCompletableFuture().get(5,TimeUnit.SECONDS); } }
        }
    }
    @Test void fourSlowObserversDoNotBlockIndependentObserverOrInternalFlow() throws Exception {
        try (BusinessService service = service(); CallContext context = CallContext.defaults()) { CountDownLatch blocked = new CountDownLatch(4), release = new CountDownLatch(1), delivered = new CountDownLatch(1); List<Subscription> subscriptions = new ArrayList<>();
            try { for (int n=0;n<4;n++) { subscriptions.add(service.observe(context,c -> BusinessService.snapshot("slow",BusinessService.projection("ready","complete","g","1")),new com.aliyun.wuying.sdk.model.SubscriptionListener<String>() { public void onSnapshot(Snapshot<String> snapshot) { blocked.countDown(); await(release); } public void onError(BusinessException error) { fail(error.getCode()); } })); } assertTrue(blocked.await(5,TimeUnit.SECONDS)); subscriptions.add(service.observe(context,c -> BusinessService.snapshot("fast",BusinessService.projection("ready","complete","g","1")),new com.aliyun.wuying.sdk.model.SubscriptionListener<String>() { public void onSnapshot(Snapshot<String> snapshot) { delivered.countDown(); } public void onError(BusinessException error) { fail(error.getCode()); } })); assertTrue(delivered.await(2,TimeUnit.SECONDS)); }
            finally { release.countDown(); for (Subscription subscription : subscriptions) { subscription.unsubscribe(); } }
        }
    }
    @Test void cancelledDuringObserveInstallationDoesNotRetainPeriodicTimers() throws Exception {
        try (BusinessService service = service()) { for (int n=0;n<200;n++) { CallContext context = CallContext.defaults(); Thread cancel = new Thread(context::cancel); cancel.start(); try { Subscription subscription = service.observe(context,c -> BusinessService.snapshot("data",BusinessService.projection("ready","complete","g","1")),new com.aliyun.wuying.sdk.model.SubscriptionListener<String>() { public void onSnapshot(Snapshot<String> snapshot) { } public void onError(BusinessException error) { } }); subscription.unsubscribe(); } catch (BusinessException e) { assertTrue(Arrays.asList("CANCELLED","OVERLOADED").contains(e.getCode())); } cancel.join(); }
            assertTrue(service.timer.getQueue().isEmpty());
        }
    }
    @Test void localContextCleanupDoesNotOverwriteOperationFailure() throws Exception { try (BusinessService service = service(); CallContext context = CallContext.defaults()) { CompletionStage<Void> result = service.submit(context,c -> { throw new BusinessException("BUSINESS_REJECTED","confirmed"); }); ExecutionException error = assertThrows(ExecutionException.class,() -> result.toCompletableFuture().get(2,TimeUnit.SECONDS)); assertEquals("BUSINESS_REJECTED",BusinessService.unwrap(error).getCode()); } }
    @Test void saturatedQueuePreservesOverloadedFailure() throws Exception {
        try(BusinessService service=service(); CallContext ctx=CallContext.defaults()) { CountDownLatch entered=new CountDownLatch(8), release=new CountDownLatch(1); List<CompletionStage<Void>> tasks=new ArrayList<>();
            try { for(int n=0;n<8;n++) { tasks.add(service.submit(ctx,c -> { entered.countDown(); await(release); return null; })); } assertTrue(entered.await(5,TimeUnit.SECONDS)); for(int n=0;n<128;n++) { tasks.add(service.submit(ctx,c -> null)); } ExecutionException error=assertThrows(ExecutionException.class,() -> service.submit(ctx,c -> null).toCompletableFuture().get(1,TimeUnit.SECONDS)); assertEquals("OVERLOADED",BusinessService.unwrap(error).getCode()); }
            finally { release.countDown(); for(CompletionStage<Void> task:tasks) { task.toCompletableFuture().get(5,TimeUnit.SECONDS); } }
        }
    }

}
