package com.aliyun.wuying.sdk.internal.cloudapi;

import com.aliyun.wuying.sdk.CallContext;

import com.aliyun.wuying.sdk.model.*;
import java.util.*;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;

/** Public Java binding for the Node getAuthCode function. */
public final class AuthApi {
    private AuthApi() { }

    public static CompletionStage<GetAuthCodeResponse> getAuthCode(
            CloudClient client, GetAuthCodeParams params, CallContext context) {
        if (client == null || params == null) {
            CompletableFuture<GetAuthCodeResponse> result = new CompletableFuture<>();
            result.completeExceptionally(new BusinessException("INVALID_ARGUMENT", "not_started"));
            return result;
        }
        Map<String, String> business = new LinkedHashMap<>();
        put(business, "EndUserId", params.endUserId);
        put(business, "ExternalUserId", params.externalUserId);
        put(business, "Policy", params.policy);
        put(business, "TokenType", params.tokenType);
        if (params.autoCreateUser) business.put("AutoCreateUser", "true");
        return client.doRPC("GetAuthCode", "2021-02-18", business, context).thenApply(reply -> {
            Object model = reply.get("AuthModel");
            Object code = model instanceof Map ? ((Map<?, ?>) model).get("AuthCode") : null;
            if (!(code instanceof String) || ((String) code).trim().isEmpty())
                throw new BusinessException("PROTOCOL_ERROR", "confirmed");
            GetAuthCodeResponse result = new GetAuthCodeResponse();
            result.authCode = (String) code;
            Object requestId = reply.get("RequestId");
            result.requestId = requestId instanceof String ? (String) requestId : "";
            return result;
        });
    }

    private static void put(Map<String, String> target, String key, String value) {
        if (value != null && !value.isEmpty()) target.put(key, value);
    }
}
