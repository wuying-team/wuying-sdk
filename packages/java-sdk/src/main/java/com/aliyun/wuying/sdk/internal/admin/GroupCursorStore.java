package com.aliyun.wuying.sdk.internal.admin;

import java.util.Optional;

/**
 * Caller-owned durable cursor storage. The SDK commits only after a handler returns successfully.
 *
 * <p>Multi-writer/transaction semantics are not frozen in J0; callers must avoid concurrent writers
 * for the same {@link CursorKey}. The SDK never deletes cursors.
 */
public interface GroupCursorStore {

    Optional<Long> load(CursorKey key) throws Exception;

    void save(CursorKey key, long committedSeq) throws Exception;
}
