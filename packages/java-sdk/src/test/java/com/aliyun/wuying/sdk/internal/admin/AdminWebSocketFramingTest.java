package com.aliyun.wuying.sdk.internal.admin;

import static org.junit.jupiter.api.Assertions.*;

import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.Arrays;
import java.util.Base64;
import java.util.Locale;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import mockwebserver3.MockResponse;
import mockwebserver3.MockWebServer;
import mockwebserver3.RecordedRequest;
import org.junit.jupiter.api.Test;

/** Raw peers leave payloads unfinished: rejection must happen before payload allocation/read. */
class AdminWebSocketFramingTest {
    private static final String TOKEN = "raw-peer-admin-token";
    private static final SubscriptionOpenRequest REQUEST = new SubscriptionOpenRequest("user-1", "agv_1", 0);

    @Test
    void rejectsHugeSingleFrameFromItsHeaderWithoutWaitingForPayload() throws Exception {
        try (RawPeer peer = new RawPeer("")) {
            Listener listener = new Listener();
            try (SubscriptionStream stream = open(peer, listener)) {
                peer.awaitSubscribe();
                peer.send(0x01, 127, 0, 0, 0, 1, 0, 0, 0, 0); // unfinished 4 GiB text frame
                assertProtocolFailure(listener);
                assertEquals(-1, peer.input().read());
                assertEquals(0, listener.acks.get());
            }
        }
    }

    @Test
    void rejectsCumulativeFragmentsFromContinuationHeaderWithoutWaitingForPayload() throws Exception {
        try (RawPeer peer = new RawPeer("")) {
            Listener listener = new Listener();
            try (SubscriptionStream stream = open(peer, listener)) {
                peer.awaitSubscribe();
                int size = AdminWebSocketSubscription.MAX_FRAME_BYTES - 1;
                peer.send(0x01, 127, 0, 0, 0, 0, size >>> 24, size >>> 16, size >>> 8, size);
                byte[] payload = new byte[size];
                Arrays.fill(payload, (byte) 'a');
                peer.output().write(payload);
                peer.output().flush();
                peer.send(0x80, 2); // no continuation payload: total would exceed 200 KiB
                assertProtocolFailure(listener);
                assertEquals(-1, peer.input().read());
            }
        }
    }

    @Test
    void doesNotOfferCompressionAndRejectsServerNegotiatedCompression() throws Exception {
        try (RawPeer peer = new RawPeer("Sec-WebSocket-Extensions: permessage-deflate\r\n")) {
            Listener listener = new Listener();
            try (SubscriptionStream stream = open(peer, listener)) {
                String upgrade = peer.handshake.get(5, TimeUnit.SECONDS).toLowerCase(Locale.ROOT);
                assertFalse(upgrade.contains("sec-websocket-extensions:"));
                assertTrue(upgrade.contains("authorization: bearer " + TOKEN));
                assertProtocolFailure(listener);
                assertEquals(-1, peer.input().read());
            }
        }
    }

    @Test
    void rejectsUnnegotiatedCompressedFrameBeforeReadingItsPayload() throws Exception {
        try (RawPeer peer = new RawPeer("")) {
            Listener listener = new Listener();
            try (SubscriptionStream stream = open(peer, listener)) {
                peer.awaitSubscribe();
                peer.send(0xc1, 126); // RSV1 set, no compressed payload or even extended length
                assertProtocolFailure(listener);
                assertEquals(-1, peer.input().read());
            }
        }
    }

    @Test
    void echoesRemoteCloseAndReleasesTcpForNormalGoingAwayAndRevocation() throws Exception {
        for (int code : new int[] {1000, 1001, 1008}) {
            try (RawPeer peer = new RawPeer("")) {
                Listener listener = new Listener();
                try (SubscriptionStream stream = open(peer, listener)) {
                    peer.awaitSubscribe();
                    peer.send(0x88, 2, code >>> 8, code);
                    Throwable event = listener.events.poll(5, TimeUnit.SECONDS);
                    assertNotNull(event);
                    if (code == 1008) {
                        assertTrue(event instanceof Terminated);
                        assertEquals(SubscriptionTerminationReason.AUTHORIZATION_REVOKED, ((Terminated) event).value.reason());
                    } else {
                        assertEquals(AdminSdkException.ErrorCode.TRANSPORT_ERROR, ((AdminSdkException) event).code());
                    }
                    assertArrayEquals(new byte[] {(byte) (code >>> 8), (byte) code}, peer.readClientFrame(8));
                    assertEquals(-1, peer.input().read());
                    stream.close();
                    stream.close();
                    assertEquals(1, listener.notifications.get());
                    assertTrue(listener.events.isEmpty());
                }
            }
        }
    }

    @Test
    void transportRejectsRedirectWithoutSendingBearerToAnotherPath() throws Exception {
        try (MockWebServer server = new MockWebServer()) {
            server.start();
            server.enqueue(new MockResponse.Builder().code(302)
                    .addHeader("Location", "/unexpected-admin-path").build());
            server.enqueue(new MockResponse.Builder().code(401).build());
            Listener listener = new Listener();
            try (HttpAdminTransport transport = new HttpAdminTransport(
                    URI.create("http://127.0.0.1:" + server.getPort()), Duration.ofSeconds(2), Duration.ofSeconds(2));
                    SubscriptionStream stream = transport.openSubscription(new AdminToken(TOKEN), REQUEST, listener)) {
                assertTrue(listener.events.poll(5, TimeUnit.SECONDS) instanceof AdminSdkException);
                RecordedRequest request = server.takeRequest(5, TimeUnit.SECONDS);
                assertNotNull(request);
                assertEquals("/mc/admin/v1/ws", request.getUrl().encodedPath());
                assertEquals("Bearer " + TOKEN, request.getHeaders().get("Authorization"));
                assertNull(server.takeRequest(200, TimeUnit.MILLISECONDS));
                assertEquals(1, server.getRequestCount());
            }
        }
    }

    private static SubscriptionStream open(RawPeer peer, Listener listener) {
        return AdminWebSocketSubscription.open(2_000, peer.baseUri(), new AdminToken(TOKEN), REQUEST, listener);
    }

    private static void assertProtocolFailure(Listener listener) throws Exception {
        Throwable event = listener.events.poll(5, TimeUnit.SECONDS);
        assertTrue(event instanceof AdminSdkException, "expected a bounded protocol failure, got " + event);
        assertEquals(AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, ((AdminSdkException) event).code());
        assertFalse(((AdminSdkException) event).retryable());
        assertEquals(1, listener.notifications.get());
    }

    private static final class Terminated extends Exception {
        private static final long serialVersionUID = 1L;
        final SubscriptionTermination value;
        Terminated(SubscriptionTermination value) { this.value = value; }
    }

    private static final class Listener implements SubscriptionTransportListener {
        final ArrayBlockingQueue<Throwable> events = new ArrayBlockingQueue<>(4);
        final AtomicInteger notifications = new AtomicInteger();
        final AtomicInteger acks = new AtomicInteger();
        @Override public void onAck(SubscriptionAck ack) { acks.incrementAndGet(); }
        @Override public void onMessage(DurableMessage message) { fail("no message expected"); }
        @Override public void onDisconnected(Throwable failure) { notifications.incrementAndGet(); events.add(failure); }
        @Override public void onTerminated(SubscriptionTermination value) { notifications.incrementAndGet(); events.add(new Terminated(value)); }
    }

    private static final class RawPeer implements AutoCloseable {
        final ServerSocket server = new ServerSocket();
        final CompletableFuture<String> handshake = new CompletableFuture<>();
        final CompletableFuture<Socket> upgraded = new CompletableFuture<>();
        final Thread acceptor;
        volatile Socket socket;

        RawPeer(String extraHeaders) throws Exception {
            server.bind(new InetSocketAddress("127.0.0.1", 0));
            acceptor = new Thread(() -> {
                try {
                    socket = server.accept();
                    socket.setSoTimeout(5_000);
                    String request = readHeader(socket.getInputStream());
                    handshake.complete(request);
                    String key = null;
                    for (String line : request.split("\r\n")) {
                        if (line.toLowerCase(Locale.ROOT).startsWith("sec-websocket-key:")) { key = line.substring(line.indexOf(':') + 1).trim(); }
                    }
                    if (key == null) { throw new AssertionError("upgrade has no key"); }
                    String accept = Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1")
                            .digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").getBytes(StandardCharsets.US_ASCII)));
                    socket.getOutputStream().write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                            + "Sec-WebSocket-Accept: " + accept + "\r\n" + extraHeaders + "\r\n").getBytes(StandardCharsets.US_ASCII));
                    socket.getOutputStream().flush();
                    upgraded.complete(socket);
                } catch (Throwable failure) {
                    handshake.completeExceptionally(failure);
                    upgraded.completeExceptionally(failure);
                }
            }, "raw-admin-websocket-peer");
            acceptor.setDaemon(true);
            acceptor.start();
        }

        URI baseUri() { return URI.create("http://127.0.0.1:" + server.getLocalPort()); }
        InputStream input() throws Exception { return upgraded.get(5, TimeUnit.SECONDS).getInputStream(); }
        OutputStream output() throws Exception { return upgraded.get(5, TimeUnit.SECONDS).getOutputStream(); }
        void send(int... bytes) throws Exception {
            OutputStream out = output();
            for (int value : bytes) { out.write(value); }
            out.flush();
        }
        void awaitSubscribe() throws Exception {
            String subscribe = new String(readClientFrame(1), StandardCharsets.UTF_8);
            assertTrue(subscribe.contains("\"type\":\"subscribe\""));
            assertFalse(subscribe.contains(TOKEN));
        }
        byte[] readClientFrame(int opcode) throws Exception {
            InputStream in = input();
            assertEquals(0x80 | opcode, octet(in));
            int second = octet(in);
            assertTrue((second & 128) != 0, "client frames must be masked");
            int size = second & 127;
            if (size == 126) { size = (octet(in) << 8) | octet(in); }
            assertTrue(size <= 4 * 1024, "bounded subscribe/control frame expected");
            byte[] mask = new byte[4];
            for (int i = 0; i < mask.length; i++) { mask[i] = (byte) octet(in); }
            byte[] body = new byte[size];
            for (int i = 0; i < body.length; i++) { body[i] = (byte) (octet(in) ^ mask[i % 4]); }
            return body;
        }
        static int octet(InputStream in) throws Exception {
            int value = in.read();
            if (value < 0) { throw new EOFException(); }
            return value;
        }
        static String readHeader(InputStream in) throws Exception {
            ByteArrayOutputStream header = new ByteArrayOutputStream();
            int suffix = 0;
            while (suffix != 4) {
                int value = octet(in);
                if (header.size() == 16 * 1024) { throw new AssertionError("unbounded request header"); }
                header.write(value);
                int expected = suffix % 2 == 0 ? 13 : 10;
                suffix = value == expected ? suffix + 1 : value == 13 ? 1 : 0;
            }
            return new String(header.toByteArray(), StandardCharsets.US_ASCII);
        }
        @Override public void close() throws Exception {
            server.close();
            if (socket != null) { socket.close(); }
            acceptor.join(1_000);
        }
    }
}
