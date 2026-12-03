package com.aliyun.wuying.sdk;

import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.*;
import com.aliyun.wuying.sdk.internal.auth.Authentication;
import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.internal.http.HttpRpc;
import com.aliyun.wuying.sdk.model.*;
import java.util.Map;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.ScheduledExecutorService;
import java.util.function.Function;

/**
 * Public view of one ordinary Authentication owner, including imported LoginToken mode.
 * Root-client views share that Client's lifetime and never create a second credential cache.
 */
public final class AuthCodeCredential implements Credential {
    private final Authentication auth;
    private final Lifetime life;
    private final BusinessService service;
    private final AsyncCalls calls;
    private final HttpRpc http;
    private final ScheduledExecutorService timer;

    /** Standalone credential, without a business Store or transport connection. */
    public AuthCodeCredential(ClientOptions options) {
        this(options, SdkConfig.builder().build());
    }

    public AuthCodeCredential(ClientOptions options, SdkConfig config) {
        this(options, config, new ClientEnvironment());
    }

    AuthCodeCredential(ClientOptions options, SdkConfig config, ClientEnvironment environment) {
        if (options == null || config == null || environment == null)
            throw new BusinessException("INVALID_ARGUMENT", "not_started");
        if (options.isAdministrator() || config.getAdminIm() != null)
            throw new BusinessException("UNSUPPORTED", "not_started");
        service = null;
        life = new Lifetime();
        http = environment.http(config, life);
        auth = new Authentication(options, config, http, life);
        calls = new AsyncCalls(life, config.getTimeout(), "credential");
        timer = calls.timer;
    }

    AuthCodeCredential(BusinessService service) {
        this.service = service;
        auth = service.auth;
        life = service.life;
        timer = service.timer;
        calls = null;
        http = null;
    }

    private <T> CompletionStage<T> submit(CallContext context, Function<CallContext, T> operation) {
        return service == null ? calls.submit(context, operation) : service.submit(context, operation);
    }

    public AuthType type() { return auth.type(); }
    public PermissionLevel permissionLevel() { life.check(); return PermissionLevel.User; }
    public boolean isExpired() { return auth.isExpired(); }
    public TokenInfo tokenInfo() { return auth.tokenInfo(); }
    public String getAuthCode() { return auth.authCode(); }
    public String getLoginRegionId() { return auth.loginRegionId(); }
    /** Explicit secret export; an uninitialized AuthCode entry returns the empty string. */
    public String getLoginToken() {
        LoginCredentials value = auth.current();
        return value == null ? "" : value.loginToken;
    }
    public String getSessionId() {
        LoginCredentials value = auth.current();
        return value == null ? "" : value.sessionId;
    }
    public String getEndUserId() {
        LoginCredentials value = auth.current();
        return value == null ? "" : value.endUserId;
    }

    public CompletionStage<Void> waitForReady(CallContext context) {
        return submit(context, ctx -> { auth.ready(ctx); return null; });
    }
    public CompletionStage<Void> refresh(CallContext context) {
        return auth.requestRefresh(operation -> submit(context, operation));
    }

    /** Ordinary login credentials do not sign a request or mutate its headers. */
    public CompletionStage<Void> signRequest(Map<String, String> headers, CallContext context) {
        return submit(context, ctx -> {
            if (headers == null) throw new BusinessException("INVALID_ARGUMENT", "not_started");
            return null;
        });
    }
    public CompletionStage<Void> signRequest(CallContext context) {
        return signRequest(java.util.Collections.emptyMap(), context);
    }

    /** Custom exchange callbacks belong only to a standalone credential's owner. */
    public void setTokenRefresher(TokenRefresher refresher) {
        standalone();
        auth.setTokenRefresher(refresher);
    }
    public void setLoginTokenRefresher(LoginTokenRefresher refresher) {
        standalone();
        auth.setLoginTokenRefresher(refresher);
    }
    private void standalone() {
        life.check();
        if (service != null) throw new BusinessException("UNSUPPORTED", "not_started");
    }

    /** Replacement uses the same remote IM-identity verification as WuyingClient. */
    public CompletionStage<Void> replaceImportedLogin(LoginCredentials value, CallContext context) {
        return submit(context, ctx -> {
            if (value == null) throw new BusinessException("INVALID_ARGUMENT", "not_started");
            auth.updateLoginCredentials(ctx, ClientOptions.builder()
                    .loginToken(value.loginToken).sessionId(value.sessionId)
                    .endUserId(value.endUserId).loginRegionId(auth.loginRegionId()).build());
            return null;
        });
    }

    /** The supplied context bounds both initial readiness and the refresh timer lifetime. */
    public CompletionStage<Void> startAutoRefresh(CallContext context) {
        return submit(context, ctx -> auth.type()).thenCompose(type -> {
            CompletionStage<Void> initial = type == AuthType.AuthCode ? refresh(context)
                    : java.util.concurrent.CompletableFuture.completedFuture(null);
            return initial.thenCompose(value -> submit(context, ctx -> {
                auth.startAutoRefresh(context, timer, this::refresh);
                return null;
            }));
        });
    }
    public void stopAutoRefresh() { auth.stopAutoRefresh(); }
    public void dispose() { close(); }

    /** Closing a root-client view closes that shared Client lifetime. */
    @Override public void close() {
        if (service != null) service.close();
        else { calls.close(); http.close(); }
    }
    @Override public String toString() { return "AuthCodeCredential[redacted]"; }
}
