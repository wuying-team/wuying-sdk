package com.aliyun.wuying.sdk.model;

/** Releases local observation; never cancels remote execution. */
public interface Subscription extends AutoCloseable {
    void unsubscribe();
    @Override default void close() { unsubscribe(); }
}
