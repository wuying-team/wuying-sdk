package com.aliyun.wuying.sdk.internal.admin;

/** Definite server-side publish rejection categories. */
public enum PublishRejectionCode {
    GROUP_CLOSED,
    GROUP_NOT_READY,
    GROUP_UNSUPPORTED,
    AUTHORIZATION_DENIED,
    AUTHORIZATION_UNAVAILABLE,
    TARGET_USER_NOT_ASSOCIATED,
    INVALID_REQUEST,
    OTHER
}
