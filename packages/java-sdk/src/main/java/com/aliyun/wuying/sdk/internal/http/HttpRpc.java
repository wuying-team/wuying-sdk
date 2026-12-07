package com.aliyun.wuying.sdk.internal.http;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.Lifetime;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import okhttp3.*;
import java.io.*;
import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.*;
import java.util.concurrent.TimeUnit;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/** POP RPC transport. Credentials remain in POST bodies; no automatic write retry. */
public final class HttpRpc implements AutoCloseable {
    public static final int MAX_RESPONSE = 8 * 1024 * 1024;
    private final OkHttpClient client;
    private final Lifetime life;
    public HttpRpc(Duration timeout, Lifetime life) {
        this(new OkHttpClient.Builder().connectTimeout(timeout.toMillis(), TimeUnit.MILLISECONDS)
                .readTimeout(timeout.toMillis(), TimeUnit.MILLISECONDS).callTimeout(timeout.toMillis(), TimeUnit.MILLISECONDS)
                .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false).build(), life);
    }
    // Package-private test injection preserves all production URI checks and avoids global TLS state.
    HttpRpc(OkHttpClient client, Lifetime life) { this.client = client; this.life = life; }
    public JsonNode call(CallContext ctx, URI endpoint, String action, String version, Map<String,String> parameters) {
        return call(ctx, endpoint, action, version, parameters, Collections.emptyMap(), null, null);
    }
    public JsonNode call(CallContext ctx, URI endpoint, String action, String version, Map<String,String> parameters,
                         Map<String,String> routing, String accessKey, String secret) {
        secure(endpoint); life.check(ctx);
        Map<String,String> body = new TreeMap<>(); body.put("Action", action); body.put("Version", version);
        body.put("Format", "JSON"); body.put("Timestamp", Instant.now().truncatedTo(ChronoUnit.SECONDS).toString());
        body.put("SignatureNonce", UUID.randomUUID().toString());
        body.put("SignatureMethod", "HMAC-SHA1"); body.put("SignatureVersion", "1.0"); body.putAll(parameters);
        HttpUrl.Builder url = HttpUrl.get(endpoint).newBuilder();
        if (!routing.isEmpty()) {
            for (String key : new String[]{"Action", "Version", "Format", "Timestamp", "SignatureNonce"}) { url.addQueryParameter(key, body.remove(key)); }
            for (Map.Entry<String,String> row : routing.entrySet()) { url.addQueryParameter(row.getKey(), row.getValue()); }
            body.remove("SignatureMethod"); body.remove("SignatureVersion");
        }
        if (accessKey != null && secret != null) { body.put("AccessKeyId", accessKey); body.put("Signature", sign(body, secret)); }
        FormBody.Builder form = new FormBody.Builder(StandardCharsets.UTF_8);
        for (Map.Entry<String,String> row : body.entrySet()) { if (row.getValue() != null) { form.add(row.getKey(), row.getValue()); } }
        if (ctx.getTraceId() == null) ctx.traceId(UUID.randomUUID().toString());
        Request request = new Request.Builder().url(url.build()).post(form.build()).header("Accept", "application/json")
                .header("X-Trace-Id", ctx.getTraceId())
                .header("User-Agent", "wuying-sdk-java/0.1.0").build();
        boolean knowledge = isKnowledgeDownloadAction(action);
        boolean fota = "ApproveFotaUpdate".equals(action);
        try {
        RpcResponse response = executeResponse(ctx, request, MAX_RESPONSE, knowledge, fota);
        JsonNode result = response.body;
        if (!result.isObject() || result.has("Success") && !result.path("Success").asBoolean()
                || result.hasNonNull("Code") && !Arrays.asList("Success", "200").contains(result.path("Code").asText())) {
            throw knowledge ? knowledgeRemoteError(response.status, result, ctx.getTraceId())
                    : fota ? fotaRemoteError(response.status, result, ctx.getTraceId())
                    : remoteError(response.status, result, ctx.getTraceId());
        }
        if (fota) validateFotaAcknowledgement(response, parameters, ctx.getTraceId());
        if ("AnonymousInitKnowledgeFileDownloadTasks".equals(action)) rejectCredentialTaskIdentity(result, parameters, ctx.getTraceId());
        return result;
        } catch (BusinessException failure) {
            if (!knowledge && !fota) throw failure;
            if (fota) {
                BusinessException safe = new BusinessException(failure.getCode(), failure.getOutcome(), failure.isRetryable(),
                        safeFotaMetadata(failure.getTraceId(), parameters), failure.getHttpStatus(),
                        safeKnowledgeMetadata(failure.getRemoteCode(), parameters), safeFotaMetadata(failure.getRequestId(), parameters));
                if (!"not_started".equals(safe.getOutcome()) && !knownFotaRejection(safe))
                    throw knowledgeUnknown(safe, safe.getTraceId());
                throw safe;
            }
            // POP metadata is untrusted; never echo imported credentials through it.
            throw new BusinessException(failure.getCode(), failure.getOutcome(), failure.isRetryable(), safeKnowledgeMetadata(failure.getTraceId(), parameters),
                    failure.getHttpStatus(), safeKnowledgeMetadata(failure.getRemoteCode(), parameters),
                    safeKnowledgeMetadata(failure.getRequestId(), parameters));
        }
    }
    public JsonNode execute(CallContext ctx, Request request, int limit) {
        return executeResponse(ctx, request, limit).body;
    }
    private static final class RpcResponse {
        final int status;
        final JsonNode body;
        RpcResponse(int status, JsonNode body) { this.status = status; this.body = body; }
    }
    private RpcResponse executeResponse(CallContext ctx, Request request, int limit) {
        return executeResponse(ctx, request, limit, false, false);
    }
    private RpcResponse executeResponse(CallContext ctx, Request request, int limit, boolean knowledge, boolean fota) {
        life.check(ctx); Call call = client.newCall(request); call.timeout().timeout(ctx.remainingNanos(), TimeUnit.NANOSECONDS);
        boolean dispatched = false;
        try (AutoCloseable registered = life.register(call::cancel); AutoCloseable cancelled = ctx.onCancel(call::cancel)) {
            if (knowledge || fota) life.check(ctx);
            dispatched = true;
            try (Response response = call.execute()) {
                // Let the composite owner decode a received task before its next lifecycle check.
                if (!knowledge) { life.check(); ctx.check(true); }
                if (response.code() < 200 || response.code() >= 300) {
                    JsonNode remote = null;
                    if (response.body() != null) {
                        byte[] bytes = read(response.body().byteStream(), limit);
                        try { remote = Json.parse(bytes); }
                        catch (BusinessException ignored) { /* Preserve status without copying an error body. */ }
                    }
                    throw knowledge ? knowledgeRemoteError(response.code(), remote, request.header("X-Trace-Id"))
                            : fota ? fotaRemoteError(response.code(), remote, request.header("X-Trace-Id"))
                            : remoteError(response.code(), remote, request.header("X-Trace-Id"));
                }
                if (response.body() == null) throw knowledge ? knowledgeRemoteError(response.code(), null, request.header("X-Trace-Id"))
                        : fota ? fotaRemoteError(response.code(), null, request.header("X-Trace-Id"))
                        : remoteError(response.code(), null, request.header("X-Trace-Id"));
                return new RpcResponse(response.code(), Json.parse(read(response.body().byteStream(), limit)));
            }
        } catch (BusinessException e) {
            if (knowledge && dispatched && !knownKnowledgeRejection(e)) throw knowledgeUnknown(e, request.header("X-Trace-Id"));
            if (fota && dispatched && !knownFotaRejection(e)) throw knowledgeUnknown(e, request.header("X-Trace-Id"));
            throw e;
        } catch (Exception e) {
            if ((knowledge || fota) && dispatched) {
                try { life.check(); ctx.check(true); }
                catch (BusinessException failure) { throw knowledgeUnknown(failure, request.header("X-Trace-Id")); }
                throw new BusinessException("OUTCOME_UNKNOWN", "unknown", true, request.header("X-Trace-Id"));
            }
            life.check(); ctx.check(true);
            throw new BusinessException("OUTCOME_UNKNOWN", "unknown", true, request.header("X-Trace-Id"));
        }
    }
    /** Only this firmware write adds an acknowledgement requirement; reads and knowledge stay unchanged. */
    private static void validateFotaAcknowledgement(RpcResponse response, Map<String,String> parameters, String trace) {
        JsonNode body = response.body;
        String request = fotaRequestId(body);
        JsonNode success = body.has("Success") ? body.get("Success") : body.get("success");
        JsonNode code = body.has("Code") ? body.get("Code") : body.get("code");
        if (safeFotaMetadata(request, parameters) == null
                || success != null && !success.isBoolean() || code != null && !code.isTextual())
            throw new BusinessException("PROTOCOL_ERROR", "unknown", false, trace, response.status, null, null);
        if (success != null && !success.booleanValue()
                || code != null && !Arrays.asList("Success", "200").contains(code.textValue()))
            throw fotaRemoteError(response.status, body, trace);
    }
    private static String fotaRequestId(JsonNode body) {
        if (body == null || !body.isObject()) return null;
        JsonNode value = body.hasNonNull("RequestId") ? body.get("RequestId") : body.get("requestId");
        return value != null && value.isTextual() ? value.textValue() : null;
    }
    private static boolean knownFotaRejection(BusinessException failure) {
        return knownKnowledgeRejection(failure) && failure.getRequestId() != null && !failure.getRequestId().isEmpty();
    }
    private static BusinessException fotaRemoteError(int status, JsonNode body, String trace) {
        BusinessException original = remoteError(status, body, trace);
        BusinessException failure = new BusinessException(original.getCode(), original.getOutcome(), original.isRetryable(),
                trace, status, original.getRemoteCode(), fotaRequestId(body));
        JsonNode success = body != null && body.isObject() ? (body.has("Success") ? body.get("Success") : body.get("success")) : null;
        boolean rejected = success == null || success.isBoolean() && !success.booleanValue();
        return rejected && knownFotaRejection(failure) ? failure : knowledgeUnknown(failure, trace);
    }
    private static String safeFotaMetadata(String value, Map<String,String> parameters) {
        if (value == null || value.trim().isEmpty() || value.getBytes(StandardCharsets.UTF_8).length > 512
                || credentialEcho(value, parameters) || value.contains("://")) return null;
        for (int i = 0; i < value.length(); i++) if (Character.isISOControl(value.charAt(i))) return null;
        return value;
    }
    /** Exact side-effecting knowledge actions; other POP policies are unchanged. */
    public static boolean isKnowledgeDownloadAction(String action) {
        return "AnonymousInitKnowledgeFileDownloadTasks".equals(action)
                || "AnonymousStartKnowledgeFileDownloadTasks".equals(action);
    }
    private static boolean knownKnowledgeRejection(BusinessException failure) {
        Integer status = failure.getHttpStatus();
        return status != null && status >= 400 && status < 500 && status != 408 && status != 429
                && Arrays.asList("InvalidParameter", "MissingParameter", "Forbidden", "Unauthorized", "NOT_LOGIN")
                    .contains(failure.getRemoteCode());
    }
    private static BusinessException knowledgeRemoteError(int status, JsonNode body, String trace) {
        BusinessException failure = remoteError(status, body, trace);
        return knownKnowledgeRejection(failure) ? failure : knowledgeUnknown(failure, trace);
    }
    private static BusinessException knowledgeUnknown(BusinessException failure, String trace) {
        String code = failure.getCode().equals("BUSINESS_REJECTED") ? "OUTCOME_UNKNOWN" : failure.getCode();
        return new BusinessException(code, "unknown", failure.isRetryable(), trace,
                failure.getHttpStatus(), failure.getRemoteCode(), failure.getRequestId());
    }
    private static void rejectCredentialTaskIdentity(JsonNode result, Map<String,String> parameters, String trace) {
        JsonNode payload = result.hasNonNull("Data") ? result.get("Data") : result.path("data");
        JsonNode tasks = result.hasNonNull("Tasks") ? result.get("Tasks") : result.path("tasks");
        if (tasks.isMissingNode() || tasks.isNull()) tasks = payload.hasNonNull("Tasks") ? payload.get("Tasks") : payload.path("tasks");
        if ((tasks.isMissingNode() || tasks.isNull()) && payload.isArray()) tasks = payload;
        if (tasks.isArray()) for (JsonNode task : tasks) {
            JsonNode identity = task.hasNonNull("TaskId") ? task.get("TaskId") : task.path("taskId");
            if (identity.isTextual() && credentialEcho(identity.textValue(), parameters))
                throw new BusinessException("PROTOCOL_ERROR", "unknown", false, trace);
        }
    }
    private static boolean credentialEcho(String value, Map<String,String> parameters) {
        for (Map.Entry<String,String> entry : parameters.entrySet()) {
            String key = entry.getKey().toLowerCase(Locale.ROOT);
            if ((key.contains("token") || key.contains("session") || key.contains("password") || key.contains("secret"))
                    && entry.getValue() != null && !entry.getValue().isEmpty() && value.contains(entry.getValue())) return true;
        }
        return false;
    }
    private static String safeKnowledgeMetadata(String value, Map<String,String> parameters) {
        if (value == null || value.isEmpty() || !value.matches("[A-Za-z0-9_.:-]{1,256}")) return null;
        if (credentialEcho(value, parameters)) return null;
        return value;
    }
    public String upload(CallContext ctx, URI url, Map<String,String> headers, byte[] data) {
        secureUpload(url); life.check(ctx);
        Request.Builder request = new Request.Builder().url(url.toString()).put(RequestBody.create(data, (MediaType) null));
        for (Map.Entry<String,String> h : headers.entrySet()) {
            if (Arrays.asList("cookie", "host", "connection", "upgrade", "transfer-encoding", "proxy-authorization").contains(h.getKey().toLowerCase(Locale.ROOT))) { throw error("PROTOCOL_ERROR", "not_started"); }
            if (h.getKey().equalsIgnoreCase("content-length") && !h.getValue().equals(String.valueOf(data.length))) { throw error("PROTOCOL_ERROR", "not_started"); }
            request.header(h.getKey(), h.getValue());
        }
        Call call = client.newCall(request.build()); call.timeout().timeout(ctx.remainingNanos(), TimeUnit.NANOSECONDS);
        try (AutoCloseable registered = life.register(call::cancel); AutoCloseable cancelled = ctx.onCancel(call::cancel); Response response = call.execute()) {
            life.check(); ctx.check(true);
            if (response.code() < 200 || response.code() >= 300) { throw error("BUSINESS_REJECTED", "confirmed"); }
            String etag = response.header("ETag"); if (etag == null || etag.isEmpty()) { throw error("PROTOCOL_ERROR", "unknown"); } return etag;
        } catch (BusinessException e) { throw e; }
        catch (Exception e) { life.check(); ctx.check(true); throw error("OUTCOME_UNKNOWN", "unknown"); }
    }
    public static void secure(URI endpoint) {
        secureUpload(endpoint);
        if (endpoint.getRawQuery() != null) { throw error("INVALID_ARGUMENT", "not_started"); }
    }
    public static void secureUpload(URI endpoint) {
        if (endpoint == null || !"https".equals(endpoint.getScheme()) || endpoint.getHost() == null
                || endpoint.getRawUserInfo() != null || endpoint.getRawFragment() != null || endpoint.getPort() > 65535) { throw error("INVALID_ARGUMENT", "not_started"); }
    }
    private static byte[] read(InputStream in, int max) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream(); byte[] b = new byte[8192]; int n;
        while ((n = in.read(b, 0, Math.min(b.length, max + 1 - bytes.size()))) != -1) {
            bytes.write(b, 0, n); if (bytes.size() > max) { throw error("DATA_TOO_LARGE", "unknown"); }
        } return bytes.toByteArray();
    }
    public static String percent(String value) {
        try { return URLEncoder.encode(value, "UTF-8").replace("+", "%20").replace("*", "%2A").replace("%7E", "~"); }
        catch (UnsupportedEncodingException e) { throw new IllegalStateException("UTF-8 unavailable"); }
    }
    public static String sign(Map<String,String> values, String secret) {
        try {
            StringJoiner query = new StringJoiner("&"); for (Map.Entry<String,String> e : new TreeMap<>(values).entrySet()) { if (e.getValue() != null) { query.add(percent(e.getKey()) + "=" + percent(e.getValue())); } }
            Mac mac = Mac.getInstance("HmacSHA1"); mac.init(new SecretKeySpec((secret + "&").getBytes(StandardCharsets.UTF_8), "HmacSHA1"));
            return Base64.getEncoder().encodeToString(mac.doFinal(("POST&%2F&" + percent(query.toString())).getBytes(StandardCharsets.UTF_8)));
        } catch (java.security.GeneralSecurityException e) { throw new IllegalStateException("HMAC unavailable"); }
    }
    private static BusinessException error(String c, String o) { return new BusinessException(c, o); }
    private static BusinessException remoteError(int status, JsonNode body, String trace) {
        String code = field(body, "Code", "code");
        String request = field(body, "RequestId", "requestId");
        boolean retryable = status == 429 || status >= 500
                || code != null && (code.startsWith("Throttling") || code.startsWith("ServiceUnavailable")
                    || code.startsWith("InternalError") || code.equals("RequestTimeout"));
        if (status == 401 || status == 403) retryable = false;
        return new BusinessException("BUSINESS_REJECTED", "confirmed", retryable, trace,
                status, code, request);
    }
    private static String field(JsonNode body, String first, String second) {
        if (body == null || !body.isObject()) return null;
        JsonNode value = body.hasNonNull(first) ? body.get(first) : body.get(second);
        if (value == null || !value.isTextual()) return null;
        String text = value.asText();
        return text.length() <= 256 ? text : null;
    }
    @Override public void close() { client.dispatcher().cancelAll(); client.connectionPool().evictAll(); client.dispatcher().executorService().shutdownNow(); }
}
