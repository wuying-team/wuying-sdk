package com.aliyun.wuying.sdk;

import com.aliyun.wuying.sdk.internal.cloudapi.CloudClient;
import com.aliyun.wuying.sdk.internal.cloudapi.AuthApi;
import com.aliyun.wuying.sdk.internal.cloudapi.CloudClientOptions;

import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.*;
import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.internal.http.*;
import com.aliyun.wuying.sdk.model.*;
import mockwebserver3.*;
import okhttp3.Protocol;
import okhttp3.tls.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import static org.junit.jupiter.api.Assertions.*;

class PublicAuthCloudTest {
    @TempDir Path temp;
    private MockWebServer server;
    private HandshakeCertificates trust;

    @BeforeEach void start() throws Exception {
        HeldCertificate certificate = new HeldCertificate.Builder().addSubjectAlternativeName("localhost").build();
        trust = new HandshakeCertificates.Builder().addTrustedCertificate(certificate.certificate()).build();
        server = new MockWebServer();
        server.setProtocols(Collections.singletonList(Protocol.HTTP_1_1));
        server.useHttps(new HandshakeCertificates.Builder().heldCertificate(certificate).build().sslSocketFactory());
        server.start();
    }
    @AfterEach void stop() { server.close(); }
    private ClientEnvironment environment() {
        return new ClientEnvironment() {
            @Override public HttpRpc http(SdkConfig config, Lifetime life) {
                return HttpTestFactory.trusted(trust, life);
            }
        };
    }
    private SdkConfig config() {
        return SdkConfig.builder().appStreamEndpoint(server.url("/").toString())
                .dataPath(temp.resolve("business.db")).build();
    }
    private ClientOptions login() {
        return ClientOptions.builder().loginToken("old-secret").sessionId("old-session").endUserId("user").build();
    }
    private void response(String body) { server.enqueue(new MockResponse.Builder().body(body).build()); }
    private void ticket() {
        response("{\"TokenInfo\":{\"Token\":\"im-secret\",\"ImUserId\":\"im-user\",\"ImApiEndpoint\":\"https://localhost:" + server.getPort() + "\",\"ImWssEndpoint\":\"wss://localhost:" + server.getPort() + "\"}}");
    }
    private static <T> T get(CompletionStage<T> stage) throws Exception {
        return stage.toCompletableFuture().get(5, TimeUnit.SECONDS);
    }
    private static BusinessException failed(CompletionStage<?> stage) {
        return BusinessService.unwrap(assertThrows(ExecutionException.class,
                () -> stage.toCompletableFuture().get(5, TimeUnit.SECONDS)));
    }
    private CloudClient cloud(Duration timeout) {
        CloudClientOptions options = CloudClientOptions.builder().endpoint(server.url("/pop").uri())
                .accessKey("ak-id", "ak-secret").timeout(timeout).build();
        Lifetime life = new Lifetime();
        return new CloudClient(options, life, HttpTestFactory.trusted(trust, life));
    }

    @Test void rootCredentialViewSharesRefreshAndVerifiedReplacementAndLogoutOnlyDisposesLocally() throws Exception {
        try (WuyingClient client = new WuyingClient(login(), config(), environment());
             CallContext context = CallContext.defaults()) {
            AuthCodeCredential credential = client.getAuthCodeCredential();
            assertSame(credential, client.getAuthCodeCredential(context));
            assertEquals("old-secret", credential.getLoginToken());
            assertEquals(AuthType.LoginToken, credential.type());
            assertEquals(PermissionLevel.User, credential.permissionLevel());
            Credential generic = credential;
            Map<String, String> headers = new LinkedHashMap<>(); headers.put("X-App", "value");
            get(generic.signRequest(headers, context));
            assertEquals(Collections.singletonMap("X-App", "value"), headers);
            assertTrue(credential.isExpired());
            assertEquals("[REDACTED]", credential.tokenInfo().loginTokenPrefix);
            assertFalse(credential.tokenInfo().toString().contains("old-secret"));
            assertEquals(0, server.getRequestCount());
            assertEquals("UNSUPPORTED", assertThrows(BusinessException.class,
                    () -> credential.setTokenRefresher((c, code) -> null)).getCode());
            ticket(); get(client.getIMCredentials(context));
            response("{\"LoginToken\":\"refreshed-secret\"}");
            get(credential.refresh(context));
            assertEquals("refreshed-secret", credential.getLoginToken());
            ticket(); get(client.getIMCredentials(context));
            RecordedRequest initial = server.takeRequest();
            assertNotNull(UUID.fromString(initial.getHeaders().get("X-Trace-Id")));
            assertTrue(initial.getBody().utf8().contains("LoginToken=old-secret"));
            assertTrue(server.takeRequest().getBody().utf8().contains("Action=RefreshLoginToken"));
            assertTrue(server.takeRequest().getBody().utf8().contains("LoginToken=refreshed-secret"));
            ticket();
            get(credential.replaceImportedLogin(new LoginCredentials("new-session", "user", "replacement-secret"), context));
            assertEquals("new-session", credential.getSessionId());
            assertEquals("replacement-secret", credential.getLoginToken());
            get(client.logout(context));
            assertEquals(4, server.getRequestCount());
            assertEquals("CLIENT_CLOSED", assertThrows(BusinessException.class, credential::getLoginToken).getCode());
            assertEquals("CLIENT_CLOSED", failed(client.refreshLogin(context)).getCode());
        }
    }

    @Test void standaloneExchangeAndRefreshAreSingleFlightAndNeverOpenTheConfiguredStore() throws Exception {
        AtomicInteger exchanges = new AtomicInteger(), refreshes = new AtomicInteger();
        CompletableFuture<LoginCredentials> exchange = new CompletableFuture<>();
        CompletableFuture<String> refresh = new CompletableFuture<>();
        CountDownLatch exchangeEntered = new CountDownLatch(1), refreshEntered = new CountDownLatch(1);
        try (AuthCodeCredential credential = new AuthCodeCredential(ClientOptions.builder().authCode("one-use-secret").build(), config(), environment());
             CallContext context = CallContext.defaults()) {
            credential.setTokenRefresher((ctx, code) -> {
                assertEquals("one-use-secret", code);
                exchanges.incrementAndGet(); exchangeEntered.countDown(); return exchange;
            });
            credential.setLoginTokenRefresher((ctx, session, user, token) -> {
                assertEquals("initial-secret", token);
                refreshes.incrementAndGet(); refreshEntered.countDown(); return refresh;
            });
            CompletionStage<Void> first = credential.waitForReady(context), second = credential.waitForReady(context);
            assertTrue(exchangeEntered.await(2, TimeUnit.SECONDS));
            exchange.complete(new LoginCredentials("session", "user", "initial-secret"));
            get(first); get(second);
            assertEquals(1, exchanges.get());
            assertFalse(credential.isExpired());
            List<CompletionStage<Void>> waiting = new ArrayList<>();
            for (int n=0;n<20;n++) waiting.add(credential.refresh(context));
            assertTrue(refreshEntered.await(2, TimeUnit.SECONDS));
            // All callers, including those still queued behind the four workers, joined first.
            refresh.complete("fresh-secret");
            for (CompletionStage<Void> pending : waiting) get(pending);
            assertEquals(1, refreshes.get());
            assertEquals("fresh-secret", credential.getLoginToken());
            assertFalse(Files.exists(temp.resolve("business.db")));
            assertEquals(0, server.getRequestCount());
        }
    }

    @Test void oneFailedRefreshIsSharedByQueuedCallersAndAWaitingCancellationDoesNotCancelIt() throws Exception {
        AtomicInteger refreshes = new AtomicInteger();
        CompletableFuture<String> first = new CompletableFuture<>();
        CountDownLatch entered = new CountDownLatch(1);
        try (AuthCodeCredential credential = new AuthCodeCredential(login(), config(), environment());
             CallContext context = CallContext.defaults(); CallContext cancelled = CallContext.defaults()) {
            credential.setLoginTokenRefresher((ctx, session, user, token) -> {
                int count = refreshes.incrementAndGet(); entered.countDown();
                return count == 1 ? first : CompletableFuture.completedFuture("retried-secret");
            });
            List<CompletionStage<Void>> waiting = new ArrayList<>();
            for (int n=0;n<20;n++) waiting.add(credential.refresh(context));
            assertTrue(entered.await(2,TimeUnit.SECONDS));
            CompletionStage<Void> localWait = credential.refresh(cancelled);
            cancelled.cancel();
            assertEquals("CANCELLED",failed(localWait).getCode());
            assertFalse(first.isDone());
            first.completeExceptionally(new BusinessException("BUSINESS_REJECTED","confirmed"));
            for (CompletionStage<Void> pending : waiting)
                assertEquals("BUSINESS_REJECTED",failed(pending).getCode());
            assertEquals(1,refreshes.get());
            assertEquals("old-secret",credential.getLoginToken());
            get(credential.refresh(context));
            assertEquals(2,refreshes.get());
            assertEquals("retried-secret",credential.getLoginToken());
            assertEquals(0,server.getRequestCount());
        }
    }

    @Test void rootRefreshLoginAndItsCredentialViewShareOneQueuedRefreshFlight() throws Exception {
        AtomicInteger refreshes = new AtomicInteger();
        CountDownLatch entered = new CountDownLatch(1), release = new CountDownLatch(1);
        server.setDispatcher(new Dispatcher() {
            @Override public MockResponse dispatch(RecordedRequest request) throws InterruptedException {
                assertTrue(request.getBody().utf8().contains("Action=RefreshLoginToken"));
                int count = refreshes.incrementAndGet();
                if (count == 1) {
                    entered.countDown();
                    assertTrue(release.await(5,TimeUnit.SECONDS));
                }
                return new MockResponse.Builder().body("{\"LoginToken\":\"refreshed-"+count+"\"}").build();
            }
        });
        try (WuyingClient client = new WuyingClient(login(), config(), environment());
             CallContext context = CallContext.defaults()) {
            List<CompletionStage<Void>> waiting = new ArrayList<>();
            for (int n=0;n<20;n++) waiting.add(n % 2 == 0 ? client.refreshLogin(context)
                    : client.getAuthCodeCredential().refresh(context));
            assertTrue(entered.await(5,TimeUnit.SECONDS));
            release.countDown();
            for (CompletionStage<Void> pending : waiting) get(pending);
            assertEquals(1,refreshes.get());
            assertEquals(1,server.getRequestCount());
            assertEquals("refreshed-1",client.getAuthCodeCredential().getLoginToken());
            get(client.refreshLogin(context));
            assertEquals(2,refreshes.get());
            assertEquals("refreshed-2",client.getAuthCodeCredential().getLoginToken());
        } finally { release.countDown(); }
    }

    @Test void closeAndCancelFenceLateCustomCredentialCallbacks() throws Exception {
        CompletableFuture<LoginCredentials> late = new CompletableFuture<>();
        CountDownLatch entered = new CountDownLatch(1);
        AuthCodeCredential credential = new AuthCodeCredential(ClientOptions.builder().authCode("one-use").build(), config(), environment());
        try (CallContext context = CallContext.defaults()) {
            credential.setTokenRefresher((ctx, code) -> { entered.countDown(); return late; });
            CompletionStage<Void> waiting = credential.waitForReady(context);
            assertTrue(entered.await(2, TimeUnit.SECONDS));
            credential.dispose();
            assertEquals("CLIENT_CLOSED", failed(waiting).getCode());
            late.complete(new LoginCredentials("late", "user", "late-secret"));
            assertThrows(BusinessException.class, credential::getLoginToken);
        } finally { credential.close(); }
        try (AuthCodeCredential cancelled = new AuthCodeCredential(ClientOptions.builder().authCode("auth").build(), config(), environment());
             CallContext context = CallContext.defaults()) {
            cancelled.setTokenRefresher((ctx, code) -> new CompletableFuture<>());
            CompletionStage<Void> waiting = cancelled.waitForReady(context);
            context.cancel();
            assertEquals("CANCELLED", failed(waiting).getCode());
        }
    }

    @Test void importedAutoRefreshStartsLazilyAndCancellationStopsTheOwnerTimer() throws Exception {
        AtomicInteger refreshes = new AtomicInteger();
        CountDownLatch firstRefresh = new CountDownLatch(1), startReturned = new CountDownLatch(1);
        SdkConfig config = SdkConfig.builder().appStreamEndpoint(server.url("/").toString())
                .dataPath(temp.resolve("unused.db")).authCodeRefreshInterval(Duration.ofMillis(25)).build();
        try (AuthCodeCredential credential = new AuthCodeCredential(login(), config, environment());
             CallContext context = CallContext.defaults()) {
            credential.setLoginTokenRefresher((ctx, session, user, token) -> {
                try { assertTrue(startReturned.await(2, TimeUnit.SECONDS)); }
                catch (InterruptedException failure) { Thread.currentThread().interrupt(); }
                refreshes.incrementAndGet();
                context.cancel();
                firstRefresh.countDown();
                return CompletableFuture.completedFuture("new-secret");
            });
            assertEquals(0, refreshes.get());
            get(credential.startAutoRefresh(context));
            startReturned.countDown();
            assertTrue(firstRefresh.await(2, TimeUnit.SECONDS));
            credential.stopAutoRefresh();
            assertEquals(1, refreshes.get());
            assertEquals(0, server.getRequestCount());
            assertFalse(Files.exists(temp.resolve("unused.db")));
            assertEquals("old-secret", credential.getLoginToken());
        }
    }

    @Test void cloudGetAuthCodeSignsTheActualPostBodyAndCopiesMutableParameters() throws Exception {
        response("{\"AuthModel\":{\"AuthCode\":\"issued-secret\"},\"RequestId\":\"request-1\"}");
        try (CloudClient client = cloud(Duration.ofSeconds(3)); CallContext context = CallContext.defaults().traceId("trace-pop")) {
            GetAuthCodeParams params = new GetAuthCodeParams();
            params.endUserId = "user"; params.externalUserId = "external user";
            params.policy = "a+b/~*"; params.tokenType = "all"; params.autoCreateUser = true;
            CompletionStage<GetAuthCodeResponse> call = AuthApi.getAuthCode(client, params, context);
            params.endUserId = "changed";
            GetAuthCodeResponse result = get(call);
            assertEquals("issued-secret", result.authCode);
            assertEquals("request-1", result.requestId);
            assertFalse(result.toString().contains("issued-secret"));
            RecordedRequest request = server.takeRequest(2, TimeUnit.SECONDS);
            assertNotNull(request);
            assertEquals("POST", request.getMethod());
            assertEquals("trace-pop", request.getHeaders().get("X-Trace-Id"));
            assertNull(request.getUrl().query());
            assertTrue(request.getHeaders().get("Content-Type").startsWith("application/x-www-form-urlencoded"));
            Map<String, String> fields = form(request.getBody().utf8());
            assertEquals("GetAuthCode", fields.get("Action"));
            assertEquals("2021-02-18", fields.get("Version"));
            assertEquals("user", fields.get("EndUserId"));
            assertEquals("external user", fields.get("ExternalUserId"));
            assertEquals("a+b/~*", fields.get("Policy"));
            assertEquals("true", fields.get("AutoCreateUser"));
            assertEquals("ak-id", fields.get("AccessKeyId"));
            assertEquals("HMAC-SHA1", fields.get("SignatureMethod"));
            assertNotNull(fields.get("SignatureNonce"));
            String signature = fields.remove("Signature");
            StringJoiner canonical = new StringJoiner("&");
            for (Map.Entry<String, String> field : new TreeMap<>(fields).entrySet())
                canonical.add(percent(field.getKey()) + "=" + percent(field.getValue()));
            Mac mac = Mac.getInstance("HmacSHA1");
            mac.init(new SecretKeySpec("ak-secret&".getBytes(StandardCharsets.UTF_8), "HmacSHA1"));
            assertEquals(Base64.getEncoder().encodeToString(mac.doFinal(("POST&%2F&" + percent(canonical.toString())).getBytes(StandardCharsets.UTF_8))), signature);
        }
    }

    @Test void cloudErrorsPreserveStatusRemoteCodeRequestIdAndRetryabilityWithoutBodyLeaks() throws Exception {
        try (CloudClient client = cloud(Duration.ofSeconds(3)); CallContext context = CallContext.defaults().traceId("trace-error")) {
            for (int status : new int[] {401, 403, 429, 503}) {
                server.enqueue(new MockResponse.Builder().code(status).body("{\"Code\":\"Throttling.Test\",\"RequestId\":\"remote-id\",\"Message\":\"secret-body\"}").build());
                BusinessException error = failed(client.doRPC("Read", "1", context));
                assertEquals("BUSINESS_REJECTED", error.getCode());
                assertEquals(Integer.valueOf(status), error.getHttpStatus());
                assertEquals("Throttling.Test", error.getRemoteCode());
                assertEquals("remote-id", error.getRequestId());
                assertEquals("trace-error", error.getTraceId());
                assertEquals(error.getRemoteCode(), error.getBusinessCode());
                assertEquals(status >= 500 ? ErrorCode.ServerError : status == 429
                        ? ErrorCode.RateLimitError : ErrorCode.APIError, error.getKind());
                assertEquals(status == 429 || status == 503, error.isRetryable());
                assertEquals(error.isRetryable(), Errors.isRetryable(new CompletionException(error)));
                assertFalse(error.toString().contains("secret-body"));
            }
            response("{\"Code\":\"Denied\",\"requestId\":\"lowercase\",\"Message\":\"secret\"}");
            BusinessException error = failed(client.doRPC("Read", "1", context));
            assertEquals("Denied", error.getRemoteCode());
            assertEquals("lowercase", error.getRequestId());
            assertFalse(error.isRetryable());
            assertEquals(5, server.getRequestCount());
        }
    }

    @Test void cloudDeadlinesCancellationCloseAndBadResponsesFailClosed() throws Exception {
        try (CloudClient client = cloud(Duration.ofMillis(70)); CallContext context = CallContext.defaults()) {
            server.enqueue(new MockResponse.Builder().headersDelay(2, TimeUnit.SECONDS).body("{}").build());
            long start = System.nanoTime();
            assertEquals("TIMEOUT", failed(client.doRPC("Read", "1", context)).getCode());
            assertTrue(System.nanoTime() - start < TimeUnit.SECONDS.toNanos(1));
        }
        // A deadline may expire before the first queued response is consumed.
        // Isolate the protocol-response assertions from the intentionally delayed fixture.
        server.close();
        start();
        try (CloudClient client = cloud(Duration.ofSeconds(2)); CallContext context = CallContext.defaults()) {
            int requests = server.getRequestCount();
            context.cancel();
            assertEquals("CANCELLED", failed(client.doRPC("Read", "1", context)).getCode());
            assertEquals(requests, server.getRequestCount());
        }
        try (CloudClient client = cloud(Duration.ofSeconds(2)); CallContext context = CallContext.defaults()) {
            response("{\"AuthModel\":{}}");
            assertEquals("PROTOCOL_ERROR", failed(client.getAuthCode(new GetAuthCodeParams(), context)).getCode());
            client.close();
            assertEquals("CLIENT_CLOSED", failed(client.doRPC("Read", "1", context)).getCode());
        }
        assertThrows(BusinessException.class, () -> CloudClientOptions.builder().endpoint(URI.create("http://localhost"))
                .accessKey("id", "secret").build());
        assertTrue(Errors.isRetryable(new BusinessException("TIMEOUT", "unknown")));
        assertFalse(Errors.isRetryable(new IllegalStateException("unknown")));
    }

    @Test void configParityRejectsConflictingReadinessAndNegativeAttempts() {
        assertEquals(3, SdkConfig.builder().build().getMaxRetries());
        assertEquals(0, SdkConfig.builder().maxRetries(0).build().getMaxRetries());
        assertThrows(BusinessException.class, () -> SdkConfig.builder().maxRetries(-1).build());
        assertThrows(BusinessException.class, () -> SdkConfig.builder().readinessMode("scoped").waitForAllGroups(true).build());
    }

    @Test void contextTraceSnapshotsBudgetAndCancellationRejectUnsafeHeadersBeforeIo() {
        try (CallContext parent = CallContext.withTimeout(Duration.ofSeconds(10)).traceId("parent");
             CallContext child = parent.child(Duration.ofMillis(50))) {
            assertEquals("parent", child.getTraceId());
            parent.traceId("changed");
            assertEquals("parent", child.getTraceId());
            assertTrue(child.remainingNanos() <= TimeUnit.MILLISECONDS.toNanos(50));
            parent.cancel(); assertTrue(child.isCancelled());
            for (String unsafe : new String[] {"", "x\r\nAuthorization: secret", "snowman-\u2603", String.join("", Collections.nCopies(129, "x"))})
                assertEquals("INVALID_ARGUMENT", assertThrows(BusinessException.class,
                        () -> parent.traceId(unsafe)).getCode());
        }
        assertEquals(0, server.getRequestCount());
    }

    @Test void rootStreamEventsKeepOpaquePacketValuesSequenceTimestampAndReplayOrigin() {
        com.fasterxml.jackson.databind.JsonNode source = com.aliyun.wuying.sdk.internal.protocol.Json.parse(
                ("{\"groupId\":\"group\",\"senderUserId\":\"sender\",\"messageId\":\"message\","
                + "\"clientMessageId\":\"client\",\"seq\":null,\"stream\":{\"id\":\"stream\","
                + "\"seq\":\"9007199254740991\",\"phase\":\"delta\",\"issuedAtMs\":9007199254740991},"
                + "\"data\":{\"type\":\"opaque\",\"values\":[\"opaque\",9007199254740991]},\"replayed\":true}").getBytes(StandardCharsets.UTF_8));
        StreamEvent event = WuyingClient.streamEvent(source);
        assertEquals("packet", event.type);
        assertEquals("stream", event.packet.streamId);
        assertEquals("9007199254740991", event.packet.seq);
        assertEquals(Long.valueOf(9007199254740991L), event.packet.issuedAtMs);
        assertTrue(event.packet.replayed);
        assertTrue(event.packet.data instanceof Map);
        assertEquals(new java.math.BigInteger("9007199254740991"), ((List<?>) ((Map<?, ?>) event.packet.data).get("values")).get(1));
        assertEquals(event.packet.data,event.data);
        StreamEvent lifecycle = WuyingClient.streamEvent(com.aliyun.wuying.sdk.internal.protocol.Json.parse(
                "{\"type\":\"lifecycle\",\"groupId\":\"g\",\"senderUserId\":\"u\",\"streamId\":\"s\",\"status\":\"closed\"}".getBytes(StandardCharsets.UTF_8)));
        assertEquals("lifecycle", lifecycle.type);
        assertEquals("closed", lifecycle.status);
        assertNull(lifecycle.packet);
    }
    private static Map<String, String> form(String text) throws Exception {
        Map<String, String> result = new LinkedHashMap<>();
        for (String pair : text.split("&")) {
            String[] parts = pair.split("=", 2);
            result.put(URLDecoder.decode(parts[0], "UTF-8"), URLDecoder.decode(parts[1], "UTF-8"));
        }
        return result;
    }
    private static String percent(String text) throws Exception {
        return URLEncoder.encode(text, "UTF-8").replace("+", "%20").replace("*", "%2A").replace("%7E", "~");
    }
}
