package com.aliyun.wuying.sdk.internal.admin;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.transport.SocketConnection;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.fasterxml.jackson.core.JsonFactory;
import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.StreamReadFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Base64;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * WebSocket adapter for one administrator virtual-group subscription.
 *
 * <p>The bearer token is sent only in the upgrade request's {@code Authorization} header. Server
 * frames are decoded strictly and bounded; this helper never retries, reconnects, rewrites
 * sequences or manages backfill cursors.
 */
final class AdminWebSocketSubscription {

    static final String WEBSOCKET_PATH = "/mc/admin/v1/ws";
    static final int MAX_FRAME_BYTES = 200 * 1024;
    static final int MAX_SUBSCRIBE_FRAME_BYTES = 4 * 1024;
    static final int MAX_IDENTIFIER_CHARS = 1024;
    private static final long DEFAULT_ACK_TIMEOUT_MILLIS = 15_000L;
    private static final ObjectMapper JSON = new ObjectMapper(
            JsonFactory.builder()
                    .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
                    .build());

    private AdminWebSocketSubscription() {
    }

    static SubscriptionStream open(
            int connectTimeoutMillis,
            URI baseUri,
            AdminToken token,
            SubscriptionOpenRequest request,
            SubscriptionTransportListener listener) {
        return open(connectTimeoutMillis, baseUri, token, request, listener, DEFAULT_ACK_TIMEOUT_MILLIS);
    }

    static SubscriptionStream open(
            int connectTimeoutMillis,
            URI baseUri,
            AdminToken token,
            SubscriptionOpenRequest request,
            SubscriptionTransportListener listener,
            long ackTimeoutMillis) {
        if (connectTimeoutMillis < 1 || connectTimeoutMillis > 30_000) {
            throw invalidArgument("connect timeout is out of range");
        }
        if (token == null) {
            throw invalidArgument("token is required");
        }
        requireHeaderToken(token.value());
        if (request == null) {
            throw invalidArgument("subscription request is required");
        }
        requireRequestIdentifier(request.targetUserId(), "targetUserId");
        requireRequestIdentifier(request.groupId(), "groupId");
        if (listener == null) {
            throw invalidArgument("listener is required");
        }
        if (ackTimeoutMillis < 1 || ackTimeoutMillis > 60_000) {
            throw invalidArgument("ack timeout is out of range");
        }

        URI uri = URI.create(webSocketUrl(baseUri));
        String subscribeFrame = subscribeFrame(request);
        Session session = new Session(listener, request.groupId(), request.lastCommittedSeq(), subscribeFrame,
                CallContext.withTimeout(Duration.ofMillis(connectTimeoutMillis)));
        session.startAckTimeout(ackTimeoutMillis);
        Thread reader = new Thread(() -> session.run(uri, token.value()), "wuying-admin-ws-reader");
        reader.setDaemon(true);
        reader.start();
        return session;
    }

    private static String webSocketUrl(URI baseUri) {
        if (baseUri == null) {
            throw invalidArgument("baseUri is required");
        }
        if (baseUri.isOpaque()
                || baseUri.getRawUserInfo() != null
                || baseUri.getRawQuery() != null
                || baseUri.getRawFragment() != null) {
            throw invalidArgument("baseUri must not contain userinfo, query or fragment");
        }
        String scheme = baseUri.getScheme();
        String socketScheme;
        if ("http".equalsIgnoreCase(scheme)) {
            if (!"127.0.0.1".equals(baseUri.getHost()) && !"localhost".equalsIgnoreCase(baseUri.getHost())) {
                throw invalidArgument("http baseUri is allowed only for loopback");
            }
            socketScheme = "ws";
        } else if ("https".equalsIgnoreCase(scheme)) {
            socketScheme = "wss";
        } else {
            throw invalidArgument("baseUri must use http or https");
        }
        if (baseUri.getPort() == 0 || baseUri.getPort() > 65535) {
            throw invalidArgument("baseUri port is invalid");
        }
        String path = baseUri.getRawPath();
        if (path != null && !path.isEmpty() && !"/".equals(path)) {
            throw invalidArgument("baseUri must not contain a path");
        }
        String host = baseUri.getHost();
        if (AdminValues.isBlank(host)) {
            throw invalidArgument("baseUri must contain a host");
        }
        String authority = host.indexOf(':') >= 0 && !host.startsWith("[")
                ? "[" + host + "]"
                : host;
        StringBuilder url = new StringBuilder(socketScheme)
                .append("://")
                .append(authority);
        if (baseUri.getPort() != -1) {
            url.append(':').append(baseUri.getPort());
        }
        return url.append(WEBSOCKET_PATH).toString();
    }

    private static void requireHeaderToken(String value) {
        if (value.isEmpty() || value.length() > 8 * 1024) {
            throw invalidArgument("token is not valid in an HTTP header");
        }
        for (int index = 0; index < value.length(); index++) {
            char character = value.charAt(index);
            if (character < 0x21 || character > 0x7e) {
                throw invalidArgument("token is not valid in an HTTP header");
            }
        }
    }

    private static void requireRequestIdentifier(String value, String name) {
        if (AdminValues.isBlank(value)) {
            throw invalidArgument(name + " must not be blank");
        }
        if (value.length() > MAX_IDENTIFIER_CHARS) {
            throw invalidArgument(name + " is too long");
        }
        if (isSpace(value.charAt(0)) || isSpace(value.charAt(value.length() - 1))) {
            throw invalidArgument(name + " must not be padded with whitespace");
        }
        for (int index = 0; index < value.length(); index++) {
            char character = value.charAt(index);
            if (character < 0x20 || character == 0x7f) {
                throw invalidArgument(name + " contains a control character");
            }
        }
    }

    private static String subscribeFrame(SubscriptionOpenRequest request) {
        ObjectNode frame = JSON.createObjectNode();
        frame.put("type", "subscribe");
        frame.put("targetUserId", request.targetUserId());
        frame.put("groupId", request.groupId());
        frame.put("lastCommittedSeq", Long.toString(request.lastCommittedSeq()));
        String encoded;
        try {
            encoded = JSON.writeValueAsString(frame);
        } catch (JsonProcessingException failure) {
            throw invalidArgument("subscription request could not be encoded");
        }
        if (encoded.getBytes(StandardCharsets.UTF_8).length > MAX_SUBSCRIBE_FRAME_BYTES) {
            throw invalidArgument("subscription request exceeds " + MAX_SUBSCRIBE_FRAME_BYTES + " bytes");
        }
        return encoded;
    }

    private static AdminSdkException invalidArgument(String message) {
        return new AdminSdkException(
                AdminSdkException.ErrorCode.INVALID_ARGUMENT, message, false);
    }

    private static boolean isSpace(char character) {
        return Character.isWhitespace(character) || Character.isSpaceChar(character);
    }

    private static JsonNode parseStrict(String text) {
        try (JsonParser parser = JSON.getFactory().createParser(text)) {
            JsonNode frame = JSON.readTree(parser);
            if (frame == null || !frame.isObject()) {
                throw new ProtocolViolation("server frame must be a JSON object");
            }
            if (parser.nextToken() != null) {
                throw new ProtocolViolation("server frame contains trailing data");
            }
            return frame;
        } catch (ProtocolViolation failure) {
            throw failure;
        } catch (JsonProcessingException failure) {
            throw new ProtocolViolation("server frame is not valid JSON");
        } catch (IOException failure) {
            throw new ProtocolViolation("server frame is not valid JSON");
        }
    }

    private static void requireExactFields(JsonNode frame, String... names) {
        if (frame.size() != names.length) {
            throw new ProtocolViolation("server frame has unexpected fields");
        }
        for (String name : names) {
            if (!frame.has(name)) {
                throw new ProtocolViolation("server frame is missing required fields");
            }
        }
    }

    private static String stringField(JsonNode frame, String name) {
        JsonNode value = frame.get(name);
        if (value == null || !value.isTextual()) {
            throw new ProtocolViolation("server frame field " + name + " must be a string");
        }
        return value.textValue();
    }

    private static String identifierField(JsonNode frame, String name) {
        String value = stringField(frame, name);
        if (value.isEmpty() || value.length() > MAX_IDENTIFIER_CHARS) {
            throw new ProtocolViolation("server frame field " + name + " has an invalid length");
        }
        if (isSpace(value.charAt(0)) || isSpace(value.charAt(value.length() - 1))) {
            throw new ProtocolViolation("server frame field " + name + " is padded");
        }
        for (int index = 0; index < value.length(); index++) {
            char character = value.charAt(index);
            if (character < 0x20 || character == 0x7f) {
                throw new ProtocolViolation(
                        "server frame field " + name + " contains a control character");
            }
        }
        return value;
    }

    private static long decimalField(JsonNode frame, String name, boolean allowZero) {
        String value = stringField(frame, name);
        if (value.isEmpty() || value.length() > 19) {
            throw new ProtocolViolation("server frame field " + name + " is not a valid decimal");
        }
        if (value.length() > 1 && value.charAt(0) == '0') {
            throw new ProtocolViolation(
                    "server frame field " + name + " is not canonical decimal");
        }
        for (int index = 0; index < value.length(); index++) {
            char character = value.charAt(index);
            if (character < '0' || character > '9') {
                throw new ProtocolViolation(
                        "server frame field " + name + " is not a valid decimal");
            }
        }
        long parsed;
        try {
            parsed = Long.parseLong(value);
        } catch (NumberFormatException failure) {
            throw new ProtocolViolation("server frame field " + name + " is out of range");
        }
        if (!allowZero && parsed < 1) {
            throw new ProtocolViolation("server frame field " + name + " must be >= 1");
        }
        return parsed;
    }

    private static byte[] decodeBase64(String value) {
        if ((value.length() & 3) != 0) {
            throw new ProtocolViolation("server frame dataBase64 is not canonical Base64");
        }
        int padding = 0;
        for (int index = value.length() - 1;
                index >= 0 && value.charAt(index) == '=';
                index--) {
            padding++;
        }
        if (padding > 2 || (padding > 0 && padding == value.length())) {
            throw new ProtocolViolation("server frame dataBase64 is not canonical Base64");
        }
        for (int index = 0; index < value.length() - padding; index++) {
            char character = value.charAt(index);
            boolean base64Character = (character >= 'A' && character <= 'Z')
                    || (character >= 'a' && character <= 'z')
                    || (character >= '0' && character <= '9')
                    || character == '+'
                    || character == '/';
            if (!base64Character) {
                throw new ProtocolViolation("server frame dataBase64 is not canonical Base64");
            }
        }
        byte[] decoded;
        try {
            decoded = Base64.getDecoder().decode(value);
        } catch (IllegalArgumentException failure) {
            throw new ProtocolViolation("server frame dataBase64 is invalid");
        }
        if (!Base64.getEncoder().encodeToString(decoded).equals(value)) {
            throw new ProtocolViolation("server frame dataBase64 is not canonical Base64");
        }
        return decoded;
    }

    private static final class ProtocolViolation extends RuntimeException {

        private static final long serialVersionUID = 1L;

        private ProtocolViolation(String message) {
            super(message);
        }
    }

    private static final class Session implements SubscriptionStream {

        private static final int WEBSOCKET_POLICY_VIOLATION = 1008;

        private final SubscriptionTransportListener listener;
        private final String expectedGroupId;
        private final long lastCommittedSeq;
        private final String subscribeFrame;
        private final AtomicBoolean closed = new AtomicBoolean();
        private final AtomicBoolean acknowledged = new AtomicBoolean();
        private final CallContext dialContext;
        private final ScheduledThreadPoolExecutor timer = new ScheduledThreadPoolExecutor(1, task -> {
            Thread thread = new Thread(task, "wuying-admin-ws-timer");
            thread.setDaemon(true);
            return thread;
        });
        private volatile SocketConnection webSocket;
        private volatile ScheduledFuture<?> ackTimeout;
        private volatile ScheduledFuture<?> heartbeat;

        private Session(
                SubscriptionTransportListener listener,
                String expectedGroupId,
                long lastCommittedSeq,
                String subscribeFrame,
                CallContext dialContext) {
            this.listener = listener;
            this.expectedGroupId = expectedGroupId;
            this.lastCommittedSeq = lastCommittedSeq;
            this.subscribeFrame = subscribeFrame;
            this.dialContext = dialContext;
            timer.setRemoveOnCancelPolicy(true);
            timer.setExecuteExistingDelayedTasksAfterShutdownPolicy(false);
        }

        private void run(URI uri, String bearerToken) {
            try {
                SocketConnection socket = SocketConnection.connectWithBearer(uri, MAX_FRAME_BYTES, dialContext, bearerToken);
                synchronized (this) {
                    if (closed.get()) { socket.close(); return; }
                    webSocket = socket;
                }
                socket.send(subscribeFrame.getBytes(StandardCharsets.UTF_8));
                synchronized (this) {
                    if (closed.get()) { return; }
                    heartbeat = timer.scheduleAtFixedRate(() -> {
                        try { socket.ping(); } catch (IOException | RuntimeException failure) { transportFailure(); }
                    }, 25, 25, TimeUnit.SECONDS);
                }
                while (!closed.get()) { onMessage(new String(socket.read(), StandardCharsets.UTF_8)); }
            } catch (SocketConnection.UpgradeRejectedException failure) {
                if (failure.statusCode() == 401 || failure.statusCode() == 403) { serverClosed(WEBSOCKET_POLICY_VIOLATION); }
                else { transportFailure(); }
            } catch (SocketConnection.PeerClosedException failure) {
                serverClosed(failure.closeCode());
            } catch (BusinessException failure) {
                if ("DATA_TOO_LARGE".equals(failure.getCode())) { protocolFailure("server frame exceeds " + MAX_FRAME_BYTES + " bytes"); }
                else if ("PROTOCOL_ERROR".equals(failure.getCode())) { protocolFailure("invalid websocket frame or upgrade"); }
                else { transportFailure(); }
            } catch (IOException | RuntimeException failure) {
                transportFailure();
            } finally {
                release();
            }
        }

        // Cleanup is independent from the CAS that suppresses duplicate notifications.
        private synchronized void release() {
            dialContext.cancel();
            cancelAckTimeout();
            if (heartbeat != null) { heartbeat.cancel(false); }
            timer.shutdown();
            SocketConnection socket = webSocket;
            if (socket != null) { socket.close(); }
        }

        private void startAckTimeout(long timeoutMillis) {
            ackTimeout = timer.schedule(() -> {
                if (!acknowledged.get()) {
                    transportFailure();
                }
            }, timeoutMillis, TimeUnit.MILLISECONDS);
        }

        private void cancelAckTimeout() {
            ScheduledFuture<?> timer = ackTimeout;
            if (timer != null) {
                timer.cancel(false);
            }
        }

        @Override
        public void close() {
            closed.set(true);
            release();
        }

        private void onMessage(String text) {
            if (closed.get()) {
                return;
            }
            JsonNode frame;
            try {
                frame = parseStrict(text);
            } catch (ProtocolViolation failure) {
                protocolFailure(failure.getMessage());
                return;
            }
            String type;
            try {
                type = stringField(frame, "type");
            } catch (ProtocolViolation failure) {
                protocolFailure(failure.getMessage());
                return;
            }
            if (acknowledged.get()) {
                handleDeliveryFrame(frame, type);
            } else {
                handleAcknowledgementFrame(frame, type);
            }
        }

        private void handleAcknowledgementFrame(JsonNode frame, String type) {
            if ("delivery".equals(type)) {
                protocolFailure("delivery arrived before the subscription acknowledgement");
                return;
            }
            if (!"subscribed".equals(type)) {
                protocolFailure("unexpected server frame type");
                return;
            }
            SubscriptionAck ack;
            try {
                requireExactFields(frame, "type", "subscriptionId", "liveFromSeq");
                String subscriptionId = identifierField(frame, "subscriptionId");
                long liveFromSeq = decimalField(frame, "liveFromSeq", false);
                if (liveFromSeq <= lastCommittedSeq) {
                    throw new ProtocolViolation("subscription acknowledgement regressed behind the local cursor");
                }
                ack = new SubscriptionAck(subscriptionId, liveFromSeq);
            } catch (ProtocolViolation failure) {
                protocolFailure(failure.getMessage());
                return;
            } catch (IllegalArgumentException failure) {
                protocolFailure("server acknowledgement fields are invalid");
                return;
            }
            if (!acknowledged.compareAndSet(false, true)) {
                protocolFailure("duplicate subscription acknowledgement");
                return;
            }
            cancelAckTimeout();
            if (closed.get()) {
                return;
            }
            try {
                listener.onAck(ack);
            } catch (RuntimeException failure) {
                callbackFailure();
            }
        }

        private void handleDeliveryFrame(JsonNode frame, String type) {
            if ("subscribed".equals(type)) {
                protocolFailure("duplicate subscription acknowledgement");
                return;
            }
            if (!"delivery".equals(type)) {
                protocolFailure("unexpected server frame type");
                return;
            }
            DurableMessage message;
            try {
                requireExactFields(
                        frame, "type", "groupId", "seq", "messageId", "dataBase64");
                String groupId = identifierField(frame, "groupId");
                if (!expectedGroupId.equals(groupId)) {
                    throw new ProtocolViolation(
                            "delivery group does not match the requested subscription");
                }
                long seq = decimalField(frame, "seq", false);
                String messageId = identifierField(frame, "messageId");
                byte[] data = decodeBase64(stringField(frame, "dataBase64"));
                message = new DurableMessage(groupId, seq, messageId, data);
            } catch (ProtocolViolation failure) {
                protocolFailure(failure.getMessage());
                return;
            } catch (IllegalArgumentException failure) {
                protocolFailure("server delivery fields are invalid");
                return;
            }
            if (closed.get()) {
                return;
            }
            try {
                listener.onMessage(message);
            } catch (RuntimeException failure) {
                callbackFailure();
            }
        }

        private void serverClosed(int code) {
            boolean notify = closed.compareAndSet(false, true);
            release();
            if (!notify) { return; }
            if (code == WEBSOCKET_POLICY_VIOLATION) {
                try {
                    listener.onTerminated(new SubscriptionTermination(
                            SubscriptionTerminationReason.AUTHORIZATION_REVOKED,
                            "server closed the subscription with a policy violation"));
                } catch (RuntimeException ignored) {
                    // The stream is already terminal.
                }
                return;
            }
            try {
                listener.onDisconnected(new AdminSdkException(
                        AdminSdkException.ErrorCode.TRANSPORT_ERROR,
                        "subscription websocket closed by server (code " + code + ")",
                        true));
            } catch (RuntimeException ignored) {
                // The stream is already disconnected.
            }
        }

        private void protocolFailure(String detail) {
            boolean notify = closed.compareAndSet(false, true);
            release();
            if (!notify) { return; }
            try {
                listener.onDisconnected(new AdminSdkException(
                        AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, detail, false));
            } catch (RuntimeException ignored) {
                // The stream is already terminal.
            }
        }

        private void transportFailure() {
            boolean notify = closed.compareAndSet(false, true);
            release();
            if (!notify) { return; }
            try {
                listener.onDisconnected(new AdminSdkException(
                        AdminSdkException.ErrorCode.TRANSPORT_ERROR,
                        "subscription websocket transport failed",
                        true));
            } catch (RuntimeException ignored) {
                // The stream is already terminal.
            }
        }

        private void callbackFailure() {
            boolean notify = closed.compareAndSet(false, true);
            release();
            if (!notify) { return; }
            try {
                listener.onDisconnected(new AdminSdkException(
                        AdminSdkException.ErrorCode.TRANSPORT_ERROR,
                        "subscription callback failed",
                        false));
            } catch (RuntimeException ignored) {
                // The stream is already terminal.
            }
        }

    }
}
