package com.aliyun.wuying.sdk.internal.admin;

/** One logical subscription stream. Closing it is idempotent and must not delete any cursor. */
public interface SubscriptionStream extends AutoCloseable {

    @Override
    void close();
}
