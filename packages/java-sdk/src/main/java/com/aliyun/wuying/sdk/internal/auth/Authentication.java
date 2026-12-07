package com.aliyun.wuying.sdk.internal.auth;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.config.ClientOptions;
import com.aliyun.wuying.sdk.config.SdkConfig;
import com.aliyun.wuying.sdk.config.TokenRefresher;
import com.aliyun.wuying.sdk.config.LoginTokenRefresher;
import com.aliyun.wuying.sdk.internal.Await;
import com.aliyun.wuying.sdk.internal.Lifetime;
import com.aliyun.wuying.sdk.internal.http.HttpRpc;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;

import java.net.URI;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Function;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;

/** Instance-owned login tuple and IM identity; no credential is persisted. */
public final class Authentication {
    private final ClientOptions options;
    private final SdkConfig config;
    private final HttpRpc http;
    private final Lifetime life;
    private final ReentrantLock lock = new ReentrantLock();
    private final Object stateFence = new Object();
    private final Object refreshFence = new Object();
    private CompletableFuture<Void> refreshFlight;
    private volatile LoginCredentials login;
    private String owner;
    private URI ownerGateway, ownerApi, ownerWs;
    private volatile boolean invalid, ready;
    private volatile Instant expiresAt;
    private long refreshDue;
    private volatile long revision;
    private boolean passwordAttempted;
    private volatile TokenRefresher tokenRefresher;
    private volatile LoginTokenRefresher loginTokenRefresher;
    private ScheduledFuture<?> autoRefresh, autoExpiry;
    private AutoCloseable autoCancellation;
    private final AtomicBoolean autoRunning = new AtomicBoolean();

    public Authentication(ClientOptions options, SdkConfig config, HttpRpc http, Lifetime life) {
        this.options = options;
        this.config = config;
        this.http = http;
        this.life = life;
        if (present(options.getLoginToken())) {
            login = new LoginCredentials(options.getSessionId(), options.getEndUserId(), options.getLoginToken());
            expiry();
            ready = true;
        }
        life.register(this::dispose);
    }

    public static final class Ticket {
        public final String userId, token;
        public final URI gateway;
        public String imApiEndpoint, imWssEndpoint, requestId;
        public long expireSeconds;

        public Ticket(String userId, String token, URI gateway) {
            this.userId = userId;
            this.token = token;
            this.gateway = gateway;
        }

        @Override
        public String toString() {
            return "Ticket[redacted]";
        }
    }

    public Ticket ticket(CallContext ctx) {
        Await.lock(ctx, lock, life);
        try {
            login(ctx);
            JsonNode response =
                    http.call(
                            ctx,
                            config.getAppStreamEndpoint(),
                            "ConsumerUserGetExtToken",
                            "2021-02-20",
                            credentials(true));
            JsonNode info = response.path("TokenInfo");
            String id = required(info, "ImUserId"), imToken = required(info, "Token");
            URI ws = endpoint(info, "ImWssEndpoint", "wss");
            URI api = endpoint(info, "ImApiEndpoint", "https");
            life.check(ctx);
            if (owner != null && !owner.equals(id)) {
                invalid = true;
                life.close();
                throw failure("UNAUTHENTICATED");
            }
            URI gateway = URI.create("https://" + ws.getRawAuthority());
            if (ownerGateway != null && !ownerGateway.equals(gateway)
                    || ownerApi != null && !ownerApi.equals(api)
                    || ownerWs != null && !ownerWs.equals(ws)) {
                invalid = true;
                life.close();
                throw failure("UNAUTHENTICATED");
            }
            owner = id;
            ownerGateway = gateway;
            ownerApi = api;
            ownerWs = ws;
            Ticket ticket = new Ticket(id, imToken, gateway);
            ticket.imWssEndpoint = ws.toString();
            ticket.imApiEndpoint = api.toString();
            ticket.expireSeconds = info.path("ExpireSeconds").asLong();
            ticket.requestId = response.path("RequestId").asText("");
            return ticket;
        } finally {
            lock.unlock();
        }
    }

    public void updateLoginCredentials(CallContext ctx, ClientOptions next) {
        if (next == null
                || options.getLoginToken() == null
                || next.getLoginToken() == null
                || !java.util.Objects.equals(next.getEndUserId(), options.getEndUserId())
                || !normal(next.getLoginRegionId()).equals(normal(options.getLoginRegionId())))
            throw failure("UNAUTHENTICATED");
        if (!lock.tryLock()) throw failure("CONFLICT");
        try {
            life.check(ctx);
            // Bind the existing identity before considering a replacement, using one call budget.
            if (owner == null) ticket(ctx);
            Map<String, String> candidate = new LinkedHashMap<>();
            candidate.put("SessionId", next.getSessionId());
            candidate.put("LoginToken", next.getLoginToken());
            candidate.put("ClientId", config.getClientId());
            candidate.put("ClientType", "1");
            if (next.getLoginRegionId() != null && !next.getLoginRegionId().isEmpty())
                candidate.put("LoginRegionId", next.getLoginRegionId());
            JsonNode reply =
                    http.call(
                                    ctx,
                                    config.getAppStreamEndpoint(),
                                    "ConsumerUserGetExtToken",
                                    "2021-02-20",
                                    candidate)
                            .path("TokenInfo");
            String candidateOwner = required(reply, "ImUserId");
            required(reply, "Token");
            URI ws = endpoint(reply, "ImWssEndpoint", "wss");
            URI api = endpoint(reply, "ImApiEndpoint", "https");
            URI gateway = URI.create("https://" + ws.getRawAuthority());
            if (owner != null && !owner.equals(candidateOwner)
                    || ownerGateway != null && !ownerGateway.equals(gateway)
                    || ownerApi != null && !ownerApi.equals(api)
                    || ownerWs != null && !ownerWs.equals(ws))
                throw failure("UNAUTHENTICATED");
            life.check(ctx);
            accept(ctx, new LoginCredentials(next.getSessionId(), next.getEndUserId(), next.getLoginToken()), true);
            owner = candidateOwner;
            ownerGateway = gateway;
            ownerApi = api;
            ownerWs = ws;
        } finally {
            lock.unlock();
        }
    }

    public JsonNode call(CallContext ctx, String action, Map<String, String> parameters) {
        Await.lock(ctx, lock, life);
        try {
            login(ctx);
            Map<String, String> p = credentials(false);
            p.putAll(parameters);
            Map<String, String> route = new LinkedHashMap<>();
            if (action.equals("GetRuntimeData")) {
                for (String key : new String[] {"RuntimeId", "DataType", "MaxSchemaVersion"}) {
                    route.put(key, p.remove(key));
                }
            }
            return http.call(
                    ctx, config.getAppStreamEndpoint(), action, "2021-09-03", p, route, null, null);
        } finally {
            lock.unlock();
        }
    }

    public JsonNode resource(
            CallContext ctx,
            URI endpoint,
            String action,
            String version,
            Map<String, String> parameters) {
        Await.lock(ctx, lock, life);
        try {
            login(ctx);
            Map<String, String> p = credentials(false);
            p.remove("LoginRegionId");
            p.putAll(parameters);
            return http.call(ctx, endpoint, action, version, p);
        } finally {
            lock.unlock();
        }
    }

    public String endUser(CallContext ctx) {
        Await.lock(ctx, lock, life);
        try {
            login(ctx);
            return login.endUserId;
        } finally {
            lock.unlock();
        }
    }

    public void refresh(CallContext ctx) {
        refresh(ctx, revision);
    }

    /** Reserve the owner flight before entering an API queue, including queued waiters. */
    public CompletionStage<Void> requestRefresh(
            Function<Function<CallContext, Void>, CompletionStage<Void>> submit) {
        synchronized (refreshFence) {
            CompletableFuture<Void> current = refreshFlight;
            if (current != null && current.isDone()) current = null;
            if (current == null) {
                // A login or verified replacement that completes while queued already refreshes
                // this request's observed tuple; do not force another network call afterward.
                long observed = revision;
                CompletionStage<Void> result = submit.apply(ctx -> {
                    refresh(ctx, observed);
                    return null;
                });
                CompletableFuture<Void> flight = result.toCompletableFuture();
                refreshFlight = flight;
                result.whenComplete((value, failure) -> {
                    synchronized (refreshFence) {
                        if (refreshFlight == flight) refreshFlight = null;
                    }
                });
                return result;
            }
            CompletableFuture<Void> flight = current;
            // Each caller retains its own cancellation/deadline. Its local wait never cancels
            // the shared operation, which is bound to the initiating request's context.
            return submit.apply(ctx -> { Await.get(ctx, flight, true); return null; });
        }
    }

    private void refresh(CallContext ctx, long observed) {
        Await.lock(ctx, lock, life);
        try {
            if (observed != revision) return;
            refreshDue = System.nanoTime();
            login(ctx);
        } finally {
            lock.unlock();
        }
    }

    private void login(CallContext ctx) {
        life.check(ctx);
        if (invalid) {
            throw failure("UNAUTHENTICATED");
        }
        if (login != null && System.nanoTime() - refreshDue < 0) {
            return;
        }
        if (login == null) {
            if (options.getOrganizationId() != null) {
                if (passwordAttempted) throw failure("UNAUTHENTICATED");
                passwordAttempted = true;
                Map<String, String> p = new LinkedHashMap<>();
                p.put("LoginIdentifier", options.getOrganizationId());
                p.put("EndUserId", options.getUsername());
                p.put("Password", options.getPassword());
                p.put("ClientId", config.getClientId());
                p.put("CurrentStage", "ADPassword");
                if (present(options.getLoginRegionId())) p.put("RegionId", options.getLoginRegionId());
                JsonNode r;
                try {
                    r = http.call(ctx, config.getAppStreamEndpoint(), "GetLoginToken", "2021-02-20", p);
                } catch (BusinessException e) {
                    life.check(ctx);
                    throw failure("UNAUTHENTICATED");
                } finally { p.clear(); }
                JsonNode next = r.get("NextStage");
                if (next != null && !next.isNull() && (!next.isTextual() || !next.asText().trim().isEmpty()))
                    throw failure("LOGIN_CHALLENGE_REQUIRED");
                String session = required(r, "SessionId"), user = required(r, "EndUserId"), token = required(r, "LoginToken");
                if (!present(session) || !present(user) || !present(token)) throw failure("PROTOCOL_ERROR");
                accept(ctx, new LoginCredentials(session, user, token), true);
                return;
            }
            TokenRefresher custom = tokenRefresher;
            if (custom != null) {
                CompletionStage<LoginCredentials> stage = custom.refresh(ctx, options.getAuthCode());
                if (stage == null) throw failure("PROTOCOL_ERROR");
                LoginCredentials next = Await.get(ctx, stage.toCompletableFuture(), true);
                life.check(ctx);
                if (next == null) throw failure("PROTOCOL_ERROR");
                accept(ctx, next, true);
                return;
            }
            JsonNode r =
                    http.call(
                            ctx,
                            config.getAppStreamEndpoint(),
                            "GetStsToken",
                            "2021-02-20",
                            Collections.singletonMap("AuthCode", options.getAuthCode()));
            JsonNode model = r.path("StsTokenModel");
            // Keep the exchanged tuple on refresh failure; AuthCode may be single use.
            String nextSession = required(model, "SessionId"),
                    nextUser = required(model, "EndUserId"),
                    nextToken = required(model, "LoginToken");
            life.check(ctx);
            accept(ctx, new LoginCredentials(nextSession, nextUser, nextToken), false);
        }
        LoginTokenRefresher custom = loginTokenRefresher;
        if (custom != null) {
            LoginCredentials current = login;
            CompletionStage<String> stage = custom.refresh(ctx, current.sessionId, current.endUserId, current.loginToken);
            if (stage == null) throw failure("PROTOCOL_ERROR");
            String next = Await.get(ctx, stage.toCompletableFuture(), true);
            life.check(ctx);
            if (!present(next)) throw failure("PROTOCOL_ERROR");
            accept(ctx, new LoginCredentials(current.sessionId, current.endUserId, next), true);
            return;
        }
        Map<String, String> p = credentials(false);
        p.remove("LoginRegionId");
        p.put("EndUserId", login.endUserId);
        JsonNode r =
                http.call(ctx, config.getAppStreamEndpoint(), "RefreshLoginToken", "2021-02-20", p);
        String next = required(r, "LoginToken");
        life.check(ctx);
        accept(ctx, new LoginCredentials(login.sessionId, login.endUserId, next), true);
    }

    private Map<String, String> credentials(boolean im) {
        Map<String, String> p = new LinkedHashMap<>();
        p.put("SessionId", login.sessionId);
        p.put("LoginToken", login.loginToken);
        p.put("ClientId", config.getClientId());
        if (im) p.put("ClientType", "1");
        if (present(options.getLoginRegionId())) {
            p.put("LoginRegionId", options.getLoginRegionId());
        }
        return p;
    }

    private void expiry() {
        long nanos;
        try { nanos = config.getAuthCodeRefreshInterval().toNanos(); }
        catch (ArithmeticException ignored) { nanos = Long.MAX_VALUE; }
        refreshDue = System.nanoTime() + nanos;
        if (present(options.getLoginToken())) expiresAt = null;
        else {
            try { expiresAt = Instant.now().plus(config.getLoginTokenDefaultExpiry()); }
            catch (java.time.DateTimeException | ArithmeticException ignored) { expiresAt = Instant.MAX; }
        }
    }

    public void ready(CallContext context) {
        Await.lock(context, lock, life);
        try { if (!ready) login(context); } finally { lock.unlock(); }
    }

    /** Local getters never acquire the network/refresh lock or perform I/O. */
    public LoginCredentials current() { life.check(); return login; }
    public String authCode() { life.check(); return options.getAuthCode() == null ? "" : options.getAuthCode(); }
    public String loginRegionId() { life.check(); return options.getLoginRegionId() == null ? "" : options.getLoginRegionId(); }
    public AuthType type() { life.check(); return present(options.getLoginToken()) ? AuthType.LoginToken : AuthType.AuthCode; }
    public boolean isExpired() { life.check(); Instant value = expiresAt; return value == null || !Instant.now().isBefore(value); }
    public TokenInfo tokenInfo() {
        life.check(); LoginCredentials current = login;
        TokenInfo info = new TokenInfo();
        info.sessionId = current == null ? "" : current.sessionId;
        info.endUserId = current == null ? "" : current.endUserId;
        info.loginTokenPrefix = current == null ? "" : "[REDACTED]";
        Instant value = expiresAt;
        info.expiresAt = value == null ? Instant.EPOCH : value;
        info.isExpired = value == null || !Instant.now().isBefore(value);
        return info;
    }
    public void setTokenRefresher(TokenRefresher value) {
        life.check(); if (value == null) throw failure("INVALID_ARGUMENT"); tokenRefresher = value;
    }
    public void setLoginTokenRefresher(LoginTokenRefresher value) {
        life.check(); if (value == null) throw failure("INVALID_ARGUMENT"); loginTokenRefresher = value;
    }
    public synchronized void startAutoRefresh(CallContext context, ScheduledExecutorService timer,
            Function<CallContext, CompletionStage<Void>> refresh) {
        life.check(context);
        stopAutoRefresh();
        long nanos;
        try { nanos = config.getAuthCodeRefreshInterval().toNanos(); }
        catch (ArithmeticException ignored) { nanos = Long.MAX_VALUE; }
        try {
            autoRefresh = timer.scheduleWithFixedDelay(() -> {
                if (life.isClosed() || context.isCancelled() || context.remainingNanos() == 0) {
                    stopAutoRefresh(); return;
                }
                if (!autoRunning.compareAndSet(false, true)) return;
                try {
                    refresh.apply(context).whenComplete((value, failure) -> {
                        autoRunning.set(false);
                        if (failure != null) {
                            try { config.getLogger().warn("Login credential refresh failed"); }
                            catch (RuntimeException ignored) { }
                        }
                    });
                } catch (RuntimeException failure) { autoRunning.set(false); }
            }, nanos, nanos, TimeUnit.NANOSECONDS);
            autoExpiry = timer.schedule(this::stopAutoRefresh,
                    context.remainingNanos(), TimeUnit.NANOSECONDS);
            autoCancellation = context.onCancel(this::stopAutoRefresh);
            life.check(context);
        } catch (RuntimeException failure) {
            stopAutoRefresh();
            if (failure instanceof BusinessException) throw failure;
            throw failure("CLIENT_CLOSED");
        }
    }
    public synchronized void stopAutoRefresh() {
        if (autoRefresh != null) { autoRefresh.cancel(false); autoRefresh = null; }
        if (autoExpiry != null) { autoExpiry.cancel(false); autoExpiry = null; }
        if (autoCancellation != null) {
            try { autoCancellation.close(); } catch (Exception ignored) { }
            autoCancellation = null;
        }
    }
    private void dispose() {
        synchronized (stateFence) {
            invalid = true;
            login = null;
            expiresAt = null;
            ready = false;
        }
        stopAutoRefresh();
    }

    private void accept(CallContext context, LoginCredentials value, boolean ready) {
        synchronized (stateFence) {
            life.check(context);
            if (invalid) throw failure("UNAUTHENTICATED");
            login = value;
            this.ready = ready;
            if (ready) { expiry(); revision++; }
        }
    }

    private static String normal(String value) { return value == null ? "" : value; }

    private static URI endpoint(JsonNode info, String field, String scheme) {
        String value = required(info, field);
        if (!value.contains("://")) value = scheme + "://" + value;
        try {
            URI uri = URI.create(value);
            if (!scheme.equals(uri.getScheme()) || uri.getHost() == null || uri.getPort() > 65535
                    || uri.getRawUserInfo() != null || uri.getRawQuery() != null || uri.getRawFragment() != null)
                throw failure("PROTOCOL_ERROR");
            return uri;
        } catch (IllegalArgumentException failure) { throw failure("PROTOCOL_ERROR"); }
    }

    private static boolean present(String value) {
        return value != null && !value.trim().isEmpty();
    }

    private static String required(JsonNode node, String key) {
        JsonNode n = node.get(key);
        if (n == null || !n.isTextual() || n.asText().isEmpty()) {
            throw failure("PROTOCOL_ERROR");
        }
        return n.asText();
    }

    private static BusinessException failure(String code) {
        return new BusinessException(code, "not_started");
    }
}
