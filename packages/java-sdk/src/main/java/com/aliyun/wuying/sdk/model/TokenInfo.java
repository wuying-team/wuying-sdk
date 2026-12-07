package com.aliyun.wuying.sdk.model;
import java.time.Instant;
/** Redacted local metadata. An unknown expiry is represented by the epoch, matching Node. */
public final class TokenInfo {
    public String sessionId, endUserId, loginTokenPrefix;
    public Instant expiresAt;
    public boolean isExpired;
    @Override public String toString() { return "TokenInfo[redacted]"; }
}
