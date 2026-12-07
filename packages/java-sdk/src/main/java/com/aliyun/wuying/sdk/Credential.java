package com.aliyun.wuying.sdk;

import com.aliyun.wuying.sdk.model.AuthType;
import com.aliyun.wuying.sdk.model.PermissionLevel;
import java.util.Map;
import java.util.concurrent.CompletionStage;

/** Ordinary login contract. JVM requests carry their credentials through their owning transport. */
public interface Credential extends AutoCloseable {
    AuthType type();
    PermissionLevel permissionLevel();
    CompletionStage<Void> signRequest(Map<String, String> headers, CallContext context);
    boolean isExpired();
    CompletionStage<Void> refresh(CallContext context);
    CompletionStage<Void> waitForReady(CallContext context);
    String getLoginToken();
    String getSessionId();
    String getEndUserId();
    String getLoginRegionId();
    @Override void close();
}
