package com.aliyun.wuying.sdk.internal.auth;
/** Explicit credential snapshot. Never persist or log this value. */
public final class IMCredentials {
    public String token, imUserId, imApiEndpoint, imWssEndpoint, requestId;
    public long expireSeconds;
    @Override public String toString(){return "IMCredentials[redacted]";}
}
