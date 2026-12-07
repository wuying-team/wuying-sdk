package com.aliyun.wuying.sdk.internal.http;

import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.*;
import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.*;
import com.aliyun.wuying.sdk.internal.auth.Authentication;
import com.aliyun.wuying.sdk.model.BusinessException;

import mockwebserver3.*;

import okhttp3.*;
import okhttp3.tls.*;

import org.junit.jupiter.api.*;

import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;

class AuthenticationTest {
    MockWebServer server;
    HttpRpc http;
    Lifetime life;
    SdkConfig config;

    @BeforeEach
    void before() throws Exception {
        HeldCertificate cert =
                new HeldCertificate.Builder().addSubjectAlternativeName("localhost").build();
        HandshakeCertificates trust =
                new HandshakeCertificates.Builder()
                        .addTrustedCertificate(cert.certificate())
                        .build();
        server = new MockWebServer();
        server.setProtocols(Collections.singletonList(Protocol.HTTP_1_1));
        server.useHttps(
                new HandshakeCertificates.Builder()
                        .heldCertificate(cert)
                        .build()
                        .sslSocketFactory());
        server.start();
        life = new Lifetime();
        config = SdkConfig.builder().appStreamEndpoint(server.url("/").toString()).build();
        http =
                new HttpRpc(
                        new OkHttpClient.Builder()
                                .sslSocketFactory(trust.sslSocketFactory(), trust.trustManager())
                                .followRedirects(false)
                                .followSslRedirects(false)
                                .retryOnConnectionFailure(false)
                                .build(),
                        life);
    }

    @AfterEach
    void after() {
        life.close();
        http.close();
        server.close();
    }

    private void response(String json) {
        server.enqueue(new MockResponse.Builder().body(json).build());
    }

    private String ticket(String id) {
        return "{\"TokenInfo\":{\"Token\":\"im-secret\",\"ImUserId\":\""
                + id
                + "\",\"ImApiEndpoint\":\"https://localhost:"
                + server.getPort()
                + "\",\"ImWssEndpoint\":\"wss://localhost:"
                + server.getPort()
                + "\"}}";
    }

    @Test
    void organizationPasswordLoginSharesExistingOwnerAndRefreshesWithoutPassword() throws Exception {
        response("{\"SessionId\":\"s\",\"EndUserId\":\"canonical\",\"LoginToken\":\"login\",\"NextStage\":\"\"}");
        response("{\"LoginToken\":\"rotated\"}");
        response("{\"Data\":[]}");
        ClientOptions options = ClientOptions.builder().passwordAuthentication("ORG12345", "user", " secret+密码& ").build();
        Authentication auth = new Authentication(options, config, http, life);
        CallContext cancelled = CallContext.defaults(); cancelled.cancel();
        assertEquals("CANCELLED", assertThrows(BusinessException.class, () -> auth.ready(cancelled)).getCode());
        assertEquals(0, server.getRequestCount());
        ExecutorService pool = Executors.newFixedThreadPool(4);
        try {
            List<Future<?>> tasks = new ArrayList<>();
            for (int i=0; i<4; i++) tasks.add(pool.submit(() -> auth.ready(CallContext.defaults())));
            for (Future<?> task : tasks) task.get(10, TimeUnit.SECONDS);
        } finally { pool.shutdownNow(); }
        assertEquals(1, server.getRequestCount());
        assertEquals("canonical", auth.current().endUserId);
        auth.refresh(CallContext.defaults());
        auth.call(CallContext.defaults(), "ListAgentInstances", Collections.emptyMap());
        RecordedRequest first = server.takeRequest(1, TimeUnit.SECONDS);
        assertNotNull(first); assertNull(first.getUrl().query()); assertEquals("POST", first.getMethod());
        String passwordBody = java.net.URLDecoder.decode(first.getBody().utf8(), "UTF-8");
        assertTrue(passwordBody.contains("LoginIdentifier=ORG12345"));
        assertTrue(passwordBody.contains("Password= secret+密码& "));
        assertTrue(passwordBody.contains("CurrentStage=ADPassword"));
        assertTrue(passwordBody.contains("Version=2021-02-20"));
        assertFalse(passwordBody.contains("OfficeSiteId"));
        for (int i=0; i<2; i++) {
            RecordedRequest request = server.takeRequest(1, TimeUnit.SECONDS);
            assertNotNull(request); String body = request.getBody().utf8();
            assertFalse(body.contains("Password")); assertFalse(body.contains("LoginIdentifier"));
            assertTrue(body.contains(i==0 ? "Action=RefreshLoginToken" : "LoginToken=rotated"));
        }
        assertFalse(options.toString().contains("secret"));
    }

    @Test
    void passwordChallengesAndFailuresNeverInstallIntermediateTokenOrRetry() {
        for (String reply : new String[] {
            "{\"SessionId\":\"s\",\"EndUserId\":\"u\",\"LoginToken\":\"intermediate\",\"NextStage\":\"MFAVerify\"}",
            "{\"SessionId\":\"s\",\"EndUserId\":\"u\",\"LoginToken\":\"intermediate\",\"NextStage\":\"ChangePassword\"}",
            "{\"Code\":\"WrongPassword\",\"Message\":\"private-password\"}", "{\"LoginToken\":\"incomplete\"}",
            "{\"SessionId\":\" \",\"EndUserId\":\"user\",\"LoginToken\":\"token\"}",
            "{\"SessionId\":\"s\",\"EndUserId\":\" \",\"LoginToken\":\"token\"}",
            "{\"SessionId\":\"s\",\"EndUserId\":\"user\",\"LoginToken\":\" \"}"}) {
            int count = server.getRequestCount(); response(reply);
            Authentication auth = new Authentication(ClientOptions.builder().passwordAuthentication("org", "user", "private-password").build(), config, http, life);
            BusinessException failure = assertThrows(BusinessException.class, () -> auth.ready(CallContext.defaults()));
            if (reply.contains("NextStage")) assertEquals("LOGIN_CHALLENGE_REQUIRED", failure.getCode());
            assertFalse(failure.toString().contains("private-password")); assertNull(auth.current());
            assertEquals("UNAUTHENTICATED", assertThrows(BusinessException.class, () -> auth.ready(CallContext.defaults())).getCode());
            assertEquals(count+1, server.getRequestCount());
        }
    }

    @Test
    void organizationLoginIsExclusiveAndRequiresAllFields() {
        assertThrows(BusinessException.class, () -> ClientOptions.builder().passwordAuthentication("org", "user", " ").build());
        assertThrows(BusinessException.class, () -> ClientOptions.builder().passwordAuthentication("org", "user", "p").authCode("a").build());
        assertThrows(BusinessException.class, () -> ClientOptions.builder().passwordAuthentication("org", "user", "p").accessKey("a", "s").build());
        assertThrows(BusinessException.class, () -> ClientOptions.builder().passwordAuthentication("org", "user", "p").loginToken("l").sessionId("s").endUserId("u").build());
        Authentication auth = new Authentication(ClientOptions.builder().passwordAuthentication("org", "user", "p").build(), config, http, life);
        life.close();
        assertEquals("CLIENT_CLOSED", assertThrows(BusinessException.class, () -> auth.ready(CallContext.defaults())).getCode());
        assertEquals(0, server.getRequestCount());
    }

    @Test
    void authCodeExchangeAndRefreshAreSingleFlightAndNeverEnterUrl() throws Exception {
        response(
                "{\"StsTokenModel\":{\"SessionId\":\"s\",\"EndUserId\":\"u\",\"LoginToken\":\"login-secret\"}}");
        response("{\"LoginToken\":\"refreshed-secret\"}");
        for (int i = 0; i < 8; i++) {
            response("{\"Data\":[]}");
        }
        Authentication auth =
                new Authentication(
                        ClientOptions.builder().authCode("one-use-secret").build(),
                        config,
                        http,
                        life);
        assertEquals(0, server.getRequestCount());
        ExecutorService pool = Executors.newFixedThreadPool(8);
        try {
            List<Future<?>> results = new ArrayList<>();
            for (int i = 0; i < 8; i++) {
                results.add(
                        pool.submit(
                                () ->
                                        auth.call(
                                                CallContext.defaults(),
                                                "ListAgentInstances",
                                                Collections.emptyMap())));
            }
            for (Future<?> r : results) {
                r.get(10, TimeUnit.SECONDS);
            }
        } finally {
            pool.shutdownNow();
        }
        assertEquals(10, server.getRequestCount());
        for (int i = 0; i < 10; i++) {
            RecordedRequest request = server.takeRequest(1, TimeUnit.SECONDS);
            assertNotNull(request);
            assertFalse(request.getUrl().toString().contains("secret"));
            String body = request.getBody().utf8();
            assertTrue(
                    i == 0
                            ? body.contains("Action=GetStsToken") && body.contains("one-use-secret")
                            : i == 1
                                    ? body.contains("Action=RefreshLoginToken")
                                    : body.contains("refreshed-secret"));
        }
    }

    @Test
    void failedRefreshDoesNotReexchangeConsumedAuthCode() throws Exception {
        response(
                "{\"StsTokenModel\":{\"SessionId\":\"s\",\"EndUserId\":\"u\",\"LoginToken\":\"staged\"}}");
        server.enqueue(new MockResponse.Builder().code(503).body("secret must not leak").build());
        Authentication auth =
                new Authentication(
                        ClientOptions.builder().authCode("once").build(), config, http, life);
        BusinessException failure =
                assertThrows(
                        BusinessException.class,
                        () ->
                                auth.call(
                                        CallContext.defaults(),
                                        "ListAgentInstances",
                                        Collections.emptyMap()));
        assertFalse(failure.toString().contains("secret"));
        response("{\"LoginToken\":\"refreshed\"}");
        response("{\"Data\":[]}");
        auth.call(CallContext.defaults(), "ListAgentInstances", Collections.emptyMap());
        server.takeRequest();
        server.takeRequest();
        assertTrue(server.takeRequest().getBody().utf8().contains("Action=RefreshLoginToken"));
        assertEquals(4, server.getRequestCount());
    }

    @Test
    void seededLoginAndOwnerChangeFailClosed() {
        Authentication auth =
                new Authentication(
                        ClientOptions.builder()
                                .loginToken("seed")
                                .sessionId("s")
                                .endUserId("u")
                                .build(),
                        config,
                        http,
                        life);
        response(ticket("u-one"));
        assertEquals("u-one", auth.ticket(CallContext.defaults()).userId);
        response(ticket("u-two"));
        assertEquals(
                "UNAUTHENTICATED",
                assertThrows(BusinessException.class, () -> auth.ticket(CallContext.defaults()))
                        .getCode());
        assertThrows(BusinessException.class, () -> auth.ticket(CallContext.defaults()));
        assertEquals(2, server.getRequestCount());
    }

    @Test
    void runtimeRoutingIsInQueryAndCredentialsOnlyInBody() throws Exception {
        Authentication auth =
                new Authentication(
                        ClientOptions.builder()
                                .loginToken("seed-secret")
                                .sessionId("session-secret")
                                .endUserId("u")
                                .build(),
                        config,
                        http,
                        life);
        response("{\"Data\":{}}");
        Map<String, String> p = new HashMap<>();
        p.put("RuntimeId", "r");
        p.put("DataType", "agent.models");
        p.put("MaxSchemaVersion", "1");
        auth.call(CallContext.defaults(), "GetRuntimeData", p);
        RecordedRequest r = server.takeRequest();
        assertEquals("GetRuntimeData", r.getUrl().queryParameter("Action"));
        assertNull(r.getUrl().queryParameter("LoginToken"));
        assertTrue(r.getBody().utf8().contains("seed-secret"));
    }

    @Test
    void redirectNeverForwardsCredentialBodyAndDeadlineActuallyStopsIo() {
        server.enqueue(
                new MockResponse.Builder()
                        .code(307)
                        .addHeader("Location", server.url("/other"))
                        .build());
        assertThrows(
                BusinessException.class,
                () ->
                        http.call(
                                CallContext.defaults(),
                                config.getAppStreamEndpoint(),
                                "X",
                                "1",
                                Collections.singletonMap("LoginToken", "secret")));
        assertEquals(1, server.getRequestCount());
        server.enqueue(
                new MockResponse.Builder().headersDelay(2, TimeUnit.SECONDS).body("{}").build());
        long start = System.nanoTime();
        assertEquals(
                "TIMEOUT",
                assertThrows(
                                BusinessException.class,
                                () ->
                                        http.call(
                                                CallContext.withTimeout(Duration.ofMillis(100)),
                                                config.getAppStreamEndpoint(),
                                                "X",
                                                "1",
                                                Collections.emptyMap()))
                        .getCode());
        assertTrue(System.nanoTime() - start < TimeUnit.SECONDS.toNanos(1));
    }

    @Test
    void productionRejectsUntrustedCertificate() {
        try (HttpRpc production = new HttpRpc(Duration.ofSeconds(2), life)) {
            assertThrows(
                    BusinessException.class,
                    () ->
                            production.call(
                                    CallContext.defaults(),
                                    config.getAppStreamEndpoint(),
                                    "X",
                                    "1",
                                    Collections.emptyMap()));
            assertEquals(0, server.getRequestCount());
        }
    }

    @Test
    void verifiedCredentialUpdatePreservesOwnerAndFailedReplacementKeepsOldTuple()
            throws Exception {
        ClientOptions old =
                ClientOptions.builder()
                        .loginToken("old")
                        .sessionId("old-session")
                        .endUserId("user")
                        .build();
        Authentication auth = new Authentication(old, config, http, life);
        try (CallContext ctx = CallContext.defaults()) {
            response(ticket("owner"));
            auth.ticket(ctx);
            response(ticket("owner"));
            auth.updateLoginCredentials(
                    ctx,
                    ClientOptions.builder()
                            .loginToken("new")
                            .sessionId("new-session")
                            .endUserId("user")
                            .build());
            response("{\"Data\":[]}");
            auth.call(ctx, "ListAgentInstances", Collections.emptyMap());
            server.takeRequest();
            server.takeRequest();
            String updated = server.takeRequest().getBody().utf8();
            assertTrue(updated.contains("SessionId=new-session"));
            assertTrue(updated.contains("LoginToken=new"));
            response(ticket("foreign"));
            assertEquals(
                    "UNAUTHENTICATED",
                    assertThrows(
                                    BusinessException.class,
                                    () ->
                                            auth.updateLoginCredentials(
                                                    ctx,
                                                    ClientOptions.builder()
                                                            .loginToken("foreign")
                                                            .sessionId("foreign-session")
                                                            .endUserId("user")
                                                            .build()))
                            .getCode());
            response("{\"Data\":[]}");
            auth.call(ctx, "ListAgentInstances", Collections.emptyMap());
            server.takeRequest();
            String retained = server.takeRequest().getBody().utf8();
            assertTrue(retained.contains("SessionId=new-session"));
            assertFalse(retained.contains("foreign"));
            assertFalse(life.isClosed());
        }
    }

    @Test
    void firstReplacementBindsOldIdentityAndRejectsForeignCandidatesWithoutChangingTheTuple() throws Exception {
        Authentication auth = new Authentication(ClientOptions.builder().loginToken("old-secret")
                .sessionId("old-session").endUserId("user").loginRegionId("cn-hangzhou").build(), config, http, life);
        response(ticket("old-owner"));
        response(ticket("foreign-owner"));
        try (CallContext context = CallContext.defaults()) {
            assertEquals("UNAUTHENTICATED", assertThrows(BusinessException.class, () -> auth.updateLoginCredentials(context,
                    ClientOptions.builder().loginToken("new-secret").sessionId("new-session")
                            .endUserId("user").loginRegionId("cn-hangzhou").build())).getCode());
            String old = server.takeRequest().getBody().utf8(), candidate = server.takeRequest().getBody().utf8();
            assertTrue(old.contains("LoginToken=old-secret")); assertTrue(old.contains("LoginRegionId=cn-hangzhou"));
            assertTrue(candidate.contains("LoginToken=new-secret"));
            assertEquals("old-secret", auth.current().loginToken);
            assertFalse(life.isClosed());
        }
    }

    @Test
    void replacementRejectsChangedApiAndWebSocketPathsAndKeepsTheOldCredential() {
        ClientOptions original = ClientOptions.builder().loginToken("old").sessionId("s").endUserId("u").build();
        Authentication auth = new Authentication(original, config, http, life);
        ClientOptions replacement = ClientOptions.builder().loginToken("new").sessionId("next").endUserId("u").build();
        try (CallContext context = CallContext.defaults()) {
            response(ticket("owner")); auth.ticket(context);
            for (String scheme : new String[] {"https", "wss"}) {
                String endpoint = scheme + "://localhost:" + server.getPort();
                response(ticket("owner").replace(endpoint, endpoint + "/changed"));
                assertEquals("UNAUTHENTICATED", assertThrows(BusinessException.class,
                        () -> auth.updateLoginCredentials(context, replacement)).getCode());
                assertEquals("old", auth.current().loginToken);
                assertFalse(life.isClosed());
            }
        }
    }
}
