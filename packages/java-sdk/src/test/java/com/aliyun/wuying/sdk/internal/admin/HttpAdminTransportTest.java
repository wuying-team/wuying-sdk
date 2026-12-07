package com.aliyun.wuying.sdk.internal.admin;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.function.Executable;

class HttpAdminTransportTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String TOKEN = "test-token-value";
    private static final String TARGET = "user-1";
    private static final String GROUP = "agv_group";

    private HttpServer server;
    private ExecutorService serverExecutor;
    private final List<RecordedRequest> requests =
            Collections.synchronizedList(new ArrayList<RecordedRequest>());
    private volatile Responder responder;
    private volatile Throwable responderFailure;
    private URI baseUri;
    private HttpAdminTransport transport;

    @BeforeEach
    void setUp() throws IOException {
        responder = request -> Response.json(500, "{\"code\":\"unexpected_test_request\"}");
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        serverExecutor = Executors.newCachedThreadPool();
        server.setExecutor(serverExecutor);
        server.createContext("/", this::handle);
        server.start();
        baseUri = URI.create("http://127.0.0.1:" + server.getAddress().getPort());
        transport = new HttpAdminTransport(baseUri, Duration.ofSeconds(2), Duration.ofSeconds(2));
    }

    @AfterEach
    void tearDown() {
        if (transport != null) {
            transport.close();
        }
        if (server != null) {
            server.stop(0);
        }
        if (serverExecutor != null) {
            serverExecutor.shutdownNow();
        }
        if (responderFailure != null) {
            AssertionError failure = new AssertionError("fake HTTP responder failed");
            failure.initCause(responderFailure);
            throw failure;
        }
    }

    @Test
    void getsGroupWithStrictRequestAndResponseFields() throws Exception {
        responder = request -> Response.json(200, groupJson(
                TARGET,
                GROUP,
                "ACTIVE",
                "CURRENT",
                "[{\"fromSeq\":\"1\",\"toSeq\":\"7\"},{\"fromSeq\":\"9\",\"toSeq\":\"12\"}]"));

        UserGroup group = transport.getGroup(AdminToken.of(TOKEN), TARGET, GROUP);

        assertEquals(TARGET, group.targetUserId());
        assertEquals(GROUP, group.groupId());
        assertEquals(GroupState.ACTIVE, group.groupState());
        assertEquals(AssociationState.CURRENT, group.associationState());
        assertEquals(2, group.readScope().readableRanges().size());
        assertEquals(1L, group.readScope().readableRanges().get(0).fromSeq());
        assertEquals(7L, group.readScope().readableRanges().get(0).toSeq());
        assertEquals(9L, group.readScope().readableRanges().get(1).fromSeq());
        assertEquals(12L, group.readScope().readableRanges().get(1).toSeq());

        assertEquals(1, requests.size());
        RecordedRequest request = requests.get(0);
        assertEquals("POST", request.method);
        assertEquals("/mc/admin/v1/group/get", request.path);
        assertNull(request.rawQuery);
        assertEquals("Bearer " + TOKEN, request.authorization);
        assertTrue(request.contentType.startsWith("application/json"));
        JsonNode sent = request.json();
        assertEquals(2, sent.size());
        assertEquals(TARGET, sent.get("targetUserId").asText());
        assertEquals(GROUP, sent.get("groupId").asText());
        assertFalse(new String(request.body, StandardCharsets.UTF_8).contains(TOKEN));
    }

    @Test
    void periodicWatermarkReadUsesAuthorizedGroupProjection() {
        responder = request -> Response.json(200, groupJson(TARGET, GROUP, "ACTIVE", "CURRENT",
                "[{\"fromSeq\":\"1\",\"toSeq\":\"2\"}]"));
        AtomicLong observed = new AtomicLong(-1L);
        SubscriptionTransportListener listener = new SubscriptionTransportListener() {
            @Override public void onAck(SubscriptionAck ack) { }
            @Override public void onMessage(DurableMessage message) { }
            @Override public void onPersistedWatermark(long seq) { observed.set(seq); }
            @Override public void onDisconnected(Throwable cause) { }
            @Override public void onTerminated(SubscriptionTermination termination) { }
        };
        HttpAdminTransport.WatermarkListener poller = transport.new WatermarkListener(
                AdminToken.of(TOKEN), new SubscriptionOpenRequest(TARGET, GROUP, 0), listener);
        poller.poll();
        assertEquals(2L, observed.get());
        assertEquals("/mc/admin/v1/group/get", requests.get(0).path);
        assertEquals("Bearer " + TOKEN, requests.get(0).authorization);
    }

    @Test
    void watermarkPollReconnectsOnTokenRejectionButRetriesTemporaryOutage() {
        AtomicReference<SubscriptionTermination> terminal = new AtomicReference<>();
        AtomicReference<Throwable> disconnect = new AtomicReference<>();
        SubscriptionTransportListener listener = new SubscriptionTransportListener() {
            @Override public void onAck(SubscriptionAck ack) { }
            @Override public void onMessage(DurableMessage message) { }
            @Override public void onDisconnected(Throwable cause) { disconnect.set(cause); }
            @Override public void onTerminated(SubscriptionTermination value) { terminal.set(value); }
        };
        HttpAdminTransport.WatermarkListener poller = transport.new WatermarkListener(
                AdminToken.of(TOKEN), new SubscriptionOpenRequest(TARGET, GROUP, 0), listener);
        responder = request -> Response.json(503, "{\"code\":\"unavailable\"}");
        poller.poll();
        assertNull(terminal.get());
        responder = request -> Response.json(403, "{\"code\":\"forbidden\"}");
        poller.poll();
        assertNull(terminal.get());
        assertEquals(AdminSdkException.ErrorCode.TRANSPORT_ERROR,
                ((AdminSdkException) disconnect.get()).code());
        assertTrue(((AdminSdkException) disconnect.get()).retryable());
    }

    @Test
    void closedTransportRejectsEveryHttpOperationWithoutNetworkRequests() {
        transport.close();
        AdminToken token = AdminToken.of(TOKEN);
        List<Executable> calls = Arrays.asList(
                () -> transport.listAuthorizedUsers(token, null, 10),
                () -> transport.listGroups(token, TARGET, null, 10),
                () -> transport.getGroup(token, TARGET, GROUP),
                () -> transport.exportHistory(token, new HistoryQuery(TARGET, GROUP, null, 0, 10)),
                () -> transport.backfill(token, new BackfillRequest(TARGET, GROUP, 0, 1, 10)),
                () -> transport.publishDurable(token, new PublishRequest(TARGET, GROUP, "stable-id",
                        new DurablePayload(new byte[] {1}))));
        for (Executable call : calls) {
            AdminSdkException failure = assertThrows(AdminSdkException.class, call);
            assertEquals(AdminSdkException.ErrorCode.CLIENT_CLOSED, failure.code());
            assertFalse(failure.retryable());
        }
        assertTrue(requests.isEmpty());
    }

    @Test
    void oldPollCredentialReopensWithCurrentProviderAndRepeatedRejectionUsesExistingBudget() {
        responder = request -> Response.json(403, "{\"code\":\"forbidden\"}");
        java.util.concurrent.CopyOnWriteArrayList<HttpAdminTransport.WatermarkListener> pollers =
                new java.util.concurrent.CopyOnWriteArrayList<>();
        java.util.concurrent.CopyOnWriteArrayList<String> handshakeTokens =
                new java.util.concurrent.CopyOnWriteArrayList<>();
        java.util.concurrent.atomic.AtomicInteger tokens = new java.util.concurrent.atomic.AtomicInteger();
        AdminTransport adapter = (AdminTransport) java.lang.reflect.Proxy.newProxyInstance(
                AdminTransport.class.getClassLoader(), new Class<?>[] {AdminTransport.class},
                (proxy, method, arguments) -> {
                    if ("close".equals(method.getName())) { return null; }
                    if (!"openSubscription".equals(method.getName())) { throw new AssertionError(method.getName()); }
                    AdminToken token = (AdminToken) arguments[0];
                    handshakeTokens.add(token.value());
                    HttpAdminTransport.WatermarkListener poller = transport.new WatermarkListener(token,
                            (SubscriptionOpenRequest) arguments[1], (SubscriptionTransportListener) arguments[2]);
                    pollers.add(poller);
                    poller.onAck(new SubscriptionAck("subscription-" + pollers.size(), 1));
                    return (SubscriptionStream) () -> { };
                });
        try (AdminImClient client = AdminImClient.builder().transport(adapter)
                .tokenProvider(() -> AdminToken.of("rotating-" + tokens.incrementAndGet()))
                .cursorStore("administrator", new MemoryCursorStore()).build()) {
            GroupSubscription handle = client.subscribeGroup(TARGET, GROUP, message -> { });
            TestAwait.await("first poll subscription active", () -> handle.state() == GroupSubscriptionState.ACTIVE);
            pollers.get(0).poll();
            TestAwait.await("one reconnect with current credential", () -> pollers.size() == 2
                    && handle.state() == GroupSubscriptionState.ACTIVE);
            assertEquals(Arrays.asList("rotating-1", "rotating-2"), handshakeTokens);
            assertEquals("Bearer rotating-1", requests.get(0).authorization);
            pollers.get(1).poll();
            TestAwait.await("repeated poll rejection pauses", () -> handle.state() == GroupSubscriptionState.PAUSED);
            assertEquals(2, pollers.size());
            assertEquals(2, tokens.get());
            assertEquals(SubscriptionPauseReason.TRANSPORT_ERROR, handle.pause().get().reason());
            handle.resume();
            TestAwait.await("explicit resume admits a new bounded attempt", () -> pollers.size() == 3);
            assertEquals("rotating-3", handshakeTokens.get(2));
        }
    }

    @Test
    void parsesClosedGroupAndHistoricalAssociation() throws Exception {
        responder = request -> Response.json(
                200, groupJson(TARGET, GROUP, "CLOSED", "HISTORICAL", "[]"));

        UserGroup group = transport.getGroup(AdminToken.of(TOKEN), TARGET, GROUP);

        assertEquals(GroupState.CLOSED, group.groupState());
        assertEquals(AssociationState.HISTORICAL, group.associationState());
        assertTrue(group.readScope().readableRanges().isEmpty());
    }

    @Test
    void exportsTwoPagesFromOneNonExpandingSnapshotWithExactBytes() throws Exception {
        byte[] firstPayload = new byte[] {0, 1, 2, (byte) 0x80, (byte) 0xff};
        byte[] secondPayload = "second".getBytes(StandardCharsets.UTF_8);
        byte[] thirdPayload = "third".getBytes(StandardCharsets.UTF_8);
        byte[] fourthPayload = "fourth".getBytes(StandardCharsets.UTF_8);

        responder = request -> {
            JsonNode body = request.json();
            String snapshotId = body.get("snapshotId").asText();
            if (snapshotId.isEmpty()) {
                return Response.json(200, exportJson(
                        GROUP,
                        "snap-1",
                        4,
                        new long[] {1, 2},
                        new String[] {"m1", "m2"},
                        new byte[][] {firstPayload, secondPayload},
                        2,
                        true));
            }
            assertEquals("snap-1", snapshotId);
            assertEquals("2", body.get("afterSeq").asText());
            assertEquals(2, body.get("limit").asInt());
            return Response.json(200, exportJson(
                    GROUP,
                    "snap-1",
                    4,
                    new long[] {3, 4},
                    new String[] {"m3", "m4"},
                    new byte[][] {thirdPayload, fourthPayload},
                    4,
                    false));
        };

        HistoryPage first = transport.exportHistory(
                AdminToken.of(TOKEN), new HistoryQuery(TARGET, GROUP, null, 0, 2));

        assertEquals("snap-1", first.snapshot().snapshotId());
        assertEquals(4L, first.snapshot().maxSeq());
        assertEquals(2L, first.nextAfterSeq());
        assertTrue(first.more());
        assertEquals(2, first.messages().size());
        assertEquals(1L, first.messages().get(0).seq());
        assertArrayEquals(firstPayload, first.messages().get(0).payload().data());
        assertArrayEquals(secondPayload, first.messages().get(1).payload().data());

        HistoryPage second = transport.exportHistory(
                AdminToken.of(TOKEN),
                new HistoryQuery(TARGET, GROUP, first.snapshot(), first.nextAfterSeq(), 2));

        assertEquals(first.snapshot(), second.snapshot());
        assertEquals(4L, second.nextAfterSeq());
        assertFalse(second.more());
        assertEquals(2, second.messages().size());
        assertEquals(3L, second.messages().get(0).seq());
        assertArrayEquals(thirdPayload, second.messages().get(0).payload().data());
        assertArrayEquals(fourthPayload, second.messages().get(1).payload().data());

        assertEquals(2, requests.size());
        assertEquals("/mc/admin/v1/history/export", requests.get(0).path);
        JsonNode firstRequest = requests.get(0).json();
        assertEquals(5, firstRequest.size());
        assertTrue(firstRequest.get("afterSeq").isTextual());
        assertEquals("0", firstRequest.get("afterSeq").asText());
        assertTrue(firstRequest.get("limit").isInt());
        assertEquals("", firstRequest.get("snapshotId").asText());
        JsonNode secondRequest = requests.get(1).json();
        assertEquals("2", secondRequest.get("afterSeq").asText());
        assertEquals("snap-1", secondRequest.get("snapshotId").asText());
        assertFalse(new String(requests.get(0).body, StandardCharsets.UTF_8).contains(TOKEN));
    }

    @Test
    void backfillsOneFrozenDurableWindow() throws Exception {
        byte[] payload = new byte[] {0, 1, (byte) 0xff};
        String encoded = Base64.getEncoder().encodeToString(payload);
        responder = request -> {
            JsonNode body = request.json();
            assertEquals("1", body.get("afterSeq").asText());
            assertEquals("2", body.get("throughSeq").asText());
            return Response.json(200,
                    "{\"groupId\":\"" + GROUP + "\",\"messages\":[{\"groupId\":\""
                            + GROUP + "\",\"seq\":\"2\",\"messageId\":\"m2\",\"dataBase64\":\""
                            + encoded + "\"}],\"nextAfterSeq\":\"2\",\"more\":false}");
        };
        BackfillPage page = transport.backfill(AdminToken.of(TOKEN),
                new BackfillRequest(TARGET, GROUP, 1, 2, 10));
        assertEquals(1, page.messages().size());
        assertEquals(2L, page.nextAfterSeq());
        assertFalse(page.more());
        assertArrayEquals(payload, page.messages().get(0).payload().data());
        assertEquals("/mc/admin/v1/history/backfill", requests.get(0).path);
    }

    @Test
    void rejectsBackfillGapsAndClosedGroup() {
        responder = request -> Response.json(200,
                "{\"groupId\":\"" + GROUP + "\",\"messages\":[{\"groupId\":\"" + GROUP
                        + "\",\"seq\":\"3\",\"messageId\":\"m3\",\"dataBase64\":\"eA==\"}],"
                        + "\"nextAfterSeq\":\"3\",\"more\":false}");
        AdminSdkException gap = assertThrows(AdminSdkException.class,
                () -> transport.backfill(AdminToken.of(TOKEN),
                        new BackfillRequest(TARGET, GROUP, 1, 3, 10)));
        assertEquals(AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, gap.code());
        responder = request -> Response.json(410, "{\"code\":\"group_not_ready\"}");
        AdminSdkException closed = assertThrows(AdminSdkException.class,
                () -> transport.backfill(AdminToken.of(TOKEN),
                        new BackfillRequest(TARGET, GROUP, 0, 1, 10)));
        assertEquals(AdminSdkException.ErrorCode.GROUP_NOT_READY, closed.code());
    }

    @Test
    void mapsHttpFailuresToTypedErrorsWithoutReadingBodies() {
        assertHttpFailure(401, AdminSdkException.ErrorCode.AUTHORIZATION_DENIED, false);
        assertHttpFailure(403, AdminSdkException.ErrorCode.AUTHORIZATION_DENIED, false);
        assertHttpFailure(404, AdminSdkException.ErrorCode.GROUP_NOT_FOUND, false);
        assertHttpFailure(410, AdminSdkException.ErrorCode.GROUP_NOT_READY, false);
        assertHttpFailure(409, AdminSdkException.ErrorCode.HISTORY_SNAPSHOT_MISMATCH, false);
        assertHttpFailure(413, AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, false);
        assertHttpFailure(503, AdminSdkException.ErrorCode.TRANSPORT_ERROR, true);
    }

    @Test
    void rejectsRedirectsWithoutFollowingLocation() {
        responder = request -> Response.redirect("/redirect-target");

        AdminSdkException failure = assertThrows(
                AdminSdkException.class,
                () -> transport.getGroup(AdminToken.of(TOKEN), TARGET, GROUP));

        assertEquals(AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, failure.code());
        assertFalse(failure.retryable());
        assertEquals(1, requests.size());
        assertEquals("/mc/admin/v1/group/get", requests.get(0).path);
    }

    @Test
    void exceptionsDoNotLeakTokenOrResponseBody() throws Exception {
        String marker = "SECRET_ERROR_BODY_MARKER";
        responder = request -> Response.json(
                401,
                "{\"code\":\"unauthorized\",\"message\":\"token=" + TOKEN + " " + marker + "\"}");

        AdminSdkException errorResponse = assertThrows(
                AdminSdkException.class,
                () -> transport.getGroup(AdminToken.of(TOKEN), TARGET, GROUP));

        assertNoLeak(errorResponse, marker);

        responder = request -> Response.json(
                200, "{\"unexpected\":\"" + TOKEN + " " + marker + "\"}");
        AdminSdkException malformedResponse = assertThrows(
                AdminSdkException.class,
                () -> transport.getGroup(AdminToken.of(TOKEN), TARGET, GROUP));

        assertEquals(AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, malformedResponse.code());
        assertNoLeak(malformedResponse, marker);
    }

    @Test
    void nullSubscriptionRequestFailsBeforeNetwork() {
        AdminToken token = AdminToken.of(TOKEN);

        assertInvalidArgument(() -> transport.openSubscription(token, null, null));

        assertTrue(requests.isEmpty());
    }

    @Test
    void publishesWithStableClientIdAndMapsBrokerUnknown() throws Exception {
        responder = request -> {
            assertEquals("/mc/admin/v1/message/publish", request.path);
            assertEquals("Bearer " + TOKEN, request.authorization);
            JsonNode body = request.json();
            assertEquals(TARGET, body.get("targetUserId").asText());
            assertEquals(GROUP, body.get("groupId").asText());
            assertEquals("stable-id", body.get("clientMessageId").asText());
            assertArrayEquals("{\"type\":\"system\"}".getBytes(StandardCharsets.UTF_8),
                    Base64.getDecoder().decode(body.get("dataBase64").asText()));
            return Response.json(200, "{\"groupId\":\"" + GROUP
                    + "\",\"conversationId\":\"agc_group\",\"clientMessageId\":\"stable-id\""
                    + ",\"serverMessageId\":\"server-id\",\"state\":\"accepted\"}");
        };
        PublishRequest request = new PublishRequest(TARGET, GROUP, "stable-id",
                new DurablePayload("{\"type\":\"system\"}".getBytes(StandardCharsets.UTF_8)));
        TransportPublishResult result = transport.publishDurable(AdminToken.of(TOKEN), request);
        assertEquals(PublishStatus.ACCEPTED, result.status());
        assertEquals("server-id", result.messageId());

        responder = recorded -> Response.json(503, "{\"code\":\"unavailable\"}");
        result = transport.publishDurable(AdminToken.of(TOKEN), request);
        assertEquals(PublishStatus.UNKNOWN, result.status());
        assertNull(result.messageId());

        responder = recorded -> Response.json(403, "{\"code\":\"forbidden\"}");
        result = transport.publishDurable(AdminToken.of(TOKEN), request);
        assertEquals(PublishStatus.REJECTED, result.status());
        assertEquals(PublishRejectionCode.AUTHORIZATION_DENIED, result.rejection().code());
    }

    @Test
    void listsAuthorizedUsersAcrossTwoPagesWithoutLeakingToken() throws Exception {
        responder = request -> {
            JsonNode body = request.json();
            assertEquals(2, body.size());
            assertEquals(5, body.get("limit").asInt());
            String cursor = body.get("cursor").asText();
            if (cursor.isEmpty()) {
                return Response.json(200, pageJson(
                        userItem("user-a", "CURRENT") + "," + userItem("user-b", "HISTORICAL"),
                        "\"user-c\"",
                        true));
            }
            assertEquals("user-c", cursor);
            return Response.json(200, pageJson(
                    userItem("user-d", "CURRENT"), "null", false));
        };

        AdminPage<AuthorizedUser> first =
                transport.listAuthorizedUsers(AdminToken.of(TOKEN), null, 5);

        assertEquals(
                Arrays.asList(
                        new AuthorizedUser("user-a", AuthorizationState.CURRENT),
                        new AuthorizedUser("user-b", AuthorizationState.HISTORICAL)),
                first.items());
        assertEquals("user-c", first.nextCursor());
        assertTrue(first.hasMore());

        AdminPage<AuthorizedUser> second =
                transport.listAuthorizedUsers(AdminToken.of(TOKEN), first.nextCursor(), 5);

        assertEquals(
                Collections.singletonList(
                        new AuthorizedUser("user-d", AuthorizationState.CURRENT)),
                second.items());
        assertNull(second.nextCursor());
        assertFalse(second.hasMore());

        assertEquals(2, requests.size());
        for (RecordedRequest recorded : requests) {
            assertEquals("POST", recorded.method);
            assertEquals("/mc/admin/v1/users/list", recorded.path);
            assertNull(recorded.rawQuery);
            assertEquals("Bearer " + TOKEN, recorded.authorization);
            assertTrue(recorded.contentType.startsWith("application/json"));
            assertFalse(new String(recorded.body, StandardCharsets.UTF_8).contains(TOKEN));
        }
    }

    @Test
    void listsGroupsAcrossTwoPagesBoundToRequestedTarget() throws Exception {
        responder = request -> {
            JsonNode body = request.json();
            assertEquals(3, body.size());
            assertEquals(TARGET, body.get("targetUserId").asText());
            assertEquals(10, body.get("limit").asInt());
            String cursor = body.get("cursor").asText();
            if (cursor.isEmpty()) {
                return Response.json(200, pageJson(
                        groupJson(
                                        TARGET,
                                        "agv_a",
                                        "ACTIVE",
                                        "CURRENT",
                                        "[{\"fromSeq\":\"1\",\"toSeq\":\"3\"}]")
                                + ","
                                + groupJson(TARGET, "agv_b", "CLOSED", "HISTORICAL", "[]"),
                        "\"agc_b\"",
                        true));
            }
            assertEquals("agc_b", cursor);
            return Response.json(200, pageJson(
                    groupJson(TARGET, "agv_c", "ACTIVE", "CURRENT", "[]"), "null", false));
        };

        AdminPage<UserGroup> first =
                transport.listGroups(AdminToken.of(TOKEN), TARGET, null, 10);

        assertEquals(2, first.items().size());
        UserGroup firstGroup = first.items().get(0);
        assertEquals(TARGET, firstGroup.targetUserId());
        assertEquals("agv_a", firstGroup.groupId());
        assertEquals(GroupState.ACTIVE, firstGroup.groupState());
        assertEquals(AssociationState.CURRENT, firstGroup.associationState());
        assertEquals(1, firstGroup.readScope().readableRanges().size());
        assertEquals(1L, firstGroup.readScope().readableRanges().get(0).fromSeq());
        assertEquals(3L, firstGroup.readScope().readableRanges().get(0).toSeq());
        UserGroup secondGroup = first.items().get(1);
        assertEquals("agv_b", secondGroup.groupId());
        assertEquals(GroupState.CLOSED, secondGroup.groupState());
        assertEquals(AssociationState.HISTORICAL, secondGroup.associationState());
        assertTrue(secondGroup.readScope().readableRanges().isEmpty());
        assertEquals("agc_b", first.nextCursor());
        assertTrue(first.hasMore());

        AdminPage<UserGroup> second =
                transport.listGroups(AdminToken.of(TOKEN), TARGET, first.nextCursor(), 10);

        assertEquals(1, second.items().size());
        assertEquals("agv_c", second.items().get(0).groupId());
        assertNull(second.nextCursor());
        assertFalse(second.hasMore());

        assertEquals(2, requests.size());
        assertEquals("/mc/admin/v1/groups/list", requests.get(0).path);
        assertEquals("/mc/admin/v1/groups/list", requests.get(1).path);
    }

    @Test
    void acceptsEmptyPagesWhenTheCursorAdvancesForBothLists() throws Exception {
        responder = request -> {
            JsonNode body = request.json();
            String cursor = body.get("cursor").asText();
            if ("/mc/admin/v1/users/list".equals(request.path)) {
                if (cursor.isEmpty()) {
                    return Response.json(200, pageJson("", "\"user-z\"", true));
                }
                assertEquals("user-z", cursor);
                return Response.json(
                        200, pageJson(userItem("user-zz", "CURRENT"), "null", false));
            }
            if (cursor.isEmpty()) {
                return Response.json(200, pageJson("", "\"agc_z\"", true));
            }
            assertEquals("agc_z", cursor);
            return Response.json(200, pageJson(
                    groupJson(TARGET, "agv_zz", "ACTIVE", "CURRENT", "[]"), "null", false));
        };

        AdminPage<AuthorizedUser> emptyUsers =
                transport.listAuthorizedUsers(AdminToken.of(TOKEN), "", 10);

        assertTrue(emptyUsers.items().isEmpty());
        assertTrue(emptyUsers.hasMore());
        assertEquals("user-z", emptyUsers.nextCursor());
        AdminPage<AuthorizedUser> users =
                transport.listAuthorizedUsers(AdminToken.of(TOKEN), emptyUsers.nextCursor(), 10);
        assertEquals(1, users.items().size());
        assertEquals("user-zz", users.items().get(0).userId());

        AdminPage<UserGroup> emptyGroups =
                transport.listGroups(AdminToken.of(TOKEN), TARGET, null, 10);

        assertTrue(emptyGroups.items().isEmpty());
        assertTrue(emptyGroups.hasMore());
        assertEquals("agc_z", emptyGroups.nextCursor());
        AdminPage<UserGroup> groups =
                transport.listGroups(AdminToken.of(TOKEN), TARGET, emptyGroups.nextCursor(), 10);
        assertEquals(1, groups.items().size());
        assertEquals("agv_zz", groups.items().get(0).groupId());
    }

    @Test
    void mapsListRejectionsToTypedErrorsInsteadOfEmptyPages() {
        responder = request -> Response.json(
                401, "{\"code\":\"unauthorized\",\"message\":\"LIST_REJECTION_MARKER\"}");
        AdminSdkException denied = assertThrows(
                AdminSdkException.class,
                () -> transport.listAuthorizedUsers(AdminToken.of(TOKEN), null, 10));
        assertEquals(AdminSdkException.ErrorCode.AUTHORIZATION_DENIED, denied.code());
        assertFalse(denied.retryable());
        assertNoLeak(denied, "LIST_REJECTION_MARKER");

        responder = request -> Response.json(403, "{\"code\":\"forbidden\"}");
        AdminSdkException forbidden = assertThrows(
                AdminSdkException.class,
                () -> transport.listGroups(AdminToken.of(TOKEN), TARGET, null, 10));
        assertEquals(AdminSdkException.ErrorCode.AUTHORIZATION_DENIED, forbidden.code());
        assertFalse(forbidden.retryable());

        responder = request -> Response.json(503, "{\"code\":\"unavailable\"}");
        AdminSdkException unavailable = assertThrows(
                AdminSdkException.class,
                () -> transport.listGroups(AdminToken.of(TOKEN), TARGET, null, 10));
        assertEquals(AdminSdkException.ErrorCode.TRANSPORT_ERROR, unavailable.code());
        assertTrue(unavailable.retryable());

        responder = request -> Response.json(409, "{\"code\":\"conflict\"}");
        AdminSdkException conflict = assertThrows(
                AdminSdkException.class,
                () -> transport.listAuthorizedUsers(AdminToken.of(TOKEN), null, 10));
        assertEquals(AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, conflict.code());
        assertFalse(conflict.retryable());

        assertEquals(4, requests.size());
    }

    @Test
    void rejectsMismatchedTargetsDuplicatesOrderingAndUnknownEnums() {
        responder = request -> Response.json(200, pageJson(
                groupJson("other-user", "agv_a", "ACTIVE", "CURRENT", "[]"), "null", false));
        assertProtocolViolation(
                () -> transport.listGroups(AdminToken.of(TOKEN), TARGET, null, 10));

        responder = request -> Response.json(200, pageJson(
                userItem("user-a", "CURRENT") + "," + userItem("user-a", "HISTORICAL"),
                "null",
                false));
        assertProtocolViolation(
                () -> transport.listAuthorizedUsers(AdminToken.of(TOKEN), null, 10));

        responder = request -> Response.json(200, pageJson(
                userItem("user-b", "CURRENT") + "," + userItem("user-a", "CURRENT"),
                "null",
                false));
        assertProtocolViolation(
                () -> transport.listAuthorizedUsers(AdminToken.of(TOKEN), null, 10));

        responder = request -> Response.json(200, pageJson(
                userItem("user-a", "UNKNOWN"), "null", false));
        assertProtocolViolation(
                () -> transport.listAuthorizedUsers(AdminToken.of(TOKEN), null, 10));

        responder = request -> Response.json(200, pageJson(
                groupJson(TARGET, "agv_a", "UNKNOWN", "CURRENT", "[]"), "null", false));
        assertProtocolViolation(
                () -> transport.listGroups(AdminToken.of(TOKEN), TARGET, null, 10));

        responder = request -> Response.json(200, pageJson(
                groupJson(TARGET, "agv_a", "ACTIVE", "UNKNOWN", "[]"), "null", false));
        assertProtocolViolation(
                () -> transport.listGroups(AdminToken.of(TOKEN), TARGET, null, 10));

        responder = request -> Response.json(200, pageJson(
                groupJson(TARGET, "agv_a", "ACTIVE", "CURRENT", "[]")
                        + ","
                        + groupJson(TARGET, "agv_a", "ACTIVE", "CURRENT", "[]"),
                "null",
                false));
        assertProtocolViolation(
                () -> transport.listGroups(AdminToken.of(TOKEN), TARGET, null, 10));

        responder = request -> Response.json(200, pageJson(
                groupJson(TARGET, "agv_b", "ACTIVE", "CURRENT", "[]")
                        + ","
                        + groupJson(TARGET, "agv_a", "ACTIVE", "CURRENT", "[]"),
                "null",
                false));
        assertProtocolViolation(
                () -> transport.listGroups(AdminToken.of(TOKEN), TARGET, null, 10));
    }

    @Test
    void rejectsBadContinuationCursorsAndOversizedPages() {
        responder = request -> Response.json(200, pageJson("", "null", true));
        assertProtocolViolation(
                () -> transport.listAuthorizedUsers(AdminToken.of(TOKEN), null, 10));

        responder = request -> Response.json(200, pageJson("", "\"\"", true));
        assertProtocolViolation(
                () -> transport.listAuthorizedUsers(AdminToken.of(TOKEN), null, 10));

        responder = request -> Response.json(200, pageJson(
                userItem("user-c", "CURRENT"), "\"user-c\"", false));
        assertProtocolViolation(
                () -> transport.listAuthorizedUsers(AdminToken.of(TOKEN), null, 10));

        responder = request -> Response.json(200, pageJson("", "7", true));
        assertProtocolViolation(
                () -> transport.listAuthorizedUsers(AdminToken.of(TOKEN), null, 10));

        responder = request -> Response.json(200, pageJson("", "\"user-b\"", true));
        assertProtocolViolation(
                () -> transport.listAuthorizedUsers(
                        AdminToken.of(TOKEN), "user-b", 10));

        responder = request -> Response.json(200, pageJson("", "\"user-a\"", true));
        assertProtocolViolation(
                () -> transport.listAuthorizedUsers(
                        AdminToken.of(TOKEN), "user-b", 10));

        responder = request -> Response.json(200, pageJson("", "\"agc_b\"", true));
        assertProtocolViolation(
                () -> transport.listGroups(AdminToken.of(TOKEN), TARGET, "agc_b", 10));

        responder = request -> Response.json(200, pageJson(
                userItem("user-a", "CURRENT"), "null", false));
        assertProtocolViolation(
                () -> transport.listAuthorizedUsers(AdminToken.of(TOKEN), "user-a", 10));

        responder = request -> Response.json(200, pageJson(
                groupJson(TARGET, "agv_a", "ACTIVE", "CURRENT", "[]"), "null", false));
        assertProtocolViolation(
                () -> transport.listGroups(AdminToken.of(TOKEN), TARGET, "agc_a", 10));

        responder = request -> Response.json(200, pageJson(
                userItem("user-a", "CURRENT") + "," + userItem("user-b", "CURRENT"),
                "null",
                false));
        assertProtocolViolation(
                () -> transport.listAuthorizedUsers(AdminToken.of(TOKEN), null, 1));

        responder = request -> Response.json(200, pageJson(
                groupJson(TARGET, "agv_a", "ACTIVE", "CURRENT", "[]")
                        + ","
                        + groupJson(TARGET, "agv_b", "ACTIVE", "CURRENT", "[]"),
                "null",
                false));
        assertProtocolViolation(
                () -> transport.listGroups(AdminToken.of(TOKEN), TARGET, null, 1));

        responder = request -> Response.json(
                200, "{\"items\":{},\"nextCursor\":null,\"hasMore\":false}");
        assertProtocolViolation(
                () -> transport.listAuthorizedUsers(AdminToken.of(TOKEN), null, 10));

        responder = request -> Response.json(
                200, "{\"items\":[],\"nextCursor\":null,\"hasMore\":\"false\"}");
        assertProtocolViolation(
                () -> transport.listAuthorizedUsers(AdminToken.of(TOKEN), null, 10));
    }

    @Test
    void listFailuresDoNotLeakTokenOrResponseBody() {
        String marker = "SECRET_LIST_BODY_MARKER";
        responder = request -> Response.json(
                401,
                "{\"code\":\"unauthorized\",\"message\":\"token=" + TOKEN + " " + marker + "\"}");

        AdminSdkException errorResponse = assertThrows(
                AdminSdkException.class,
                () -> transport.listAuthorizedUsers(AdminToken.of(TOKEN), null, 10));
        assertNoLeak(errorResponse, marker);

        responder = request -> Response.json(
                200,
                "{\"items\":[{\"userId\":\"user-a\",\"state\":\""
                        + TOKEN
                        + " "
                        + marker
                        + "\"}],\"nextCursor\":null,\"hasMore\":false}");
        AdminSdkException malformedResponse = assertThrows(
                AdminSdkException.class,
                () -> transport.listGroups(AdminToken.of(TOKEN), TARGET, null, 10));
        assertEquals(
                AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, malformedResponse.code());
        assertNoLeak(malformedResponse, marker);
    }

    @Test
    void rejectsInvalidListArgumentsBeforeNetwork() {
        AdminToken token = AdminToken.of(TOKEN);

        assertInvalidArgument(() -> transport.listAuthorizedUsers(null, null, 10));
        assertInvalidArgument(() -> transport.listAuthorizedUsers(token, null, 0));
        assertInvalidArgument(() -> transport.listAuthorizedUsers(token, null, 101));
        assertInvalidArgument(() -> transport.listAuthorizedUsers(token, " user", 10));
        assertInvalidArgument(
                () -> transport.listAuthorizedUsers(token, "user\u0001", 10));
        assertInvalidArgument(() -> transport.listGroups(token, " ", null, 10));
        assertInvalidArgument(() -> transport.listGroups(token, TARGET, null, 0));
        assertInvalidArgument(() -> transport.listGroups(token, TARGET, "agc_x ", 10));

        assertTrue(requests.isEmpty());
    }

    @Test
    void validatesBaseUriAndTimeoutBounds() {
        Duration oneSecond = Duration.ofSeconds(1);
        assertThrows(
                IllegalArgumentException.class,
                () -> new HttpAdminTransport(
                        URI.create("http://example.com"), oneSecond, oneSecond));
        assertThrows(
                IllegalArgumentException.class,
                () -> new HttpAdminTransport(
                        URI.create("http://127.0.0.2:8080"), oneSecond, oneSecond));
        assertThrows(
                IllegalArgumentException.class,
                () -> new HttpAdminTransport(
                        URI.create("http://localhost.evil.test"), oneSecond, oneSecond));
        assertThrows(
                IllegalArgumentException.class,
                () -> new HttpAdminTransport(
                        URI.create("https://user:pass@example.com"), oneSecond, oneSecond));
        assertThrows(
                IllegalArgumentException.class,
                () -> new HttpAdminTransport(
                        URI.create("https://example.com/path"), oneSecond, oneSecond));
        assertThrows(
                IllegalArgumentException.class,
                () -> new HttpAdminTransport(
                        URI.create("https://example.com?x=1"), oneSecond, oneSecond));
        assertThrows(
                IllegalArgumentException.class,
                () -> new HttpAdminTransport(
                        URI.create("https://example.com#fragment"), oneSecond, oneSecond));
        assertThrows(
                IllegalArgumentException.class,
                () -> new HttpAdminTransport(URI.create("/relative"), oneSecond, oneSecond));
        assertThrows(
                IllegalArgumentException.class,
                () -> new HttpAdminTransport(
                        URI.create("ftp://example.com"), oneSecond, oneSecond));
        assertThrows(
                IllegalArgumentException.class,
                () -> new HttpAdminTransport(
                        URI.create("https://example.com"), Duration.ZERO, oneSecond));
        assertThrows(
                IllegalArgumentException.class,
                () -> new HttpAdminTransport(
                        URI.create("https://example.com"), Duration.ofSeconds(31), oneSecond));
        assertThrows(
                IllegalArgumentException.class,
                () -> new HttpAdminTransport(
                        URI.create("https://example.com"), oneSecond, Duration.ofSeconds(121)));

        assertDoesNotThrow(
                () -> new HttpAdminTransport(
                        URI.create("https://example.com"), oneSecond, oneSecond));
        assertDoesNotThrow(
                () -> new HttpAdminTransport(
                        URI.create("https://example.com:443/"), oneSecond, oneSecond));
        assertDoesNotThrow(
                () -> new HttpAdminTransport(
                        URI.create("http://localhost:1"), oneSecond, oneSecond));
        assertDoesNotThrow(
                () -> new HttpAdminTransport(
                        URI.create("http://127.0.0.1:1"), oneSecond, oneSecond));
    }

    @Test
    void distinguishesReadTimeoutFromUnknownOutcome() {
        transport = new HttpAdminTransport(
                baseUri, Duration.ofMillis(500), Duration.ofMillis(200));
        responder = request -> {
            try {
                Thread.sleep(1500L);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            }
            return Response.json(200, groupJson(TARGET, GROUP, "ACTIVE", "CURRENT", "[]"));
        };

        AdminSdkException failure = assertThrows(
                AdminSdkException.class,
                () -> transport.getGroup(AdminToken.of(TOKEN), TARGET, GROUP));

        assertEquals(AdminSdkException.ErrorCode.TIMEOUT, failure.code());
        assertFalse(failure.retryable());
        assertTrue(failure.getMessage().contains("result is unknown"));
    }

    @Test
    void rejectsUnknownEnumsAndMismatchedIdentifiers() {
        responder = request -> Response.json(
                200, groupJson(TARGET, GROUP, "UNKNOWN", "CURRENT", "[]"));
        AdminSdkException unknownEnum = assertThrows(
                AdminSdkException.class,
                () -> transport.getGroup(AdminToken.of(TOKEN), TARGET, GROUP));
        assertEquals(AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, unknownEnum.code());

        responder = request -> Response.json(
                200, groupJson(TARGET, "agv_other", "ACTIVE", "CURRENT", "[]"));
        AdminSdkException wrongGroup = assertThrows(
                AdminSdkException.class,
                () -> transport.getGroup(AdminToken.of(TOKEN), TARGET, GROUP));
        assertEquals(AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, wrongGroup.code());

        responder = request -> Response.json(
                200, groupJson("other-user", GROUP, "ACTIVE", "CURRENT", "[]"));
        AdminSdkException wrongTarget = assertThrows(
                AdminSdkException.class,
                () -> transport.getGroup(AdminToken.of(TOKEN), TARGET, GROUP));
        assertEquals(AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, wrongTarget.code());
    }

    @Test
    void rejectsSkippedAndNonCanonicalSequences() {
        responder = request -> Response.json(200, exportJson(
                GROUP,
                "snap-1",
                5,
                new long[] {2, 3},
                new String[] {"m2", "m3"},
                payloads(2),
                3,
                false));
        AdminSdkException skipped = assertThrows(
                AdminSdkException.class,
                () -> transport.exportHistory(
                        AdminToken.of(TOKEN), new HistoryQuery(TARGET, GROUP, null, 0, 10)));
        assertEquals(AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, skipped.code());

        responder = request -> Response.json(200, exportJsonRawSeq(
                GROUP, "snap-1", "5", new String[] {"01", "02"}, "2", false));
        AdminSdkException nonCanonical = assertThrows(
                AdminSdkException.class,
                () -> transport.exportHistory(
                        AdminToken.of(TOKEN), new HistoryQuery(TARGET, GROUP, null, 0, 10)));
        assertEquals(AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, nonCanonical.code());
    }

    @Test
    void rejectsInconsistentMoreCursorAndBase64() {
        responder = request -> Response.json(200, exportJson(
                GROUP,
                "snap-1",
                5,
                new long[] {1, 2},
                new String[] {"m1", "m2"},
                payloads(2),
                2,
                false));
        AdminSdkException shortFinalPage = assertThrows(
                AdminSdkException.class,
                () -> transport.exportHistory(
                        AdminToken.of(TOKEN), new HistoryQuery(TARGET, GROUP, null, 0, 10)));
        assertEquals(AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, shortFinalPage.code());

        responder = request -> Response.json(200, exportJsonRawBase64(
                GROUP, "snap-1", "2", new String[] {"1", "2"}, "%%%", "2", false));
        AdminSdkException invalidBase64 = assertThrows(
                AdminSdkException.class,
                () -> transport.exportHistory(
                        AdminToken.of(TOKEN), new HistoryQuery(TARGET, GROUP, null, 0, 10)));
        assertEquals(AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, invalidBase64.code());

        responder = request -> Response.json(200, exportJsonRawBase64(
                GROUP, "snap-1", "1", new String[] {"1"}, "", "1", false));
        AdminSdkException emptyDurableData = assertThrows(
                AdminSdkException.class,
                () -> transport.exportHistory(
                        AdminToken.of(TOKEN), new HistoryQuery(TARGET, GROUP, null, 0, 10)));
        assertEquals(AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, emptyDurableData.code());
    }

    @Test
    void rejectsSnapshotExpansionOnContinuation() {
        responder = request -> {
            JsonNode body;
            try {
                body = request.json();
            } catch (IOException failure) {
                throw new IllegalStateException(failure);
            }
            if (body.get("snapshotId").asText().isEmpty()) {
                return Response.json(200, exportJson(
                        GROUP,
                        "snap-1",
                        4,
                        new long[] {1, 2},
                        new String[] {"m1", "m2"},
                        payloads(2),
                        2,
                        true));
            }
            return Response.json(200, exportJson(
                    GROUP,
                    "snap-1",
                    5,
                    new long[] {3, 4, 5},
                    new String[] {"m3", "m4", "m5"},
                    payloads(3),
                    5,
                    false));
        };

        HistoryPage first = transport.exportHistory(
                AdminToken.of(TOKEN), new HistoryQuery(TARGET, GROUP, null, 0, 2));
        AdminSdkException failure = assertThrows(
                AdminSdkException.class,
                () -> transport.exportHistory(
                        AdminToken.of(TOKEN),
                        new HistoryQuery(
                                TARGET, GROUP, first.snapshot(), first.nextAfterSeq(), 2)));

        assertEquals(AdminSdkException.ErrorCode.HISTORY_SNAPSHOT_MISMATCH, failure.code());
    }

    @Test
    void rejectsOversizeResponsesWithoutLeakingBody() {
        char[] padding = new char[HttpAdminTransport.MAX_RESPONSE_BYTES + 1];
        Arrays.fill(padding, 'a');
        String largeBody = "{\"padding\":\"" + new String(padding) + "\"}";
        responder = request -> Response.json(200, largeBody);

        AdminSdkException failure = assertThrows(
                AdminSdkException.class,
                () -> transport.getGroup(AdminToken.of(TOKEN), TARGET, GROUP));

        assertEquals(AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, failure.code());
        assertFalse(failure.getMessage().contains("aaaa"));
    }

    @Test
    void rejectsOversizedPageLimitLocally() {
        AdminSdkException failure = assertThrows(
                AdminSdkException.class,
                () -> transport.exportHistory(
                        AdminToken.of(TOKEN), new HistoryQuery(TARGET, GROUP, null, 0, 101)));

        assertEquals(AdminSdkException.ErrorCode.INVALID_ARGUMENT, failure.code());
        assertTrue(requests.isEmpty());
    }

    private void assertProtocolViolation(Executable operation) {
        AdminSdkException failure = assertThrows(AdminSdkException.class, operation);
        assertEquals(AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, failure.code());
    }

    private void assertInvalidArgument(Executable operation) {
        AdminSdkException failure = assertThrows(AdminSdkException.class, operation);
        assertEquals(AdminSdkException.ErrorCode.INVALID_ARGUMENT, failure.code());
    }

    private static String userItem(String userId, String state) {
        return "{\"userId\":\"" + userId + "\",\"state\":\"" + state + "\"}";
    }

    private static String pageJson(String items, String nextCursorJson, boolean hasMore) {
        return "{\"items\":[" + items + "],\"nextCursor\":" + nextCursorJson
                + ",\"hasMore\":" + hasMore + "}";
    }

    private void assertHttpFailure(
            int status, AdminSdkException.ErrorCode expectedCode, boolean retryable) {
        String marker = "HTTP_BODY_MARKER_" + status;
        responder = request -> Response.json(
                status, "{\"code\":\"server_code\",\"message\":\"" + marker + "\"}");

        AdminSdkException failure = assertThrows(
                AdminSdkException.class,
                () -> transport.getGroup(AdminToken.of(TOKEN), TARGET, GROUP));

        assertEquals(expectedCode, failure.code());
        assertEquals(retryable, failure.retryable());
        assertNoLeak(failure, marker);
    }

    private static void assertUnsupported(String operation, Executable executable) {
        AdminSdkException failure = assertThrows(AdminSdkException.class, executable);
        assertEquals(AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, failure.code());
        assertFalse(failure.retryable());
        assertTrue(failure.getMessage().contains(operation));
    }

    private static void assertNoLeak(AdminSdkException failure, String bodyMarker) {
        assertFalse(failure.getMessage().contains(TOKEN));
        assertFalse(failure.getMessage().contains(bodyMarker));
        assertFalse(String.valueOf(failure.getCause()).contains(TOKEN));
        assertFalse(String.valueOf(failure.getCause()).contains(bodyMarker));
    }

    private void handle(HttpExchange exchange) {
        try {
            byte[] body = readAll(exchange.getRequestBody());
            RecordedRequest request = new RecordedRequest(
                    exchange.getRequestMethod(),
                    exchange.getRequestURI().getPath(),
                    exchange.getRequestURI().getRawQuery(),
                    exchange.getRequestHeaders().getFirst("Authorization"),
                    exchange.getRequestHeaders().getFirst("Content-Type"),
                    body);
            requests.add(request);

            Response response;
            try {
                response = responder.respond(request);
            } catch (Throwable failure) {
                responderFailure = failure;
                response = Response.json(500, "{\"code\":\"test_responder_failure\"}");
            }

            exchange.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
            exchange.getResponseHeaders().set("Cache-Control", "no-store");
            if (response.location != null) {
                exchange.getResponseHeaders().set("Location", response.location);
            }
            long length = response.body.length == 0 ? -1L : response.body.length;
            exchange.sendResponseHeaders(response.status, length);
            if (response.body.length > 0) {
                try (OutputStream output = exchange.getResponseBody()) {
                    output.write(response.body);
                }
            }
        } catch (IOException ignored) {
            // Client timeouts or disconnects are part of the tested transport behavior.
        } finally {
            exchange.close();
        }
    }

    private static byte[] readAll(InputStream input) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[1024];
        int read;
        while ((read = input.read(buffer)) != -1) {
            output.write(buffer, 0, read);
        }
        return output.toByteArray();
    }

    private static String groupJson(
            String targetUserId,
            String groupId,
            String groupState,
            String associationState,
            String readableRanges) {
        return "{\"targetUserId\":\"" + targetUserId
                + "\",\"groupId\":\"" + groupId
                + "\",\"groupState\":\"" + groupState
                + "\",\"associationState\":\"" + associationState
                + "\",\"readableRanges\":" + readableRanges + "}";
    }

    private static String exportJson(
            String groupId,
            String snapshotId,
            long maxSeq,
            long[] seqs,
            String[] messageIds,
            byte[][] payloads,
            long nextAfterSeq,
            boolean more) {
        String[] seqValues = new String[seqs.length];
        String[] encoded = new String[payloads.length];
        for (int index = 0; index < seqs.length; index++) {
            seqValues[index] = Long.toString(seqs[index]);
            encoded[index] = Base64.getEncoder().encodeToString(payloads[index]);
        }
        return exportJsonInternal(
                groupId,
                snapshotId,
                Long.toString(maxSeq),
                seqValues,
                messageIds,
                encoded,
                Long.toString(nextAfterSeq),
                more);
    }

    private static String exportJsonRawSeq(
            String groupId,
            String snapshotId,
            String maxSeq,
            String[] seqs,
            String nextAfterSeq,
            boolean more) {
        String[] messageIds = new String[seqs.length];
        String[] encoded = new String[seqs.length];
        for (int index = 0; index < seqs.length; index++) {
            messageIds[index] = "m" + index;
            encoded[index] = Base64.getEncoder().encodeToString(new byte[] {1});
        }
        return exportJsonInternal(
                groupId,
                snapshotId,
                maxSeq,
                seqs,
                messageIds,
                encoded,
                nextAfterSeq,
                more);
    }

    private static String exportJsonRawBase64(
            String groupId,
            String snapshotId,
            String maxSeq,
            String[] seqs,
            String dataBase64,
            String nextAfterSeq,
            boolean more) {
        StringBuilder builder = new StringBuilder();
        builder.append("{\"snapshot\":{\"groupId\":\"").append(groupId)
                .append("\",\"snapshotId\":\"").append(snapshotId)
                .append("\",\"maxSeq\":\"").append(maxSeq)
                .append("\"},\"messages\":[");
        for (int index = 0; index < seqs.length; index++) {
            if (index > 0) {
                builder.append(',');
            }
            builder.append("{\"groupId\":\"").append(groupId)
                    .append("\",\"seq\":\"").append(seqs[index])
                    .append("\",\"messageId\":\"m").append(index)
                    .append("\",\"dataBase64\":\"").append(dataBase64)
                    .append("\"}");
        }
        builder.append("],\"nextAfterSeq\":\"").append(nextAfterSeq)
                .append("\",\"more\":").append(more).append('}');
        return builder.toString();
    }

    private static String exportJsonInternal(
            String groupId,
            String snapshotId,
            String maxSeq,
            String[] seqs,
            String[] messageIds,
            String[] encodedPayloads,
            String nextAfterSeq,
            boolean more) {
        StringBuilder builder = new StringBuilder();
        builder.append("{\"snapshot\":{\"groupId\":\"").append(groupId)
                .append("\",\"snapshotId\":\"").append(snapshotId)
                .append("\",\"maxSeq\":\"").append(maxSeq)
                .append("\"},\"messages\":[");
        for (int index = 0; index < seqs.length; index++) {
            if (index > 0) {
                builder.append(',');
            }
            builder.append("{\"groupId\":\"").append(groupId)
                    .append("\",\"seq\":\"").append(seqs[index])
                    .append("\",\"messageId\":\"").append(messageIds[index])
                    .append("\",\"dataBase64\":\"").append(encodedPayloads[index])
                    .append("\"}");
        }
        builder.append("],\"nextAfterSeq\":\"").append(nextAfterSeq)
                .append("\",\"more\":").append(more).append('}');
        return builder.toString();
    }

    private static byte[][] payloads(int count) {
        byte[][] payloads = new byte[count][];
        for (int index = 0; index < count; index++) {
            payloads[index] = new byte[] {(byte) index};
        }
        return payloads;
    }

    private static final class RecordedRequest {
        final String method;
        final String path;
        final String rawQuery;
        final String authorization;
        final String contentType;
        final byte[] body;

        RecordedRequest(
                String method,
                String path,
                String rawQuery,
                String authorization,
                String contentType,
                byte[] body) {
            this.method = method;
            this.path = path;
            this.rawQuery = rawQuery;
            this.authorization = authorization;
            this.contentType = contentType;
            this.body = body;
        }

        JsonNode json() throws IOException {
            return JSON.readTree(body);
        }
    }

    private static final class Response {
        final int status;
        final byte[] body;
        final String location;

        Response(int status, byte[] body, String location) {
            this.status = status;
            this.body = body;
            this.location = location;
        }

        static Response json(int status, String body) {
            return new Response(status, body.getBytes(StandardCharsets.UTF_8), null);
        }

        static Response redirect(String location) {
            return new Response(302, new byte[0], location);
        }
    }

    @FunctionalInterface
    private interface Responder {
        Response respond(RecordedRequest request) throws Exception;
    }
}
