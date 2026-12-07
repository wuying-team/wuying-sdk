package com.aliyun.wuying.sdk.config;
import com.aliyun.wuying.sdk.CallContext;
import java.util.concurrent.CompletionStage;
/** Standalone credential's subsequent refresh of the same ordinary login identity. */
@FunctionalInterface
public interface LoginTokenRefresher {
    CompletionStage<String> refresh(CallContext context, String sessionId, String endUserId, String loginToken);
}
