package com.aliyun.wuying.sdk;

import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.*;
import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.internal.http.*;
import com.aliyun.wuying.sdk.manager.RuntimeManager;
import com.aliyun.wuying.sdk.model.*;

import mockwebserver3.*;

import okhttp3.Protocol;
import okhttp3.tls.*;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;

import java.net.URLDecoder;
import java.nio.file.*;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;

class RuntimeCommandTest {
    @TempDir Path directory;
    MockWebServer server;
    HandshakeCertificates trust;

    @BeforeEach
    void start() throws Exception {
        HeldCertificate cert =
                new HeldCertificate.Builder().addSubjectAlternativeName("localhost").build();
        trust =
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
    }

    @AfterEach
    void stop() {
        server.close();
    }

    WuyingClient client(boolean admin) {
        ClientOptions options =
                admin
                        ? ClientOptions.builder().accessKey("fixture-ak", "fixture-sk").build()
                        : ClientOptions.builder()
                                .loginToken("login")
                                .sessionId("s")
                                .endUserId("u")
                                .build();
        SdkConfig config =
                SdkConfig.builder()
                        .salesEndpoint(server.url("/").toString())
                        .dataPath(directory.resolve("user.db"))
                        .build();
        return new WuyingClient(
                options,
                config,
                new ClientEnvironment() {
                    @Override
                    public HttpRpc http(SdkConfig c, Lifetime life) {
                        return HttpTestFactory.trusted(trust, life);
                    }
                });
    }

    static RunCommandRequest request() {
        RunCommandRequest r = new RunCommandRequest();
        r.regionId = "cn-hangzhou";
        r.desktopIds = Arrays.asList("a", "b");
        r.type = "RunPowerShellScript";
        r.commandContent = "write-output private-script";
        r.pollIntervalMs = 10L;
        return r;
    }

    static SubscribeCommandRequest observe() {
        SubscribeCommandRequest r = new SubscribeCommandRequest();
        r.regionId = "cn-hangzhou";
        r.desktopIds = Arrays.asList("a", "b");
        r.invokeId = "invoke";
        r.pollIntervalMs = 10L;
        return r;
    }

    void reply(String value) {
        server.enqueue(new MockResponse.Builder().body(value).build());
    }

    static String page(String rows) {
        return "{\"Invocations\":[{\"InvokeId\":\"invoke\",\"InvokeDesktops\":[" + rows + "]}]}";
    }

    static String row(String id, String status, String exit, String output) {
        return "{\"DesktopId\":\""
                + id
                + "\",\"InvocationStatus\":\""
                + status
                + "\",\"Output\":\""
                + output
                + "\""
                + (exit == null ? "" : ",\"ExitCode\":" + exit)
                + "}";
    }

    static <T> T get(CompletionStage<T> stage) throws Exception {
        return stage.toCompletableFuture().get(5, TimeUnit.SECONDS);
    }

    static BusinessException failure(CompletionStage<?> stage) {
        return BusinessService.unwrap(
                assertThrows(
                        ExecutionException.class,
                        () -> stage.toCompletableFuture().get(5, TimeUnit.SECONDS)));
    }

    static Map<String, String> params(RecordedRequest request) throws Exception {
        Map<String, String> p = new LinkedHashMap<>();
        for (String part : request.getBody().utf8().split("&")) {
            String[] pair = part.split("=", 2);
            p.put(URLDecoder.decode(pair[0], "UTF-8"), URLDecoder.decode(pair[1], "UTF-8"));
        }
        return p;
    }

    static class SubscriptionListener implements RuntimeCommandListener {
        final List<RuntimeCommandEvent> events = new CopyOnWriteArrayList<>();
        final CompletableFuture<RuntimeCommandEvent> completed = new CompletableFuture<>();
        final CompletableFuture<BusinessException> error = new CompletableFuture<>();

        public void onEvent(RuntimeCommandEvent e) {
            events.add(e);
            if ("completed".equals(e.kind)) completed.complete(e);
        }

        public void onError(BusinessException e) {
            error.complete(e);
        }
    }

    @Test
    void signsOnceAndDeliversSnapshotsExitCodesAndAggregateCompletion() throws Exception {
        try (WuyingClient client = client(true);
                CallContext ctx = CallContext.withTimeout(Duration.ofSeconds(5))) {
            reply("{\"InvokeId\":\"invoke\",\"RequestId\":\"r\"}");
            reply(page(row("a", "Running", null, "part") + "," + row("b", "Pending", null, "")));
            reply(
                    page(
                            row("a", "Success", "0", "whole")
                                    + ","
                                    + row("b", "Failed", "7", "failure")));
            SubscriptionListener observer = new SubscriptionListener();
            RuntimeCommandSubscription sub =
                    get(client.buildRuntimeManager(ctx).runCommand(request(), observer, ctx));
            RuntimeCommandEvent completed = observer.completed.get(5, TimeUnit.SECONDS);
            assertFalse(completed.allSucceeded);
            assertEquals("whole", completed.results.get(0).output);
            assertEquals("7", completed.results.get(1).exitCode);
            assertEquals(6, observer.events.size());
            assertEquals("accepted", observer.events.get(0).kind);
            assertEquals("invoke", sub.getReceipt().invokeId);
            assertEquals(3, server.getRequestCount());
            assertFalse(Files.exists(directory.resolve("user.db")));
            for (int i = 0; i < 3; i++) {
                Map<String, String> p = params(server.takeRequest());
                String signature = p.remove("Signature");
                assertEquals(HttpRpc.sign(p, "fixture-sk"), signature);
                assertEquals("2020-09-30", p.get("Version"));
                assertFalse(p.containsKey("LoginToken"));
                if (i == 0) {
                    assertEquals("RunCommand", p.get("Action"));
                    assertEquals(request().commandContent, p.get("CommandContent"));
                } else {
                    assertEquals("DescribeInvocations", p.get("Action"));
                    assertEquals("PlainText", p.get("ContentEncoding"));
                    assertEquals("true", p.get("IncludeOutput"));
                }
            }
            sub.unsubscribe();
        }
    }

    @Test
    void userModeIsReservedAndNeverSubmitsOrQueries() throws Exception {
        try (WuyingClient client = client(false);
                CallContext ctx = CallContext.defaults()) {
            RuntimeManager runtime = client.buildRuntimeManager(ctx);
            assertEquals(
                    "UNSUPPORTED",
                    failure(runtime.runCommand(request(), new SubscriptionListener(), ctx)).getCode());
            assertEquals(
                    "UNSUPPORTED",
                    failure(runtime.subscribeCommand(observe(), new SubscriptionListener(), ctx)).getCode());
            assertEquals(0, server.getRequestCount());
        }
    }

    @Test
    void invalidScopeIsLocalAndUnknownWriteIsNeverRetried() throws Exception {
        try (WuyingClient client = client(true);
                CallContext ctx = CallContext.defaults()) {
            RuntimeManager runtime = client.buildRuntimeManager(ctx);
            RunCommandRequest r = request();
            r.desktopIds = Collections.emptyList();
            assertEquals(
                    "INVALID_ARGUMENT",
                    failure(runtime.runCommand(r, new SubscriptionListener(), ctx)).getCode());
            r = request();
            r.commandContent = "bad*";
            r.contentEncoding = "Base64";
            assertEquals(
                    "INVALID_ARGUMENT",
                    failure(runtime.runCommand(r, new SubscriptionListener(), ctx)).getCode());
            server.enqueue(
                    new MockResponse.Builder()
                            .code(504)
                            .body(
                                    "{\"Code\":\"Timeout\",\"Message\":\"fixture-sk"
                                            + " private-script\"}")
                            .build());
            BusinessException error = failure(runtime.runCommand(request(), new SubscriptionListener(), ctx));
            assertEquals("unknown", error.getOutcome());
            assertFalse(error.toString().contains("fixture-"));
            assertEquals(1, server.getRequestCount());
            client.close();
            assertEquals(
                    "CLIENT_CLOSED",
                    failure(runtime.runCommand(request(), new SubscriptionListener(), ctx)).getCode());
        }
    }

    @Test
    void missingTargetsDoNotCompleteAndResumeDoesNotExecute() throws Exception {
        try (WuyingClient client = client(true);
                CallContext ctx = CallContext.withTimeout(Duration.ofMillis(200))) {
            for (int i = 0; i < 30; i++) reply(page(row("a", "Success", "0", "done")));
            SubscriptionListener observer = new SubscriptionListener();
            get(client.buildRuntimeManager(ctx).subscribeCommand(observe(), observer, ctx));
            assertEquals("TIMEOUT", observer.error.get(5, TimeUnit.SECONDS).getCode());
            assertFalse(observer.completed.isDone());
            int calls = server.getRequestCount();
            for (int i = 0; i < calls; i++)
                assertEquals("DescribeInvocations", params(server.takeRequest()).get("Action"));
        }
    }

    @Test
    void duplicatePageAndForeignResultsNeverReachObservers() throws Exception {
        try (WuyingClient client = client(true);
                CallContext ctx = CallContext.defaults()) {
            String first = page(row("a", "Success", "0", "private-output"));
            reply(first.substring(0, first.length() - 1) + ",\"NextToken\":\"cursor\"}");
            reply(page(row("a", "Success", "0", "private-output")));
            SubscriptionListener observer = new SubscriptionListener();
            get(client.buildRuntimeManager(ctx).subscribeCommand(observe(), observer, ctx));
            assertEquals("PROTOCOL_ERROR", observer.error.get(5, TimeUnit.SECONDS).getCode());
            assertTrue(observer.events.isEmpty());
        }
    }

    @Test
    void closeFromAcceptedCallbackKeepsReceiptAndDoesNotStartAQuery() throws Exception {
        try (WuyingClient client = client(true);
                CallContext ctx = CallContext.defaults()) {
            reply("{\"InvokeId\":\"invoke\",\"RequestId\":\"r\"}");
            SubscriptionListener observer =
                    new SubscriptionListener() {
                        @Override
                        public void onEvent(RuntimeCommandEvent e) {
                            super.onEvent(e);
                            if ("accepted".equals(e.kind)) client.close();
                        }
                    };
            RuntimeCommandSubscription sub =
                    get(client.buildRuntimeManager(ctx).runCommand(request(), observer, ctx));
            assertEquals("invoke", sub.getReceipt().invokeId);
            assertEquals("CLIENT_CLOSED", observer.error.get(5, TimeUnit.SECONDS).getCode());
            assertEquals(1, server.getRequestCount());
        }
    }

    @Test
    void unsubscribeAndCallerCancellationNeverStopTheRemoteCommand() throws Exception {
        for (boolean unsubscribe : new boolean[] {true, false})
            try (WuyingClient client = client(true);
                    CallContext ctx = CallContext.defaults()) {
                server.enqueue(
                        new MockResponse.Builder()
                                .headersDelay(1, TimeUnit.SECONDS)
                                .body("{}")
                                .build());
                SubscriptionListener observer = new SubscriptionListener();
                RuntimeCommandSubscription sub =
                        get(
                                client.buildRuntimeManager(ctx)
                                        .subscribeCommand(observe(), observer, ctx));
                assertNotNull(server.takeRequest(5, TimeUnit.SECONDS));
                if (unsubscribe) {
                    sub.unsubscribe();
                    assertFalse(observer.error.isDone());
                } else {
                    ctx.cancel();
                    assertEquals("CANCELLED", observer.error.get(5, TimeUnit.SECONDS).getCode());
                }
                assertFalse(observer.completed.isDone());
            }
    }

    @Test
    void observationRejectionKeepsAcceptedExecutionUnknown() throws Exception {
        try (WuyingClient client = client(true);
                CallContext ctx = CallContext.defaults()) {
            reply("{\"InvokeId\":\"invoke\",\"RequestId\":\"r\"}");
            server.enqueue(
                    new MockResponse.Builder()
                            .code(403)
                            .body("{\"Code\":\"Denied\",\"Message\":\"private-script fixture-sk\"}")
                            .build());
            SubscriptionListener observer = new SubscriptionListener();
            RuntimeCommandSubscription sub =
                    get(client.buildRuntimeManager(ctx).runCommand(request(), observer, ctx));
            assertEquals("unknown", observer.error.get(5, TimeUnit.SECONDS).getOutcome());
            assertEquals("invoke", sub.getReceipt().invokeId);
            assertFalse(observer.completed.isDone());
        }
    }

    @Test
    void int64OutputBoundsAndMissingSuccessExitCodeArePreserved() throws Exception {
        try (WuyingClient client = client(true);
                CallContext ctx = CallContext.defaults()) {
            char[] content = new char[16385];
            Arrays.fill(content, 'x');
            reply(
                    page(
                            row("a", "Failed", "9223372036854775807", new String(content))
                                    + ","
                                    + row("b", "Success", "0", "")));
            SubscriptionListener observer = new SubscriptionListener();
            get(client.buildRuntimeManager(ctx).subscribeCommand(observe(), observer, ctx));
            RuntimeCommandEvent result = observer.completed.get(5, TimeUnit.SECONDS);
            assertEquals("9223372036854775807", result.results.get(0).exitCode);
            assertEquals(16384, result.results.get(0).output.length());
            assertTrue(result.results.get(0).outputTruncated);
            reply(page(row("a", "Success", null, "incomplete")));
            SubscriptionListener malformed = new SubscriptionListener();
            get(client.buildRuntimeManager(ctx).subscribeCommand(observe(), malformed, ctx));
            assertEquals("PROTOCOL_ERROR", malformed.error.get(5, TimeUnit.SECONDS).getCode());
            assertTrue(malformed.events.isEmpty());
        }
    }

    @Test void administratorRuntimeRejectsUserDirectoryAndCloudQueries() throws Exception {
        try (WuyingClient c = client(true)) {
            RuntimeManager runtime = c.buildRuntimeManager(CallContext.defaults());
            assertEquals("UNSUPPORTED", failure(runtime.listRuntimes(CallContext.defaults())).getCode());
            assertEquals("UNSUPPORTED", failure(runtime.describeCreditUsageInfo(null,CallContext.defaults())).getCode());
            assertEquals(0,server.getRequestCount());
        }
    }
}
