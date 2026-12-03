package com.aliyun.wuying.sdk.internal.admin;

import java.util.Objects;

/**
 * Typed SDK failure. Server authorization outcomes and transport failures are mapped into distinct
 * codes so callers never have to parse free-form messages.
 */
public final class AdminSdkException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    public enum ErrorCode {
        INVALID_ARGUMENT,
        CLIENT_CLOSED,
        CANCELLED,
        TIMEOUT,
        TOKEN_UNAVAILABLE,
        CURSOR_STORE_REQUIRED,
        CURSOR_LOAD_FAILED,
        CURSOR_SAVE_FAILED,
        TRANSPORT_ERROR,
        AUTHORIZATION_DENIED,
        AUTHORIZATION_UNAVAILABLE,
        GROUP_CLOSED,
        GROUP_NOT_READY,
        GROUP_NOT_FOUND,
        GROUP_UNSUPPORTED,
        TARGET_USER_NOT_ASSOCIATED,
        HISTORY_SNAPSHOT_MISMATCH,
        HISTORY_PAGE_VIOLATION,
        GAP_UNRESOLVED,
        PROTOCOL_VIOLATION,
        SUBSCRIPTION_ALREADY_EXISTS,
        SUBSCRIPTION_LIMIT_REACHED,
        SUBSCRIPTION_NOT_OWNED,
        SUBSCRIPTION_NOT_PAUSED,
        SUBSCRIPTION_STOPPED
    }

    private final ErrorCode code;
    private final boolean retryable;

    public AdminSdkException(ErrorCode code, String message) {
        this(code, message, false, null);
    }

    public AdminSdkException(ErrorCode code, String message, boolean retryable) {
        this(code, message, retryable, null);
    }

    public AdminSdkException(ErrorCode code, String message, boolean retryable, Throwable cause) {
        super(message, cause);
        this.code = Objects.requireNonNull(code, "code");
        this.retryable = retryable;
    }

    public ErrorCode code() {
        return code;
    }

    public boolean retryable() {
        return retryable;
    }
}
