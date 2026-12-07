package com.aliyun.wuying.sdk.internal.admin;

public enum SubscriptionStopReason {
    UNSUBSCRIBED,
    CLIENT_CLOSED,
    AUTHORIZATION_REVOKED,
    AUTHORIZATION_UNAVAILABLE,
    GROUP_CLOSED,
    GROUP_UNSUPPORTED,
    SERVER_CLOSED,
    TRANSPORT_ERROR,
    PROTOCOL_ERROR,
    /** Local bounded event queue or pending buffer limit was exceeded. */
    LOCAL_OVERFLOW
}
