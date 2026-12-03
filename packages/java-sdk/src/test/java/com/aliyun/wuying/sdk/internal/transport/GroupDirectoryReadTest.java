package com.aliyun.wuying.sdk.internal.transport;

import static com.aliyun.wuying.sdk.internal.protocol.JsonValues.*;
import static org.junit.jupiter.api.Assertions.*;
import com.aliyun.wuying.sdk.*;
import com.aliyun.wuying.sdk.internal.Lifetime;
import com.aliyun.wuying.sdk.internal.store.*;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import java.math.BigInteger;
import java.nio.file.Path;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;

class GroupDirectoryReadTest {
    @TempDir Path temp;
    JsonNode group() {
        return object("groupId", "agv_cold", "conversationId", "business-cid", "controllerUserId", "machine",
                "status", "ready", "membershipGeneration", 1, "memberRevision", 1,
                "joinedAfterSeq", "0", "persistedSeq", "9", "joinedAtMs", 1);
    }
    GroupDirectory.Listener listener(MessageState state, AtomicInteger cached, AtomicLong generation) {
        return new GroupDirectory.Listener() {
            public void cached(CallContext c, JsonNode group, long gen) {
                state.cache(c, group, () -> gen == generation.get()); cached.incrementAndGet();
            }
            public void removed(CallContext c, String id, BigInteger member, long gen) { fail("Read revoked membership"); }
            public void synchronize(String id, long gen) { fail("Read activated cold history"); }
        };
    }

    @Test void cidLocatorCachesOnlyMetadataAndCannotReopenSameRevokedGeneration() {
        AtomicLong generation = new AtomicLong(1);
        AtomicInteger cached = new AtomicInteger();
        try (Lifetime life = new Lifetime(); Database db = new Database(temp.resolve("metadata.db"));
                CallContext ctx = CallContext.defaults();
                DirectoryRequests requests = new DirectoryRequests(life, generation::get, (c, op, query, gen) -> {
                    assertEquals("resolve_virtual_group_v1", op);
                    assertEquals("business-cid", text(query, "conversationId"));
                    assertFalse(query.has("controllerUserId"));
                    return group();
                })) {
            MessageState state = new MessageState(db, "account");
            try (GroupDirectory directory = new GroupDirectory(requests, db, state, generation::get,
                    life, listener(state, cached, generation), 60000)) {
                directory.resolve(ctx, "business-cid", null);
                assertEquals(1, cached.get());
                assertEquals("deferred", text(state.group("agv_cold"), "state"));
                assertEquals("0", text(state.group("agv_cold"), "receivedSeq"));
                assertEquals("0", text(state.group("agv_cold"), "appliedSeq"));
                state.revoke(ctx, "agv_cold", BigInteger.ONE, () -> true);
                BusinessException failure = assertThrows(BusinessException.class,
                        () -> directory.resolve(ctx, "business-cid", null));
                assertEquals("NOT_VIRTUAL_GROUP_MEMBER", failure.getCode());
                assertEquals(1, cached.get());
                assertEquals("revoked", text(state.group("agv_cold"), "state"));
            }
        }
    }

    @Test void delayedLocatorFromOldConnectionCannotCacheAfterReconnect() throws Exception {
        AtomicLong generation = new AtomicLong(1);
        AtomicInteger cached = new AtomicInteger();
        CountDownLatch entered = new CountDownLatch(1), release = new CountDownLatch(1);
        ExecutorService caller = Executors.newSingleThreadExecutor();
        try (Lifetime life = new Lifetime(); Database db = new Database(temp.resolve("generation.db"));
                CallContext ctx = CallContext.defaults();
                DirectoryRequests requests = new DirectoryRequests(life, generation::get, (c, op, query, gen) -> {
                    entered.countDown();
                    try { assertTrue(release.await(5, TimeUnit.SECONDS)); }
                    catch (InterruptedException e) { throw new AssertionError(e); }
                    return group();
                })) {
            MessageState state = new MessageState(db, "account");
            try (GroupDirectory directory = new GroupDirectory(requests, db, state, generation::get,
                    life, listener(state, cached, generation), 60000)) {
                Future<?> result = caller.submit(() -> directory.resolve(ctx, "business-cid", null));
                assertTrue(entered.await(3, TimeUnit.SECONDS));
                generation.set(2); release.countDown();
                ExecutionException failure = assertThrows(ExecutionException.class, () -> result.get(5, TimeUnit.SECONDS));
                assertTrue(failure.getCause() instanceof BusinessException);
                assertEquals(0, cached.get()); assertNull(state.group("agv_cold"));
            }
        } finally { release.countDown(); caller.shutdownNow(); }
    }
}
