package com.aliyun.wuying.sdk.internal.cloudapi;

import com.aliyun.wuying.sdk.CallContext;

import com.aliyun.wuying.sdk.internal.cloudapi.CloudClientOptions;
import com.aliyun.wuying.sdk.internal.AsyncCalls;
import com.aliyun.wuying.sdk.internal.Lifetime;
import com.aliyun.wuying.sdk.internal.http.HttpRpc;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import java.util.*;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;

/** Standalone signed POP client; construction does no I/O and owns no business Store. */
public final class CloudClient implements AutoCloseable {
    private final CloudClientOptions options;
    private final Lifetime life;
    private final HttpRpc http;
    private final AsyncCalls calls;

    public CloudClient(CloudClientOptions options) {
        this(options, new Lifetime(), null);
    }

    // Test-only transport injection; production always uses platform TLS validation.
    public CloudClient(CloudClientOptions options, Lifetime life, HttpRpc transport) {
        if (options == null) throw new BusinessException("INVALID_ARGUMENT", "not_started");
        this.options = options;
        this.life = life;
        http = transport == null ? new HttpRpc(options.getTimeout(), life) : transport;
        calls = new AsyncCalls(life, options.getTimeout(), "cloud");
    }

    public CompletionStage<Map<String, Object>> doRPC(
            String action, String version, Map<String, String> parameters, CallContext context) {
        return doRPCAt(options.getEndpoint(), action, version, parameters, context);
    }

    public CompletionStage<Map<String, Object>> doRPCAt(
            java.net.URI endpoint, String action, String version, Map<String, String> parameters, CallContext context) {
        final Map<String, String> snapshot;
        try {
            life.check(context);
            if (action == null || action.trim().isEmpty() || version == null || version.trim().isEmpty()
                    || parameters == null) throw new BusinessException("INVALID_ARGUMENT", "not_started");
            snapshot = new LinkedHashMap<>(parameters);
            Json.tree(Arrays.asList(action, version));
            Json.tree(snapshot);
            for (Map.Entry<String, String> entry : snapshot.entrySet()) {
                if (entry.getKey() == null || entry.getValue() == null)
                    throw new BusinessException("INVALID_ARGUMENT", "not_started");
                if (Arrays.asList("Action", "Version", "AccessKeyId", "Signature", "SignatureMethod",
                        "SignatureVersion", "SignatureNonce", "Timestamp", "Format").contains(entry.getKey()))
                    throw new BusinessException("INVALID_ARGUMENT", "not_started");
            }
        } catch (BusinessException failure) {
            CompletableFuture<Map<String, Object>> result = new CompletableFuture<>();
            result.completeExceptionally(failure);
            return result;
        }
        return calls.submit(context, ctx -> {
            Map<String, Object> value = map(http.call(ctx,
                    endpoint, action, version, snapshot, Collections.emptyMap(),
                    options.getAccessKeyId(), options.getAccessKeySecret()));
            try { options.getLogger().info("POP call succeeded"); }
            catch (RuntimeException ignored) { /* A logging sink cannot alter an API outcome. */ }
            return value;
        });
    }

    public CompletionStage<Map<String, Object>> doRPC(
            String action, String version, CallContext context) {
        return doRPC(action, version, Collections.emptyMap(), context);
    }

    public CompletionStage<GetAuthCodeResponse> getAuthCode(GetAuthCodeParams params, CallContext context) {
        return AuthApi.getAuthCode(this, params, context);
    }

    @Override public void close() { calls.close(); http.close(); }
    @Override public String toString() { return "CloudClient[redacted]"; }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> map(com.fasterxml.jackson.databind.JsonNode node) {
        return Json.convert(node, LinkedHashMap.class);
    }
}
