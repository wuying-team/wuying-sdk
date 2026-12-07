package com.aliyun.wuying.sdk.model;

/** Optional GetAuthCode fields, preserving the Node POP request contract. */
public final class GetAuthCodeParams {
    public String endUserId, externalUserId, policy, tokenType;
    public boolean autoCreateUser;
    @Override public String toString() { return "GetAuthCodeParams[redacted]"; }
}
