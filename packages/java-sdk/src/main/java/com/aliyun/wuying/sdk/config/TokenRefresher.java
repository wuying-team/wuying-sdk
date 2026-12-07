package com.aliyun.wuying.sdk.config;
import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.model.LoginCredentials;
import java.util.concurrent.CompletionStage;
/** Standalone credential's initial AuthCode exchange, returning the ready login tuple. */
@FunctionalInterface
public interface TokenRefresher {
    CompletionStage<LoginCredentials> refresh(CallContext context, String authCode);
}
