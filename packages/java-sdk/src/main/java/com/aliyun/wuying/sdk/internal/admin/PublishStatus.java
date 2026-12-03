package com.aliyun.wuying.sdk.internal.admin;

/**
 * Durable publish outcome.
 *
 * <p>{@code ACCEPTED} means IM accepted the request, not that it is persisted or delivered.
 * {@code UNKNOWN} means the caller must retain the original request and may re-submit it with the
 * same {@code clientMessageId}.
 */
public enum PublishStatus {
    ACCEPTED,
    PERSISTED,
    UNKNOWN,
    REJECTED
}
