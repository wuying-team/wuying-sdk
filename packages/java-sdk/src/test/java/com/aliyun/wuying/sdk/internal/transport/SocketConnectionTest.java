package com.aliyun.wuying.sdk.internal.transport;
import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.model.BusinessException;
import mockwebserver3.*;
import okhttp3.*;
import okhttp3.tls.*;
import org.junit.jupiter.api.Test;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import static org.junit.jupiter.api.Assertions.*;
class SocketConnectionTest {
    static final class Memory extends Socket {
        final ByteArrayInputStream input; final ByteArrayOutputStream output = new ByteArrayOutputStream();
        Memory(byte[] bytes) { input = new ByteArrayInputStream(bytes); }
        @Override public InputStream getInputStream() { return input; }
        @Override public OutputStream getOutputStream() { return output; }
        @Override public void close() { }
    }
    static byte[] bytes(int... bytes) { byte[] b = new byte[bytes.length]; for (int i = 0; i < b.length; i++) { b[i] = (byte) bytes[i]; } return b; }
    static byte[] combine(byte[]... parts) throws IOException { ByteArrayOutputStream b = new ByteArrayOutputStream(); for (byte[] part : parts) { b.write(part); } return b.toByteArray(); }
    private static void rejects(String code, int limit, int... bytes) throws Exception { SocketConnection c = new SocketConnection(new Memory(bytes(bytes)),limit); assertEquals(code,assertThrows(BusinessException.class,c::read).getCode()); }
    @Test void rejectsDeclaredHugeFrameBeforeReadingPayload() throws Exception {
        rejects("DATA_TOO_LARGE",32,0x81,127,0,0,0,1,0,0,0,0);
        rejects("DATA_TOO_LARGE",127,0x81,126,0,128);
    }
    @Test void aggregateLimitAppliesAcrossFragmentsBeforeReadingNextPayload() throws Exception { rejects("DATA_TOO_LARGE",4,0x01,3,65,66,67,0x80,2); }
    @Test void continuationUtf8MaySplitAndPingIsAnsweredWithMaskedPong() throws Exception {
        Memory socket = new Memory(bytes(0x01,1,0xe4,0x89,1,65,0x80,2,0xb8,0xad)); SocketConnection c = new SocketConnection(socket,3);
        assertEquals("中",new String(c.read(),StandardCharsets.UTF_8)); byte[] pong = socket.output.toByteArray(); assertEquals(0x8a,pong[0]&255); assertEquals(0x81,pong[1]&255); assertEquals(65,(pong[6]^pong[2])&255);
    }
    @Test void rejectsNoncanonicalLengthsRsvMaskBinaryAndInvalidControl() throws Exception {
        rejects("PROTOCOL_ERROR",1024,0x81,126,0,1); rejects("PROTOCOL_ERROR",1024,0x81,127,0,0,0,0,0,0,0,127);
        rejects("PROTOCOL_ERROR",1024,0x81,127,128,0,0,0,0,0,0,0); rejects("PROTOCOL_ERROR",32,0xc1,0);
        rejects("PROTOCOL_ERROR",32,0x81,128); rejects("PROTOCOL_ERROR",32,0x82,0); rejects("PROTOCOL_ERROR",32,0x80,0);
        rejects("PROTOCOL_ERROR",32,0x09,0); rejects("PROTOCOL_ERROR",1024,0x89,126,0,126); rejects("PROTOCOL_ERROR",32,0x8b,0);
    }
    @Test void rejectsInvalidUtf8AndCloseCodes() throws Exception {
        rejects("PROTOCOL_ERROR",32,0x81,2,0xc0,0x80); rejects("PROTOCOL_ERROR",32,0x88,1,0);
        rejects("PROTOCOL_ERROR",32,0x88,2,3,237); rejects("PROTOCOL_ERROR",32,0x88,3,3,232,0xff);
    }
    @Test void sendsMaskedPayloadAndClosesIdempotently() throws Exception {
        Memory socket = new Memory(new byte[0]); SocketConnection c = new SocketConnection(socket,1024); c.send("hello".getBytes(StandardCharsets.UTF_8));
        byte[] frame = socket.output.toByteArray(); assertEquals(0x81,frame[0]&255); assertEquals(0x85,frame[1]&255); byte[] payload = new byte[5]; for (int i = 0; i < 5; i++) { payload[i] = (byte)(frame[6+i]^frame[2+i%4]); } assertEquals("hello",new String(payload,StandardCharsets.UTF_8)); c.close(); c.close(); assertThrows(EOFException.class,() -> c.send(new byte[0]));
    }
    @Test void ordinaryEntryRemainsWssOnlyAndBearerEntryRejectsNonlocalPlaintextAndUnsafeUris() {
        assertEquals("INVALID_ARGUMENT", assertThrows(BusinessException.class, () ->
                SocketConnection.connect(URI.create("ws://127.0.0.1:9/ws"), 32, CallContext.defaults())).getCode());
        for (String uri : new String[] {"ws://example.com/ws", "wss://user@example.com/ws", "wss://example.com/ws?token=value",
                "wss://example.com/ws#fragment", "ws://127.0.0.1:0/ws"}) {
            assertEquals("INVALID_ARGUMENT", assertThrows(BusinessException.class, () ->
                    SocketConnection.connectWithBearer(URI.create(uri), 32, CallContext.defaults(), "token")).getCode());
        }
        assertEquals("INVALID_ARGUMENT", assertThrows(BusinessException.class, () ->
                SocketConnection.connectWithBearer(URI.create("ws://127.0.0.1:9/ws"), 32, CallContext.defaults(), "token\r\nX-Injected: yes")).getCode());
    }
    @Test void heartbeatIsMaskedAndRequiresPongBeforeNextPing() throws Exception {
        Memory socket = new Memory(bytes(0x8a, 0, 0x81, 1, 65));
        SocketConnection c = new SocketConnection(socket, 32);
        c.ping();
        assertEquals(0x89, socket.output.toByteArray()[0] & 255);
        assertEquals(0x80, socket.output.toByteArray()[1] & 255);
        assertThrows(IOException.class, c::ping);
        assertEquals("A", new String(c.read(), StandardCharsets.UTF_8));
        assertDoesNotThrow(c::ping);
    }
    @Test void scopedTlsTrustStillVerifiesHostnameAndDefaultTrustRejectsCertificate() throws Exception {
        HeldCertificate cert = new HeldCertificate.Builder().addSubjectAlternativeName("localhost").build(); HandshakeCertificates serverTrust = new HandshakeCertificates.Builder().heldCertificate(cert).build(); HandshakeCertificates trusted = new HandshakeCertificates.Builder().addTrustedCertificate(cert.certificate()).build();
        try (MockWebServer server = new MockWebServer()) {
            server.setProtocols(Collections.singletonList(Protocol.HTTP_1_1)); server.useHttps(serverTrust.sslSocketFactory()); server.start();
            server.enqueue(new MockResponse.Builder().webSocketUpgrade(new WebSocketListener() { @Override public void onOpen(WebSocket socket, Response response) { socket.send("hello"); } }).build());
            URI uri = URI.create("wss://localhost:"+server.getPort()+"/agmsg/v1/ws");
            try (SocketConnection c = SocketConnection.connect(uri,32,CallContext.defaults(),trusted.sslSocketFactory())) { assertEquals("hello",new String(c.read(),StandardCharsets.UTF_8)); }
            assertEquals("LOCAL_OFFLINE",assertThrows(BusinessException.class,() -> SocketConnection.connect(uri,32,CallContext.defaults())).getCode());
            assertEquals("LOCAL_OFFLINE",assertThrows(BusinessException.class,() -> SocketConnection.connectWithBearer(uri,32,CallContext.defaults(), "test-token")).getCode());
            assertEquals("LOCAL_OFFLINE",assertThrows(BusinessException.class,() -> SocketConnection.connect(URI.create("wss://127.0.0.1:"+server.getPort()),32,CallContext.defaults(),trusted.sslSocketFactory())).getCode());
        }
    }
}
