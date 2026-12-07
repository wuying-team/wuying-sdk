package com.aliyun.wuying.sdk.internal.admin;

import com.fasterxml.jackson.core.JsonFactory;
import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.core.StreamReadFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.URL;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * HTTP adapter for the MC administrator endpoints defined by the IM service.
 *
 * <p>Read-only directory/history calls, durable system publishing and explicit
 * per-group WebSocket subscriptions are implemented. This adapter never
 * fabricates an accepted/persisted receipt or silently creates subscriptions.
 *
 * <p>The base URI is fixed at construction. The bearer token is sent only in the request header and
 * is never placed in URLs, JSON, exception messages or logs. Redirects are not followed and
 * requests are never retried with another token or snapshot.
 */
public final class HttpAdminTransport implements AdminTransport {

    static final String GROUP_GET_PATH = "/mc/admin/v1/group/get";
    static final String HISTORY_EXPORT_PATH = "/mc/admin/v1/history/export";
    static final String HISTORY_BACKFILL_PATH = "/mc/admin/v1/history/backfill";
    static final String USERS_LIST_PATH = "/mc/admin/v1/users/list";
    static final String GROUPS_LIST_PATH = "/mc/admin/v1/groups/list";
    static final String PUBLISH_PATH = "/mc/admin/v1/message/publish";
    static final int MAX_REQUEST_BYTES = 4 * 1024;
    static final int MAX_PUBLISH_REQUEST_BYTES = 180 * 1024;
    static final int MAX_RESPONSE_BYTES = 200 * 1024 + 4 * 1024;
    static final int MAX_PAGE_LIMIT = 100;
    static final long MAX_CONNECT_TIMEOUT_MILLIS = 30_000L;
    static final long MAX_READ_TIMEOUT_MILLIS = 120_000L;

    private static final String AUTHORIZATION_PREFIX = "Bearer ";

    private final String baseUrl;
    private final URI websocketBaseUri;
    private final int connectTimeoutMillis;
    private final int readTimeoutMillis;
    private final ObjectMapper mapper;
    private final Set<SubscriptionStream> websocketStreams = ConcurrentHashMap.newKeySet();
    private final AtomicBoolean closed = new AtomicBoolean();
    private final ScheduledThreadPoolExecutor watermarkPoller = new ScheduledThreadPoolExecutor(2, task -> {
        Thread thread = new Thread(task, "wuying-admin-watermark-poll");
        thread.setDaemon(true);
        return thread;
    });

    /**
     * @param baseUri explicit administrator service base URI, without path, query, fragment or
     *     userinfo; HTTP is accepted only for {@code 127.0.0.1} or {@code localhost}
     * @param connectTimeout bounded connect timeout
     * @param readTimeout bounded per-read timeout
     */
    public HttpAdminTransport(URI baseUri, Duration connectTimeout, Duration readTimeout) {
        this(baseUri, baseUri, connectTimeout, readTimeout);
    }

    /**
     * Uses separate private endpoints when manage-api HTTP and MsgGateway WS
     * are not combined by a path-routing proxy. Both endpoints must satisfy
     * the same HTTPS/loopback policy.
     */
    public HttpAdminTransport(URI manageBaseUri, URI gatewayBaseUri,
            Duration connectTimeout, Duration readTimeout) {
        this.baseUrl = validateBaseUri(manageBaseUri);
        this.websocketBaseUri = URI.create(validateBaseUri(gatewayBaseUri));
        this.connectTimeoutMillis =
                boundedTimeout(connectTimeout, "connectTimeout", MAX_CONNECT_TIMEOUT_MILLIS);
        this.readTimeoutMillis =
                boundedTimeout(readTimeout, "readTimeout", MAX_READ_TIMEOUT_MILLIS);
        JsonFactory factory = JsonFactory.builder()
                .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
                .build();
        this.mapper = new ObjectMapper(factory);
        this.watermarkPoller.setRemoveOnCancelPolicy(true);
    }

    @Override
    public UserGroup getGroup(AdminToken token, String targetUserId, String groupId) {
        requireToken(token);
        requireTargetUserId(targetUserId);
        requireGroupId(groupId);

        ObjectNode request = mapper.createObjectNode();
        request.put("targetUserId", targetUserId);
        request.put("groupId", groupId);
        JsonNode response = postJson(GROUP_GET_PATH, request, token);
        return parseGroup(response, targetUserId, groupId);
    }

    @Override
    public HistoryPage exportHistory(AdminToken token, HistoryQuery query) {
        requireToken(token);
        if (query == null) {
            throw invalidArgument("query is required");
        }
        requireTargetUserId(query.targetUserId());
        requireGroupId(query.groupId());
        if (query.limit() > MAX_PAGE_LIMIT) {
            throw invalidArgument("limit must not exceed " + MAX_PAGE_LIMIT);
        }
        HistorySnapshot pinnedSnapshot = query.pinnedSnapshot();

        ObjectNode request = mapper.createObjectNode();
        request.put("targetUserId", query.targetUserId());
        request.put("groupId", query.groupId());
        request.put("afterSeq", Long.toString(query.afterSeq()));
        request.put("limit", query.limit());
        request.put(
                "snapshotId",
                pinnedSnapshot == null ? "" : pinnedSnapshot.snapshotId());
        JsonNode response = postJson(HISTORY_EXPORT_PATH, request, token);
        return parseHistory(response, query);
    }

    @Override
    public AdminPage<AuthorizedUser> listAuthorizedUsers(
            AdminToken token, String cursor, int limit) {
        requireToken(token);
        String pageCursor = requireListCursor(cursor);
        requireListLimit(limit);

        ObjectNode request = mapper.createObjectNode();
        request.put("cursor", pageCursor);
        request.put("limit", limit);
        JsonNode response = postJson(USERS_LIST_PATH, request, token, true);
        return parseUserPage(response, pageCursor, limit);
    }

    @Override
    public AdminPage<UserGroup> listGroups(
            AdminToken token, String targetUserId, String cursor, int limit) {
        requireToken(token);
        requireTargetUserId(targetUserId);
        String pageCursor = requireListCursor(cursor);
        requireListLimit(limit);

        ObjectNode request = mapper.createObjectNode();
        request.put("targetUserId", targetUserId);
        request.put("cursor", pageCursor);
        request.put("limit", limit);
        JsonNode response = postJson(GROUPS_LIST_PATH, request, token, true);
        return parseGroupPage(response, targetUserId, pageCursor, limit);
    }

    @Override
    public TransportPublishResult publishDurable(AdminToken token, PublishRequest request) {
        ensureOpen();
        requireToken(token);
        if (request == null) {
            throw invalidArgument("publish request is required");
        }
        requireTargetUserId(request.targetUserId());
        requireGroupId(request.groupId());
        if (request.clientMessageId().length() > 128 || request.payload().size() == 0
                || request.payload().size() > 128 * 1024) {
            throw invalidArgument("administrator publish exceeds the message limit");
        }
        ObjectNode body = mapper.createObjectNode();
        body.put("targetUserId", request.targetUserId());
        body.put("groupId", request.groupId());
        body.put("clientMessageId", request.clientMessageId());
        body.put("dataBase64", Base64.getEncoder().encodeToString(request.payload().data()));
        byte[] bytes;
        try {
            bytes = mapper.writeValueAsBytes(body);
        } catch (IOException failure) {
            throw invalidArgument("administrator publish could not be encoded");
        }
        if (bytes.length > MAX_PUBLISH_REQUEST_BYTES) {
            throw invalidArgument("administrator publish request exceeds the transport limit");
        }
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(baseUrl + PUBLISH_PATH).openConnection();
            connection.setRequestMethod("POST");
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setDoInput(true);
            connection.setDoOutput(true);
            connection.setConnectTimeout(connectTimeoutMillis);
            connection.setReadTimeout(readTimeoutMillis);
            connection.setRequestProperty("Authorization", AUTHORIZATION_PREFIX + token.value());
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("Accept-Encoding", "identity");
            connection.setFixedLengthStreamingMode(bytes.length);
            ensureOpen();
            connection.connect();
            try (OutputStream output = connection.getOutputStream()) {
                output.write(bytes);
                output.flush();
            }
            int status = connection.getResponseCode();
            if (status == HttpURLConnection.HTTP_OK) {
                try {
                    if (connection.getContentLengthLong() > MAX_RESPONSE_BYTES) {
                        return unknownPublish();
                    }
                    JsonNode response = parseJsonObject(readBounded(connection.getInputStream()));
                    if (!request.groupId().equals(stringField(response, "groupId"))
                            || !request.clientMessageId().equals(stringField(response, "clientMessageId"))) {
                        return unknownPublish();
                    }
                    String state = stringField(response, "state");
                    String messageId = stringField(response, "serverMessageId");
                    if (messageId.isEmpty()) {
                        return unknownPublish();
                    }
                    if ("accepted".equals(state)) {
                        return new TransportPublishResult(PublishStatus.ACCEPTED, messageId, null);
                    }
                    if ("unknown".equals(state)) {
                        return new TransportPublishResult(PublishStatus.UNKNOWN, messageId, null);
                    }
                    return unknownPublish();
                } catch (RuntimeException failure) {
                    return unknownPublish();
                }
            }
            if (status == 400 || status == 401 || status == 403 || status == 404
                    || status == 410 || status == 413) {
                PublishRejectionCode code = status == 400 || status == 413
                        ? PublishRejectionCode.INVALID_REQUEST
                        : status == 401 || status == 403
                                ? PublishRejectionCode.AUTHORIZATION_DENIED
                                : status == 410
                                        ? PublishRejectionCode.GROUP_NOT_READY
                                        : PublishRejectionCode.TARGET_USER_NOT_ASSOCIATED;
                return new TransportPublishResult(PublishStatus.REJECTED, null,
                        new PublishRejection(code, "administrator publish rejected (HTTP " + status + ")", false));
            }
            // A 5xx or redirect after sending cannot prove the broker did not accept it.
            return unknownPublish();
        } catch (IOException failure) {
            // The outcome can be indeterminate even when the socket failed during write.
            return unknownPublish();
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
        }
    }

    private void ensureOpen() {
        if (closed.get()) {
            throw new AdminSdkException(AdminSdkException.ErrorCode.CLIENT_CLOSED,
                    "administrator transport is closed", false);
        }
    }

    private static TransportPublishResult unknownPublish() {
        return new TransportPublishResult(PublishStatus.UNKNOWN, null, null);
    }

    @Override
    public BackfillPage backfill(AdminToken token, BackfillRequest request) {
        requireToken(token);
        if (request == null) {
            throw invalidArgument("backfill request is required");
        }
        requireTargetUserId(request.targetUserId());
        requireGroupId(request.groupId());
        if (request.limit() > MAX_PAGE_LIMIT) {
            throw invalidArgument("limit must not exceed " + MAX_PAGE_LIMIT);
        }
        ObjectNode body = mapper.createObjectNode();
        body.put("targetUserId", request.targetUserId());
        body.put("groupId", request.groupId());
        body.put("afterSeq", Long.toString(request.afterSeq()));
        body.put("throughSeq", Long.toString(request.throughSeqInclusive()));
        body.put("limit", request.limit());
        return parseBackfill(postJson(HISTORY_BACKFILL_PATH, body, token), request);
    }

    @Override
    public SubscriptionStream openSubscription(
            AdminToken token,
            SubscriptionOpenRequest request,
            SubscriptionTransportListener listener) {
        ensureOpen();
        WatermarkListener forwarding = new WatermarkListener(token, request, listener);
        SubscriptionStream delegate = AdminWebSocketSubscription.open(
                connectTimeoutMillis, websocketBaseUri, token, request, forwarding);
        SubscriptionStream tracked = new SubscriptionStream() {
            private final AtomicBoolean stopped = new AtomicBoolean();

            @Override
            public void close() {
                if (stopped.compareAndSet(false, true)) {
                    websocketStreams.remove(this);
                    forwarding.stop();
                    delegate.close();
                }
            }
        };
        websocketStreams.add(tracked);
        if (closed.get()) {
            tracked.close();
        }
        return tracked;
    }

    @Override
    public void close() {
        if (!closed.compareAndSet(false, true)) {
            return;
        }
        for (SubscriptionStream stream : websocketStreams) {
            stream.close();
        }
        websocketStreams.clear();
        watermarkPoller.shutdownNow();
    }

    final class WatermarkListener implements SubscriptionTransportListener {
        private final AdminToken token;
        private final SubscriptionOpenRequest request;
        private final SubscriptionTransportListener downstream;
        private final AtomicBoolean stopped = new AtomicBoolean();
        private volatile ScheduledFuture<?> pollTask;

        WatermarkListener(AdminToken token, SubscriptionOpenRequest request,
                SubscriptionTransportListener downstream) {
            this.token = token;
            this.request = request;
            this.downstream = downstream;
        }

        @Override
        public void onAck(SubscriptionAck ack) {
            if (stopped.get()) {
                return;
            }
            downstream.onAck(ack);
            if (stopped.get()) {
                return;
            }
            ScheduledFuture<?> scheduled = watermarkPoller.scheduleWithFixedDelay(
                    this::poll, 15, 15, TimeUnit.SECONDS);
            pollTask = scheduled;
            if (stopped.get()) {
                scheduled.cancel(false);
            }
        }

        @Override
        public void onMessage(DurableMessage message) {
            if (!stopped.get()) {
                downstream.onMessage(message);
            }
        }

        @Override
        public void onDisconnected(Throwable cause) {
            if (stop()) {
                downstream.onDisconnected(cause);
            }
        }

        @Override
        public void onTerminated(SubscriptionTermination termination) {
            if (stop()) {
                downstream.onTerminated(termination);
            }
        }

        private boolean stop() {
            if (!stopped.compareAndSet(false, true)) {
                return false;
            }
            ScheduledFuture<?> task = pollTask;
            if (task != null) {
                task.cancel(false);
            }
            return true;
        }

        void poll() {
            if (stopped.get()) {
                return;
            }
            try {
                UserGroup group = getGroup(token, request.targetUserId(), request.groupId());
                if (group.groupState() != GroupState.ACTIVE) {
                    onTerminated(new SubscriptionTermination(
                            SubscriptionTerminationReason.GROUP_CLOSED, "group closed"));
                    return;
                }
                if (group.associationState() != AssociationState.CURRENT) {
                    onTerminated(new SubscriptionTermination(
                            SubscriptionTerminationReason.AUTHORIZATION_REVOKED, "target left group"));
                    return;
                }
                List<SeqRange> ranges = group.readScope().readableRanges();
                if (ranges.size() > 1 || (ranges.size() == 1 && ranges.get(0).fromSeq() != 1)) {
                    onDisconnected(new AdminSdkException(
                            AdminSdkException.ErrorCode.PROTOCOL_VIOLATION,
                            "live group history is not a contiguous prefix"));
                    return;
                }
                long persistedSeq = ranges.isEmpty() ? 0 : ranges.get(0).toSeq();
                if (!stopped.get()) {
                    downstream.onPersistedWatermark(persistedSeq);
                }
            } catch (AdminSdkException failure) {
                if (failure.code() == AdminSdkException.ErrorCode.AUTHORIZATION_DENIED) {
                    // This poll still uses the handshake credential. Reopen within the runner's
                    // existing no-progress budget to obtain the provider's current credential;
                    // a rejection by the new WS remains a terminal authorization event.
                    onDisconnected(new AdminSdkException(AdminSdkException.ErrorCode.TRANSPORT_ERROR,
                            "administrator watermark credential rejected", true));
                } else if (failure.code() == AdminSdkException.ErrorCode.GROUP_NOT_READY
                        || failure.code() == AdminSdkException.ErrorCode.GROUP_CLOSED
                        || failure.code() == AdminSdkException.ErrorCode.GROUP_NOT_FOUND) {
                    onTerminated(new SubscriptionTermination(
                            SubscriptionTerminationReason.GROUP_CLOSED, "group closed"));
                } else if (failure.code() == AdminSdkException.ErrorCode.PROTOCOL_VIOLATION) {
                    onTerminated(new SubscriptionTermination(
                            SubscriptionTerminationReason.SERVER_CLOSED,
                            "administrator watermark protocol is invalid"));
                }
                // Transient HTTP/OTS failures are retried on the next bounded tick.
            } catch (RuntimeException ignored) {
                // A temporary transport failure cannot certify a new watermark.
            }
        }
    }

    private JsonNode postJson(String path, ObjectNode body, AdminToken token) {
        return postJson(path, body, token, false);
    }

    private JsonNode postJson(
            String path, ObjectNode body, AdminToken token, boolean directoryRequest) {
        ensureOpen();
        byte[] requestBytes;
        try {
            requestBytes = mapper.writeValueAsBytes(body);
        } catch (IOException failure) {
            throw invalidArgument("administrator request could not be encoded");
        }
        if (requestBytes.length > MAX_REQUEST_BYTES) {
            throw invalidArgument("administrator request exceeds " + MAX_REQUEST_BYTES + " bytes");
        }

        HttpURLConnection connection = null;
        Phase phase = Phase.CONNECTING;
        try {
            connection = (HttpURLConnection) new URL(baseUrl + path).openConnection();
            connection.setRequestMethod("POST");
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setDoInput(true);
            connection.setDoOutput(true);
            connection.setConnectTimeout(connectTimeoutMillis);
            connection.setReadTimeout(readTimeoutMillis);
            connection.setRequestProperty("Authorization", AUTHORIZATION_PREFIX + token.value());
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("Accept-Encoding", "identity");
            connection.setFixedLengthStreamingMode(requestBytes.length);
            ensureOpen();
            connection.connect();

            phase = Phase.SENDING;
            try (OutputStream output = connection.getOutputStream()) {
                output.write(requestBytes);
                output.flush();
            }

            phase = Phase.RECEIVING;
            int status = connection.getResponseCode();
            if (status != HttpURLConnection.HTTP_OK) {
                throw httpFailure(status, directoryRequest);
            }
            if (connection.getContentLengthLong() > MAX_RESPONSE_BYTES) {
                throw violation("administrator response exceeds the transport limit");
            }
            return parseJsonObject(readBounded(connection.getInputStream()));
        } catch (AdminSdkException failure) {
            throw failure;
        } catch (SocketTimeoutException failure) {
            throw timeoutFailure(phase);
        } catch (IOException failure) {
            throw transportFailure(phase);
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
        }
    }

    private static byte[] readBounded(InputStream input) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int total = 0;
        try {
            int read;
            while ((read = input.read(buffer)) != -1) {
                total += read;
                if (total > MAX_RESPONSE_BYTES) {
                    throw violation("administrator response exceeds the transport limit");
                }
                output.write(buffer, 0, read);
            }
        } finally {
            try {
                input.close();
            } catch (IOException ignored) {
                // The response is discarded on failure; close errors add no usable result.
            }
        }
        return output.toByteArray();
    }

    private JsonNode parseJsonObject(byte[] bytes) {
        try (JsonParser parser = mapper.getFactory().createParser(bytes)) {
            JsonNode root = mapper.readTree(parser);
            if (root == null || !root.isObject()) {
                throw violation("administrator response must be a JSON object");
            }
            if (parser.nextToken() != null) {
                throw violation("administrator response contains trailing JSON content");
            }
            return root;
        } catch (AdminSdkException failure) {
            throw failure;
        } catch (IOException failure) {
            throw violation("administrator response is not valid JSON");
        }
    }

    private static AdminPage<AuthorizedUser> parseUserPage(
            JsonNode root, String requestCursor, int limit) {
        JsonNode itemsNode = arrayField(root, "items");
        if (itemsNode.size() > limit) {
            throw violation("administrator response page exceeds the requested limit");
        }
        List<AuthorizedUser> users = new ArrayList<>(itemsNode.size());
        String previousUserId = null;
        for (JsonNode item : itemsNode) {
            if (!item.isObject()) {
                throw violation("administrator response items contains a non-object");
            }
            String userId = stringField(item, "userId");
            requireResponseIdentifier(userId, "userId");
            if (userId.compareTo(requestCursor) <= 0) {
                throw violation("administrator response user does not advance the request cursor");
            }
            if (previousUserId != null && userId.compareTo(previousUserId) <= 0) {
                throw violation(
                        "administrator response users are not strictly ordered and unique");
            }
            previousUserId = userId;
            AuthorizationState state = parseAuthorizationState(stringField(item, "state"));
            try {
                users.add(new AuthorizedUser(userId, state));
            } catch (IllegalArgumentException failure) {
                throw violation("administrator response user is invalid");
            }
        }

        boolean hasMore = booleanField(root, "hasMore");
        String nextCursor = nextCursorField(root, hasMore, requestCursor);
        if (nextCursor != null && previousUserId != null
                && nextCursor.compareTo(previousUserId) < 0) {
            throw violation(
                    "administrator response cursor precedes the last returned user");
        }
        return new AdminPage<>(users, nextCursor, hasMore);
    }

    private static AdminPage<UserGroup> parseGroupPage(
            JsonNode root, String targetUserId, String requestCursor, int limit) {
        JsonNode itemsNode = arrayField(root, "items");
        if (itemsNode.size() > limit) {
            throw violation("administrator response page exceeds the requested limit");
        }
        List<UserGroup> groups = new ArrayList<>(itemsNode.size());
        String previousGroupId = null;
        for (JsonNode item : itemsNode) {
            if (!item.isObject()) {
                throw violation("administrator response items contains a non-object");
            }
            UserGroup group = parseGroupItem(item, targetUserId);
            if (!requestCursor.isEmpty() &&
                    ("agc_" + group.groupId().substring("agv_".length())).compareTo(requestCursor) <= 0) {
                throw violation("administrator response group does not advance the request cursor");
            }
            if (previousGroupId != null
                    && group.groupId().compareTo(previousGroupId) <= 0) {
                throw violation(
                        "administrator response groups are not strictly ordered and unique");
            }
            previousGroupId = group.groupId();
            groups.add(group);
        }

        boolean hasMore = booleanField(root, "hasMore");
        String nextCursor = nextCursorField(root, hasMore, requestCursor);
        return new AdminPage<>(groups, nextCursor, hasMore);
    }

    private static String nextCursorField(
            JsonNode root, boolean hasMore, String requestCursor) {
        JsonNode node = requiredField(root, "nextCursor");
        if (!hasMore) {
            if (!node.isNull()) {
                throw violation(
                        "administrator response nextCursor must be null when hasMore is false");
            }
            return null;
        }
        if (!node.isTextual()) {
            throw violation("administrator response nextCursor must be a string when hasMore");
        }
        String nextCursor = node.textValue();
        requireResponseIdentifier(nextCursor, "nextCursor");
        if (nextCursor.compareTo(requestCursor) <= 0) {
            throw violation("administrator response nextCursor did not advance");
        }
        return nextCursor;
    }

    private static UserGroup parseGroup(
            JsonNode root, String expectedTargetUserId, String expectedGroupId) {
        UserGroup group = parseGroupItem(root, expectedTargetUserId);
        if (!expectedGroupId.equals(group.groupId())) {
            throw violation("administrator response group does not match request");
        }
        return group;
    }

    private static UserGroup parseGroupItem(JsonNode root, String expectedTargetUserId) {
        String targetUserId = stringField(root, "targetUserId");
        String groupId = stringField(root, "groupId");
        requireResponseIdentifier(targetUserId, "targetUserId");
        requireResponseIdentifier(groupId, "groupId");
        if (!expectedTargetUserId.equals(targetUserId)) {
            throw violation("administrator response target user does not match request");
        }
        GroupState groupState = parseGroupState(stringField(root, "groupState"));
        AssociationState associationState =
                parseAssociationState(stringField(root, "associationState"));

        JsonNode rangesNode = requiredField(root, "readableRanges");
        if (!rangesNode.isArray()) {
            throw violation("administrator response readableRanges must be an array");
        }
        List<SeqRange> ranges = new ArrayList<>();
        for (JsonNode rangeNode : rangesNode) {
            if (!rangeNode.isObject()) {
                throw violation("administrator response readableRanges contains a non-object");
            }
            long fromSeq = decimalField(rangeNode, "fromSeq", true);
            long toSeq = decimalField(rangeNode, "toSeq", true);
            try {
                ranges.add(new SeqRange(fromSeq, toSeq));
            } catch (IllegalArgumentException failure) {
                throw violation("administrator response readableRanges contains an invalid range");
            }
        }
        GroupReadScope readScope;
        try {
            readScope = new GroupReadScope(ranges);
        } catch (IllegalArgumentException failure) {
            throw violation("administrator response readableRanges is not sorted and disjoint");
        }
        try {
            return new UserGroup(targetUserId, groupId, groupState, associationState, readScope);
        } catch (IllegalArgumentException failure) {
            throw violation("administrator response group is invalid");
        }
    }

    private static HistoryPage parseHistory(JsonNode root, HistoryQuery query) {
        JsonNode snapshotNode = objectField(root, "snapshot");
        String snapshotGroupId = stringField(snapshotNode, "groupId");
        String snapshotId = stringField(snapshotNode, "snapshotId");
        long maxSeq = decimalField(snapshotNode, "maxSeq", true);
        if (!query.groupId().equals(snapshotGroupId)) {
            throw violation("administrator response snapshot belongs to a different group");
        }
        HistorySnapshot snapshot;
        try {
            snapshot = new HistorySnapshot(snapshotGroupId, snapshotId, maxSeq);
        } catch (IllegalArgumentException failure) {
            throw violation("administrator response snapshot is invalid");
        }
        if (query.pinnedSnapshot() != null && !query.pinnedSnapshot().equals(snapshot)) {
            throw new AdminSdkException(
                    AdminSdkException.ErrorCode.HISTORY_SNAPSHOT_MISMATCH,
                    "administrator response changed the pinned export snapshot",
                    false);
        }
        if (query.afterSeq() > maxSeq) {
            throw violation("administrator response snapshot precedes afterSeq");
        }

        JsonNode messagesNode = requiredField(root, "messages");
        if (!messagesNode.isArray()) {
            throw violation("administrator response messages must be an array");
        }
        if (messagesNode.size() > query.limit()) {
            throw violation("administrator response page exceeds the requested limit");
        }
        List<DurableMessage> messages = new ArrayList<>(messagesNode.size());
        long expectedSeq = query.afterSeq();
        for (JsonNode messageNode : messagesNode) {
            if (!messageNode.isObject()) {
                throw violation("administrator response messages contains a non-object");
            }
            String messageGroupId = stringField(messageNode, "groupId");
            long seq = decimalField(messageNode, "seq", false);
            String messageId = stringField(messageNode, "messageId");
            String dataBase64 = stringField(messageNode, "dataBase64");
            if (!query.groupId().equals(messageGroupId)) {
                throw violation("administrator response message belongs to a different group");
            }
            if (expectedSeq == Long.MAX_VALUE || seq != expectedSeq + 1) {
                throw violation(
                        "administrator response messages are not contiguous from afterSeq");
            }
            expectedSeq = seq;
            if (AdminValues.isBlank(messageId)) {
                throw violation("administrator response messageId is blank");
            }
            byte[] data = decodeBase64(dataBase64);
            if (data.length == 0) {
                throw violation("administrator response durable data is empty");
            }
            try {
                messages.add(new DurableMessage(
                        messageGroupId, seq, messageId, new DurablePayload(data)));
            } catch (IllegalArgumentException failure) {
                throw violation("administrator response message is invalid");
            }
        }

        long nextAfterSeq = decimalField(root, "nextAfterSeq", true);
        JsonNode moreNode = requiredField(root, "more");
        if (!moreNode.isBoolean()) {
            throw violation("administrator response more must be a boolean");
        }
        boolean more = moreNode.booleanValue();
        if (nextAfterSeq > maxSeq) {
            throw violation("administrator response nextAfterSeq exceeds the snapshot");
        }
        if (messages.isEmpty()) {
            if (more) {
                throw violation("administrator response reports more pages without messages");
            }
            if (query.afterSeq() != maxSeq) {
                throw violation("administrator response empty page precedes the snapshot upper bound");
            }
            if (nextAfterSeq != query.afterSeq()) {
                throw violation("administrator response empty page changed the continuation cursor");
            }
        } else {
            if (nextAfterSeq != expectedSeq) {
                throw violation(
                        "administrator response cursor does not match the last returned sequence");
            }
            if (more && expectedSeq >= maxSeq) {
                throw violation(
                        "administrator response reports more pages at the snapshot upper bound");
            }
            if (!more && expectedSeq != maxSeq) {
                throw violation(
                        "administrator response page ended before the snapshot upper bound");
            }
        }
        try {
            return new HistoryPage(snapshot, messages, nextAfterSeq, more);
        } catch (IllegalArgumentException failure) {
            throw violation("administrator response history page is invalid");
        }
    }

    private static BackfillPage parseBackfill(JsonNode root, BackfillRequest request) {
        String groupId = stringField(root, "groupId");
        if (!request.groupId().equals(groupId)) {
            throw violation("administrator backfill group does not match request");
        }
        JsonNode messagesNode = arrayField(root, "messages");
        if (messagesNode.size() > request.limit()) {
            throw violation("administrator backfill exceeds the requested limit");
        }
        List<DurableMessage> messages = new ArrayList<>(messagesNode.size());
        long expectedSeq = request.afterSeq();
        for (JsonNode messageNode : messagesNode) {
            if (!messageNode.isObject() || !groupId.equals(stringField(messageNode, "groupId"))) {
                throw violation("administrator backfill contains a foreign message");
            }
            long seq = decimalField(messageNode, "seq", false);
            if (expectedSeq == Long.MAX_VALUE || seq != expectedSeq + 1 ||
                    seq > request.throughSeqInclusive()) {
                throw violation("administrator backfill has a sequence gap or exceeds its upper bound");
            }
            expectedSeq = seq;
            String messageId = stringField(messageNode, "messageId");
            if (AdminValues.isBlank(messageId)) {
                throw violation("administrator backfill messageId is blank");
            }
            byte[] data = decodeBase64(stringField(messageNode, "dataBase64"));
            if (data.length == 0) {
                throw violation("administrator backfill durable data is empty");
            }
            messages.add(new DurableMessage(groupId, seq, messageId, data));
        }
        long nextAfterSeq = decimalField(root, "nextAfterSeq", true);
        boolean more = booleanField(root, "more");
        if (messages.isEmpty() || nextAfterSeq != expectedSeq ||
                nextAfterSeq > request.throughSeqInclusive() ||
                (more && nextAfterSeq >= request.throughSeqInclusive()) ||
                (!more && nextAfterSeq != request.throughSeqInclusive())) {
            throw violation("administrator backfill cursor is inconsistent");
        }
        return new BackfillPage(groupId, messages, nextAfterSeq, more);
    }

    private static AuthorizationState parseAuthorizationState(String value) {
        if ("CURRENT".equals(value)) {
            return AuthorizationState.CURRENT;
        }
        if ("HISTORICAL".equals(value)) {
            return AuthorizationState.HISTORICAL;
        }
        throw violation("administrator response contains an unknown user state");
    }

    private static GroupState parseGroupState(String value) {
        if ("ACTIVE".equals(value)) {
            return GroupState.ACTIVE;
        }
        if ("CLOSED".equals(value)) {
            return GroupState.CLOSED;
        }
        throw violation("administrator response contains an unknown groupState");
    }

    private static AssociationState parseAssociationState(String value) {
        if ("CURRENT".equals(value)) {
            return AssociationState.CURRENT;
        }
        if ("HISTORICAL".equals(value)) {
            return AssociationState.HISTORICAL;
        }
        throw violation("administrator response contains an unknown associationState");
    }

    private static JsonNode requiredField(JsonNode parent, String name) {
        JsonNode value = parent.get(name);
        if (value == null) {
            throw violation("administrator response is missing field " + name);
        }
        return value;
    }

    private static JsonNode objectField(JsonNode parent, String name) {
        JsonNode value = requiredField(parent, name);
        if (!value.isObject()) {
            throw violation("administrator response field " + name + " must be an object");
        }
        return value;
    }

    private static JsonNode arrayField(JsonNode parent, String name) {
        JsonNode value = requiredField(parent, name);
        if (!value.isArray()) {
            throw violation("administrator response field " + name + " must be an array");
        }
        return value;
    }

    private static boolean booleanField(JsonNode parent, String name) {
        JsonNode value = requiredField(parent, name);
        if (!value.isBoolean()) {
            throw violation("administrator response field " + name + " must be a boolean");
        }
        return value.booleanValue();
    }

    private static String stringField(JsonNode parent, String name) {
        JsonNode value = requiredField(parent, name);
        if (!value.isTextual()) {
            throw violation("administrator response field " + name + " must be a string");
        }
        return value.textValue();
    }

    private static long decimalField(JsonNode parent, String name, boolean allowZero) {
        JsonNode node = requiredField(parent, name);
        if (!node.isTextual()) {
            throw violation(
                    "administrator response field " + name + " must be a decimal string");
        }
        String value = node.textValue();
        if (value.isEmpty() || value.length() > 19) {
            throw violation("administrator response field " + name + " is not a valid decimal");
        }
        if (value.length() > 1 && value.charAt(0) == '0') {
            throw violation("administrator response field " + name + " is not canonical decimal");
        }
        for (int index = 0; index < value.length(); index++) {
            char character = value.charAt(index);
            if (character < '0' || character > '9') {
                throw violation(
                        "administrator response field " + name + " is not a valid decimal");
            }
        }
        long parsed;
        try {
            parsed = Long.parseLong(value);
        } catch (NumberFormatException failure) {
            throw violation("administrator response field " + name + " is out of range");
        }
        if (!allowZero && parsed < 1) {
            throw violation("administrator response field " + name + " must be >= 1");
        }
        return parsed;
    }

    private static byte[] decodeBase64(String value) {
        if ((value.length() & 3) != 0) {
            throw violation("administrator response dataBase64 is not canonical Base64");
        }
        int padding = 0;
        for (int index = value.length() - 1;
                index >= 0 && value.charAt(index) == '=';
                index--) {
            padding++;
        }
        if (padding > 2 || (padding > 0 && padding == value.length())) {
            throw violation("administrator response dataBase64 is not canonical Base64");
        }
        for (int index = 0; index < value.length() - padding; index++) {
            char character = value.charAt(index);
            boolean base64Character = (character >= 'A' && character <= 'Z')
                    || (character >= 'a' && character <= 'z')
                    || (character >= '0' && character <= '9')
                    || character == '+'
                    || character == '/';
            if (!base64Character) {
                throw violation("administrator response dataBase64 is not canonical Base64");
            }
        }
        byte[] decoded;
        try {
            decoded = Base64.getDecoder().decode(value);
        } catch (IllegalArgumentException failure) {
            throw violation("administrator response dataBase64 is invalid");
        }
        if (!Base64.getEncoder().encodeToString(decoded).equals(value)) {
            throw violation("administrator response dataBase64 is not canonical Base64");
        }
        return decoded;
    }

    private static void requireToken(AdminToken token) {
        if (token == null) {
            throw invalidArgument("token is required");
        }
        String value = token.value();
        for (int index = 0; index < value.length(); index++) {
            char character = value.charAt(index);
            if (character < 0x21 || character > 0x7e) {
                throw invalidArgument("token is not valid in an HTTP header");
            }
        }
    }

    private static String requireListCursor(String cursor) {
        if (cursor == null || cursor.isEmpty()) {
            return "";
        }
        requireIdentifierShape(cursor, "cursor");
        return cursor;
    }

    private static void requireListLimit(int limit) {
        if (limit < 1 || limit > MAX_PAGE_LIMIT) {
            throw invalidArgument("limit must be between 1 and " + MAX_PAGE_LIMIT);
        }
    }

    private static void requireTargetUserId(String targetUserId) {
        if (AdminValues.isBlank(targetUserId)) {
            throw invalidArgument("targetUserId must not be blank");
        }
        requireIdentifierShape(targetUserId, "targetUserId");
    }

    private static void requireGroupId(String groupId) {
        if (!GroupIds.isVirtualGroup(groupId)) {
            throw invalidArgument("groupId must be a new-link agv_ virtual group id");
        }
        requireIdentifierShape(groupId, "groupId");
    }

    private static void requireIdentifierShape(String value, String name) {
        if (!value.equals(value.trim())) {
            throw invalidArgument(name + " must not have surrounding whitespace");
        }
        for (int index = 0; index < value.length(); index++) {
            char character = value.charAt(index);
            if (character < 0x20 || character == 0x7f) {
                throw invalidArgument(name + " contains a control character");
            }
        }
    }

    private static void requireResponseIdentifier(String value, String name) {
        if (AdminValues.isBlank(value)
                || isSpace(value.charAt(0))
                || isSpace(value.charAt(value.length() - 1))) {
            throw violation("administrator response field " + name + " is blank or padded");
        }
        for (int index = 0; index < value.length(); index++) {
            char character = value.charAt(index);
            if (character < 0x20 || character == 0x7f) {
                throw violation(
                        "administrator response field " + name + " contains a control character");
            }
        }
    }

    private static boolean isSpace(char character) {
        return Character.isWhitespace(character) || Character.isSpaceChar(character);
    }

    private static String validateBaseUri(URI baseUri) {
        Objects.requireNonNull(baseUri, "baseUri");
        if (!baseUri.isAbsolute() || baseUri.isOpaque()) {
            throw new IllegalArgumentException("baseUri must be an absolute hierarchical URI");
        }
        String scheme = baseUri.getScheme();
        if (scheme == null) {
            throw new IllegalArgumentException("baseUri must have a scheme");
        }
        scheme = scheme.toLowerCase(Locale.ROOT);
        if (!"https".equals(scheme) && !"http".equals(scheme)) {
            throw new IllegalArgumentException("baseUri must use https, or http for loopback");
        }
        if (baseUri.getRawUserInfo() != null) {
            throw new IllegalArgumentException("baseUri must not contain userinfo");
        }
        if (baseUri.getRawQuery() != null) {
            throw new IllegalArgumentException("baseUri must not contain a query");
        }
        if (baseUri.getRawFragment() != null) {
            throw new IllegalArgumentException("baseUri must not contain a fragment");
        }
        String path = baseUri.getRawPath();
        if (path != null && !path.isEmpty() && !"/".equals(path)) {
            throw new IllegalArgumentException("baseUri must not contain a path");
        }
        String host = baseUri.getHost();
        if (host == null || host.isEmpty()) {
            throw new IllegalArgumentException("baseUri must contain a host");
        }
        if ("http".equals(scheme) && !isLoopbackHost(host)) {
            throw new IllegalArgumentException(
                    "http baseUri is allowed only for 127.0.0.1 or localhost");
        }
        int port = baseUri.getPort();
        if (port == 0 || port > 65535) {
            throw new IllegalArgumentException("baseUri port is invalid");
        }
        String authority = baseUri.getRawAuthority();
        if (authority == null || authority.isEmpty()) {
            throw new IllegalArgumentException("baseUri must contain an authority");
        }
        return scheme + "://" + authority;
    }

    private static boolean isLoopbackHost(String host) {
        return "127.0.0.1".equals(host) || "localhost".equalsIgnoreCase(host);
    }

    private static int boundedTimeout(Duration timeout, String name, long maxMillis) {
        Objects.requireNonNull(timeout, name);
        long millis;
        try {
            millis = timeout.toMillis();
        } catch (ArithmeticException failure) {
            throw new IllegalArgumentException(name + " is out of range");
        }
        if (millis < 1 || millis > maxMillis) {
            throw new IllegalArgumentException(
                    name + " must be between 1 and " + maxMillis + " ms");
        }
        return (int) millis;
    }

    private static AdminSdkException httpFailure(int status, boolean directoryRequest) {
        switch (status) {
            case HttpURLConnection.HTTP_BAD_REQUEST:
                return new AdminSdkException(
                        AdminSdkException.ErrorCode.INVALID_ARGUMENT,
                        "administrator endpoint rejected the request (HTTP 400)",
                        false);
            case HttpURLConnection.HTTP_UNAUTHORIZED:
                return new AdminSdkException(
                        AdminSdkException.ErrorCode.AUTHORIZATION_DENIED,
                        "administrator token was rejected (HTTP 401)",
                        false);
            case HttpURLConnection.HTTP_FORBIDDEN:
                return new AdminSdkException(
                        AdminSdkException.ErrorCode.AUTHORIZATION_DENIED,
                        "administrator is not authorized (HTTP 403)",
                        false);
            case HttpURLConnection.HTTP_NOT_FOUND:
                return new AdminSdkException(
                        AdminSdkException.ErrorCode.GROUP_NOT_FOUND,
                        "group or target user is unavailable (HTTP 404)",
                        false);
            case HttpURLConnection.HTTP_GONE:
                return new AdminSdkException(
                        AdminSdkException.ErrorCode.GROUP_NOT_READY,
                        "group is not ready for live backfill (HTTP 410)",
                        false);
            case HttpURLConnection.HTTP_CONFLICT:
                if (directoryRequest) {
                    return violation(
                            "administrator directory state changed (HTTP 409)");
                }
                return new AdminSdkException(
                        AdminSdkException.ErrorCode.HISTORY_SNAPSHOT_MISMATCH,
                        "history state changed; restart export (HTTP 409)",
                        false);
            case 413:
                return new AdminSdkException(
                        AdminSdkException.ErrorCode.PROTOCOL_VIOLATION,
                        "administrator response exceeded the page budget (HTTP 413)",
                        false);
            case HttpURLConnection.HTTP_UNAVAILABLE:
                return new AdminSdkException(
                        AdminSdkException.ErrorCode.TRANSPORT_ERROR,
                        "administrator service is unavailable (HTTP 503)",
                        true);
            default:
                if (status >= 300 && status < 400) {
                    return violation("administrator redirect is not allowed (HTTP " + status + ")");
                }
                if (status >= 500) {
                    return new AdminSdkException(
                            AdminSdkException.ErrorCode.TRANSPORT_ERROR,
                            "administrator service failed (HTTP " + status + ")",
                            true);
                }
                return new AdminSdkException(
                        AdminSdkException.ErrorCode.TRANSPORT_ERROR,
                        "unexpected administrator HTTP status " + status,
                        false);
        }
    }

    private static AdminSdkException timeoutFailure(Phase phase) {
        switch (phase) {
            case CONNECTING:
                return new AdminSdkException(
                        AdminSdkException.ErrorCode.TIMEOUT,
                        "administrator connect timed out before the request was sent",
                        true);
            case SENDING:
                return new AdminSdkException(
                        AdminSdkException.ErrorCode.TIMEOUT,
                        "administrator request write timed out; the result is unknown",
                        false);
            default:
                return new AdminSdkException(
                        AdminSdkException.ErrorCode.TIMEOUT,
                        "administrator read timed out after the request was sent;"
                                + " the result is unknown",
                        false);
        }
    }

    private static AdminSdkException transportFailure(Phase phase) {
        switch (phase) {
            case CONNECTING:
                return new AdminSdkException(
                        AdminSdkException.ErrorCode.TRANSPORT_ERROR,
                        "administrator connection failed before the request was sent",
                        true);
            case SENDING:
                return new AdminSdkException(
                        AdminSdkException.ErrorCode.TRANSPORT_ERROR,
                        "administrator request send failed; the result is unknown",
                        false);
            default:
                return new AdminSdkException(
                        AdminSdkException.ErrorCode.TRANSPORT_ERROR,
                        "administrator response failed after the request was sent;"
                                + " the result is unknown",
                        false);
        }
    }

    private static AdminSdkException invalidArgument(String message) {
        return new AdminSdkException(AdminSdkException.ErrorCode.INVALID_ARGUMENT, message, false);
    }

    private static AdminSdkException violation(String message) {
        return new AdminSdkException(
                AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, message, false);
    }

    private static AdminSdkException unsupported(String operation) {
        return new AdminSdkException(
                AdminSdkException.ErrorCode.PROTOCOL_VIOLATION,
                "read-only HTTP adapter does not implement " + operation,
                false);
    }

    private enum Phase {
        CONNECTING,
        SENDING,
        RECEIVING
    }
}
