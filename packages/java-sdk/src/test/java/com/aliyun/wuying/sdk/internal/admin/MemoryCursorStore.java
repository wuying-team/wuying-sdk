package com.aliyun.wuying.sdk.internal.admin;

import java.io.IOException;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;

final class MemoryCursorStore implements GroupCursorStore {

    final ConcurrentHashMap<CursorKey, Long> values = new ConcurrentHashMap<>();
    final CopyOnWriteArrayList<CursorKey> loadedKeys = new CopyOnWriteArrayList<>();
    final AtomicInteger saveCount = new AtomicInteger();
    volatile boolean failLoads;
    volatile boolean failSaves;

    @Override
    public Optional<Long> load(CursorKey key) throws Exception {
        loadedKeys.add(key);
        if (failLoads) {
            throw new IOException("load failed");
        }
        return Optional.ofNullable(values.get(key));
    }

    @Override
    public void save(CursorKey key, long committedSeq) throws Exception {
        if (failSaves) {
            throw new IOException("save failed");
        }
        values.put(key, committedSeq);
        saveCount.incrementAndGet();
    }

    Long value(String namespace, String targetUserId, String groupId) {
        return values.get(new CursorKey(namespace, targetUserId, groupId));
    }
}
