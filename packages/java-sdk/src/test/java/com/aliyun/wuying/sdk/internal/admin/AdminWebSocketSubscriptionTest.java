package com.aliyun.wuying.sdk.internal.admin;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import mockwebserver3.MockResponse;
import mockwebserver3.MockWebServer;
import mockwebserver3.RecordedRequest;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class AdminWebSocketSubscriptionTest {

    private static final String TOKEN = "test-admin-token-value";
    private static final String TARGET = "user-1";
    private static final String GROUP = "agv_group_1";
    private static final String SUBSCRIBE_FRAME = "{\"type\":\"subscribe\","
            + "\"targetUserId\":\"user-1\","
            + "\"groupId\":\"agv_group_1\","
            + "\"lastCommittedSeq\":\"0\"}";

    private MockWebServer server;
    private RecordingListener listener;
    private SubscriptionStream stream;
    private ServerPeer peer;

    @BeforeEach
    void setUp() throws Exception {
        server = new MockWebServer();
        server.start();
        listener = new RecordingListener();
    }

    @AfterEach
    void tearDown() throws Exception {
        if (stream != null) {
            stream.close();
        }
        if (peer != null && peer.socket != null) {
            try {
                peer.socket.close(1000, "test complete");
            } catch (RuntimeException ignored) {
                // The peer may already be closed.
            }
            peer.closed.await(3, TimeUnit.SECONDS);
        }
        if (server != null) {
            server.close();
        }
    }

    @Test
    void sendsBearerOnlyInHeaderAndExactFirstFrame() throws Exception {
        ServerPeer peer = new ServerPeer();
        RecordedRequest handshake = start(peer);

        assertEquals("GET", handshake.getMethod());
        assertEquals("/mc/admin/v1/ws", handshake.getUrl().encodedPath());
        assertEquals("127.0.0.1", handshake.getUrl().host());
        assertEquals(server.getPort(), handshake.getUrl().port());
        assertNull(handshake.getUrl().query());
        assertFalse(handshake.getRequestLine().contains(TOKEN));
        assertFalse(handshake.getUrl().toString().contains(TOKEN));
        assertEquals(1, handshake.getHeaders().values("Authorization").size());
        assertEquals("Bearer " + TOKEN, handshake.getHeaders().get("Authorization"));

        String subscribe = peer.awaitReceived();
        assertEquals(SUBSCRIBE_FRAME, subscribe);
        assertFalse(subscribe.contains(TOKEN));
    }    @Test
    void acknowledgesOnceAndDeliversPayloadBytesVerbatim() throws Exception {
        ServerPeer peer = new ServerPeer();
        start(peer);
        peer.send("{\"type\":\"subscribed\",\"subscriptionId\":\"sub-1\",\"liveFromSeq\":\"7\"}");

        SubscriptionAck ack = listener.awaitAck();
        assertEquals(new SubscriptionAck("sub-1", 7L), ack);
        assertEquals(1, listener.ackCalls.get());

        byte[] payload = new byte[] {
            0x00, 0x01, 0x7f, (byte) 0x80, (byte) 0xff, 'h', 'i', '\n'
        };
        String encoded = Base64.getEncoder().encodeToString(payload);
        peer.send("{\"type\":\"delivery\",\"groupId\":\"" + GROUP
                + "\",\"seq\":\"7\",\"messageId\":\"message-1\","
                + "\"dataBase64\":\"" + encoded + "\"}");

        DurableMessage message = listener.awaitMessage();
        assertEquals(GROUP, message.groupId());
        assertEquals(7L, message.seq());
        assertEquals("message-1", message.messageId());
        assertArrayEquals(payload, message.payload().data());
        assertEquals(1, listener.messageCalls.get());
        assertEquals(1, listener.ackCalls.get());
    }

    @Test
    void rejectsDuplicateJsonFields() throws Exception {
        ServerPeer peer = new ServerPeer();
        start(peer);
        peer.send("{\"type\":\"subscribed\",\"subscriptionId\":\"sub-1\","
                + "\"liveFromSeq\":\"1\",\"liveFromSeq\":\"2\"}");

        assertProtocolFailure(listener.awaitDisconnected());
        assertTrue(listener.acks.isEmpty());
    }

    @Test
    void rejectsUnknownFields() throws Exception {
        ServerPeer peer = new ServerPeer();
        start(peer);
        peer.send("{\"type\":\"subscribed\",\"subscriptionId\":\"sub-1\","
                + "\"liveFromSeq\":\"1\",\"unexpected\":\"value\"}");

        assertProtocolFailure(listener.awaitDisconnected());
        assertTrue(listener.acks.isEmpty());
    }

    @Test
    void rejectsDeliveryBeforeAcknowledgement() throws Exception {
        ServerPeer peer = new ServerPeer();
        start(peer);
        peer.send("{\"type\":\"delivery\",\"groupId\":\"" + GROUP
                + "\",\"seq\":\"1\",\"messageId\":\"message-1\","
                + "\"dataBase64\":\"YQ==\"}");

        assertProtocolFailure(listener.awaitDisconnected());
        assertTrue(listener.acks.isEmpty());
        assertTrue(listener.messages.isEmpty());
        assertEquals(0, listener.messageCalls.get());
    }

    @Test
    void missingAcknowledgementTimesOutAndReleasesStream() throws Exception {
        peer = new ServerPeer();
        server.enqueue(new MockResponse.Builder().webSocketUpgrade(peer).build());
        URI baseUri = URI.create("http://127.0.0.1:" + server.getPort());
        stream = AdminWebSocketSubscription.open(5_000, baseUri, new AdminToken(TOKEN),
                new SubscriptionOpenRequest(TARGET, GROUP, 0L), listener, 100L);
        assertTrue(peer.opened.await(5, TimeUnit.SECONDS));
        peer.awaitReceived();
        Throwable failure = listener.awaitDisconnected();
        assertEquals(AdminSdkException.ErrorCode.TRANSPORT_ERROR, codeOf(failure));
        assertEquals(1, listener.disconnectCalls.get());
        assertTrue(listener.acks.isEmpty());
    }

    @Test
    void rejectsDuplicateAcknowledgementWithoutSecondCallback() throws Exception {
        ServerPeer peer = new ServerPeer();
        start(peer);
        String ack = "{\"type\":\"subscribed\",\"subscriptionId\":\"sub-1\","
                + "\"liveFromSeq\":\"1\"}";
        peer.send(ack);
        listener.awaitAck();
        peer.send(ack);

        assertProtocolFailure(listener.awaitDisconnected());
        assertEquals(1, listener.ackCalls.get());
    }

    @Test
    void rejectsNonCanonicalBase64() throws Exception {
        ServerPeer peer = new ServerPeer();
        start(peer);
        peer.send("{\"type\":\"subscribed\",\"subscriptionId\":\"sub-1\","
                + "\"liveFromSeq\":\"1\"}");
        listener.awaitAck();
        peer.send("{\"type\":\"delivery\",\"groupId\":\"" + GROUP
                + "\",\"seq\":\"1\",\"messageId\":\"message-1\","
                + "\"dataBase64\":\"AA\"}");

        assertProtocolFailure(listener.awaitDisconnected());
        assertTrue(listener.messages.isEmpty());
    }

    @Test
    void rejectsDeliveryForAnotherGroup() throws Exception {
        ServerPeer peer = new ServerPeer();
        start(peer);
        peer.send("{\"type\":\"subscribed\",\"subscriptionId\":\"sub-1\","
                + "\"liveFromSeq\":\"1\"}");
        listener.awaitAck();
        peer.send("{\"type\":\"delivery\",\"groupId\":\"agv_other\","
                + "\"seq\":\"1\",\"messageId\":\"message-1\","
                + "\"dataBase64\":\"YQ==\"}");

        assertProtocolFailure(listener.awaitDisconnected());
        assertTrue(listener.messages.isEmpty());
    }

    @Test
    void rejectsFramesAboveTheSizeLimit() throws Exception {
        ServerPeer peer = new ServerPeer();
        start(peer);
        StringBuilder field = new StringBuilder(AdminWebSocketSubscription.MAX_FRAME_BYTES + 1);
        for (int index = 0; index <= AdminWebSocketSubscription.MAX_FRAME_BYTES; index++) {
            field.append('a');
        }
        peer.send("{\"type\":\"subscribed\",\"subscriptionId\":\""
                + field + "\",\"liveFromSeq\":\"1\"}");

        Throwable failure = listener.awaitDisconnected();
        assertProtocolFailure(failure);
        assertTrue(failure.getMessage().contains("exceeds"));
        assertTrue(listener.acks.isEmpty());
    }

    @Test
    void deliversEveryArrivalWithoutSkippingOrMergingSequences() throws Exception {
        ServerPeer peer = new ServerPeer();
        start(peer);
        peer.send("{\"type\":\"subscribed\",\"subscriptionId\":\"sub-1\","
                + "\"liveFromSeq\":\"1\"}");
        listener.awaitAck();

        long[] sequences = {2L, 5L, 3L, 5L};
        for (int index = 0; index < sequences.length; index++) {
            peer.send("{\"type\":\"delivery\",\"groupId\":\"" + GROUP
                    + "\",\"seq\":\"" + sequences[index] + "\","
                    + "\"messageId\":\"message-" + index + "\","
                    + "\"dataBase64\":\"cGF5bG9hZA==\"}");
        }

        List<Long> received = new ArrayList<Long>();
        for (int index = 0; index < sequences.length; index++) {
            DurableMessage message = listener.awaitMessage();
            received.add(message.seq());
            assertEquals("message-" + index, message.messageId());
        }
        assertEquals(4, listener.messageCalls.get());
        assertArrayEquals(new Long[] {2L, 5L, 3L, 5L}, received.toArray(new Long[0]));
    }

    @Test
    void callbackFailureTerminatesWithoutLeakingTokenOrPayload() throws Exception {
        listener.messageFailure = new IllegalStateException(
                "callback saw " + TOKEN + " and payload-secret");
        ServerPeer peer = new ServerPeer();
        start(peer);
        peer.send("{\"type\":\"subscribed\",\"subscriptionId\":\"sub-1\","
                + "\"liveFromSeq\":\"1\"}");
        listener.awaitAck();
        peer.send("{\"type\":\"delivery\",\"groupId\":\"" + GROUP
                + "\",\"seq\":\"1\",\"messageId\":\"message-1\","
                + "\"dataBase64\":\"cGF5bG9hZC1zZWNyZXQ=\"}");

        Throwable failure = listener.awaitDisconnected();
        assertEquals(AdminSdkException.ErrorCode.TRANSPORT_ERROR, codeOf(failure));
        assertNull(failure.getCause());
        assertFalse(failure.toString().contains(TOKEN));
        assertFalse(failure.toString().contains("payload-secret"));
        assertEquals(1, listener.messageCalls.get());
        assertTrue(listener.messages.isEmpty());
    }

    @Test
    void closeIsIdempotentAndReleasesTheWebSocket() throws Exception {
        ServerPeer peer = new ServerPeer();
        start(peer);
        peer.awaitReceived();
        stream.close();
        stream.close();

        assertTrue(peer.closed.await(5, TimeUnit.SECONDS));
        assertTrue(listener.acks.isEmpty());
        assertTrue(listener.messages.isEmpty());
        assertTrue(listener.disconnects.isEmpty());
        assertTrue(listener.terminations.isEmpty());
        assertEquals(1, server.getRequestCount());
    }

    @Test
    void policyViolationMapsToAuthorizationRevoked() throws Exception {
        ServerPeer peer = new ServerPeer();
        start(peer);
        peer.socket.close(1008, "policy violation");

        SubscriptionTermination termination = listener.awaitTermination();
        assertEquals(SubscriptionTerminationReason.AUTHORIZATION_REVOKED,
                termination.reason());
        assertFalse(termination.detail().contains(TOKEN));
        assertTrue(listener.disconnects.isEmpty());

        stream.close();
        stream.close();
    }

    @Test
    void rejectedUpgradeWithHttp401IsTerminalNotRetryableDisconnect() throws Exception {
        server.enqueue(new MockResponse.Builder().code(401).body("rejected").build());
        URI baseUri = URI.create("http://127.0.0.1:" + server.getPort());
        stream = AdminWebSocketSubscription.open(5_000, baseUri, new AdminToken(TOKEN),
                new SubscriptionOpenRequest(TARGET, GROUP, 0L), listener);
        SubscriptionTermination termination = listener.awaitTermination();
        assertEquals(SubscriptionTerminationReason.AUTHORIZATION_REVOKED, termination.reason());
        assertTrue(listener.disconnects.isEmpty());
    }

    @Test
    void rejectedUpgradeWithHttp403IsTerminalNotRetryableDisconnect() throws Exception {
        server.enqueue(new MockResponse.Builder().code(403).body("rejected").build());
        URI baseUri = URI.create("http://127.0.0.1:" + server.getPort());
        stream = AdminWebSocketSubscription.open(5_000, baseUri, new AdminToken(TOKEN),
                new SubscriptionOpenRequest(TARGET, GROUP, 0L), listener);
        SubscriptionTermination termination = listener.awaitTermination();
        assertEquals(SubscriptionTerminationReason.AUTHORIZATION_REVOKED, termination.reason());
        assertTrue(listener.disconnects.isEmpty());
    }

    @Test
    void otherServerCloseMapsToDisconnectedOnce() throws Exception {
        ServerPeer peer = new ServerPeer();
        start(peer);
        peer.socket.close(1001, "going away");

        Throwable failure = listener.awaitDisconnected();
        assertEquals(AdminSdkException.ErrorCode.TRANSPORT_ERROR, codeOf(failure));
        assertTrue(listener.terminations.isEmpty());
        assertEquals(1, listener.disconnectCalls.get());
        assertEquals(1, server.getRequestCount());
    }

    @Test
    void abruptTransportFailureMapsToDisconnectedWithoutLeakingToken() throws Exception {
        ServerPeer peer = new ServerPeer();
        start(peer);
        peer.awaitReceived();
        server.close();
        server = null;

        Throwable failure = listener.awaitDisconnected();
        assertEquals(AdminSdkException.ErrorCode.TRANSPORT_ERROR, codeOf(failure));
        assertFalse(failure.toString().contains(TOKEN));
        assertTrue(listener.terminations.isEmpty());
        assertEquals(1, listener.disconnectCalls.get());
    }

    private RecordedRequest start(ServerPeer serverPeer) throws Exception {
        peer = serverPeer;
        server.enqueue(new MockResponse.Builder().webSocketUpgrade(peer).build());
        URI baseUri = URI.create("http://127.0.0.1:" + server.getPort());
        stream = AdminWebSocketSubscription.open(
                5_000,
                baseUri,
                new AdminToken(TOKEN),
                new SubscriptionOpenRequest(TARGET, GROUP, 0L),
                listener);
        assertTrue(peer.opened.await(5, TimeUnit.SECONDS));
        RecordedRequest handshake = server.takeRequest(5, TimeUnit.SECONDS);
        assertNotNull(handshake);
        return handshake;
    }

    private static void assertProtocolFailure(Throwable failure) {
        assertEquals(AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, codeOf(failure));
    }

    private static AdminSdkException.ErrorCode codeOf(Throwable failure) {
        assertTrue(failure instanceof AdminSdkException, "expected AdminSdkException");
        return ((AdminSdkException) failure).code();
    }

    private static final class RecordingListener implements SubscriptionTransportListener {

        final BlockingQueue<SubscriptionAck> acks = new LinkedBlockingQueue<SubscriptionAck>();
        final BlockingQueue<DurableMessage> messages = new LinkedBlockingQueue<DurableMessage>();
        final BlockingQueue<Throwable> disconnects = new LinkedBlockingQueue<Throwable>();
        final BlockingQueue<SubscriptionTermination> terminations =
                new LinkedBlockingQueue<SubscriptionTermination>();
        final AtomicInteger ackCalls = new AtomicInteger();
        final AtomicInteger messageCalls = new AtomicInteger();
        final AtomicInteger disconnectCalls = new AtomicInteger();
        final AtomicInteger terminationCalls = new AtomicInteger();
        volatile RuntimeException messageFailure;

        @Override
        public void onAck(SubscriptionAck ack) {
            ackCalls.incrementAndGet();
            acks.add(ack);
        }

        @Override
        public void onMessage(DurableMessage message) {
            messageCalls.incrementAndGet();
            RuntimeException failure = messageFailure;
            if (failure != null) {
                throw failure;
            }
            messages.add(message);
        }

        @Override
        public void onDisconnected(Throwable cause) {
            disconnectCalls.incrementAndGet();
            disconnects.add(cause);
        }

        @Override
        public void onTerminated(SubscriptionTermination termination) {
            terminationCalls.incrementAndGet();
            terminations.add(termination);
        }

        SubscriptionAck awaitAck() throws InterruptedException {
            SubscriptionAck ack = acks.poll(5, TimeUnit.SECONDS);
            assertNotNull(ack, "timed out waiting for ack");
            return ack;
        }

        DurableMessage awaitMessage() throws InterruptedException {
            DurableMessage message = messages.poll(5, TimeUnit.SECONDS);
            assertNotNull(message, "timed out waiting for message");
            return message;
        }

        Throwable awaitDisconnected() throws InterruptedException {
            Throwable failure = disconnects.poll(5, TimeUnit.SECONDS);
            assertNotNull(failure, "timed out waiting for disconnect");
            return failure;
        }

        SubscriptionTermination awaitTermination() throws InterruptedException {
            SubscriptionTermination termination = terminations.poll(5, TimeUnit.SECONDS);
            assertNotNull(termination, "timed out waiting for termination");
            return termination;
        }
    }

    private static final class ServerPeer extends WebSocketListener {

        final BlockingQueue<String> received = new LinkedBlockingQueue<String>();
        final CountDownLatch opened = new CountDownLatch(1);
        final CountDownLatch closed = new CountDownLatch(1);
        volatile WebSocket socket;

        @Override
        public void onOpen(WebSocket webSocket, Response response) {
            socket = webSocket;
            opened.countDown();
        }

        @Override
        public void onMessage(WebSocket webSocket, String text) {
            received.add(text);
        }

        @Override
        public void onMessage(WebSocket webSocket, ByteString bytes) {
            received.add(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
        }

        @Override
        public void onClosing(WebSocket webSocket, int code, String reason) {
            webSocket.close(code, reason);
        }

        @Override
        public void onClosed(WebSocket webSocket, int code, String reason) {
            closed.countDown();
        }

        @Override
        public void onFailure(WebSocket webSocket, Throwable failure, Response response) {
            closed.countDown();
        }

        String awaitReceived() throws InterruptedException {
            String message = received.poll(5, TimeUnit.SECONDS);
            assertNotNull(message, "timed out waiting for subscribe frame");
            return message;
        }

        void send(String text) {
            assertTrue(socket.send(text), "server websocket rejected the frame");
        }
    }
}
