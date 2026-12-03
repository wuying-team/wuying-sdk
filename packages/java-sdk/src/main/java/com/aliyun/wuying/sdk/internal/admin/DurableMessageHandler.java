package com.aliyun.wuying.sdk.internal.admin;

/**
 * Business delivery callback. Normal return means success and allows the per-group cursor to
 * advance. Any exception pauses only that group; the message and later messages remain buffered.
 */
@FunctionalInterface
public interface DurableMessageHandler {

    void onDurableMessage(DurableMessage message) throws Exception;
}
