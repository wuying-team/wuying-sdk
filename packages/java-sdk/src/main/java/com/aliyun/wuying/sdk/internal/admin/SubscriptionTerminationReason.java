package com.aliyun.wuying.sdk.internal.admin;

/** Server/transport-declared terminal conditions for one logical group subscription. */
public enum SubscriptionTerminationReason {
    AUTHORIZATION_REVOKED,
    GROUP_CLOSED,
    GROUP_UNSUPPORTED,
    SERVER_CLOSED
}
