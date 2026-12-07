package com.aliyun.wuying.sdk.internal.transport;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.model.BusinessException;
import java.io.*;
import java.net.*;
import java.nio.*;
import java.nio.charset.*;
import java.security.*;
import java.util.*;
import javax.net.ssl.*;

/** Bounded RFC6455 text-only connection. No compression, redirects or cookies. */
public final class SocketConnection implements AutoCloseable {
    private final Socket socket;
    private final InputStream in;
    private final OutputStream out;
    private final int maximum;
    private final SecureRandom random = new SecureRandom();
    private volatile boolean closed;
    private volatile boolean awaitingPong;
    SocketConnection(Socket socket, int maximum) throws IOException { this.socket = socket; this.maximum = maximum; in = socket.getInputStream(); out = socket.getOutputStream(); }
    public static SocketConnection connect(URI uri, int maximum, CallContext ctx) {
        return connect(uri, maximum, ctx, (SSLSocketFactory) SSLSocketFactory.getDefault());
    }
    /**
     * Explicit administrator upgrade: bearer only in the header, WSS or local test/private WS.
     * Ordinary connections continue to require WSS and never send a credential header.
     */
    public static SocketConnection connectWithBearer(URI uri, int maximum, CallContext ctx, String bearerToken) {
        if (bearerToken == null || bearerToken.isEmpty() || bearerToken.length() > 8192) { throw failure("INVALID_ARGUMENT"); }
        for (int i = 0; i < bearerToken.length(); i++) {
            if (bearerToken.charAt(i) < 0x21 || bearerToken.charAt(i) > 0x7e) { throw failure("INVALID_ARGUMENT"); }
        }
        return connect(uri, maximum, ctx, (SSLSocketFactory) SSLSocketFactory.getDefault(), bearerToken);
    }
    // Trust customization is internal/test-only; production always uses the JVM trust store.
    static SocketConnection connect(URI uri, int maximum, CallContext ctx, SSLSocketFactory factory) {
        return connect(uri, maximum, ctx, factory, null);
    }
    private static SocketConnection connect(URI uri, int maximum, CallContext ctx, SSLSocketFactory factory, String bearerToken) {
        boolean tls = uri != null && "wss".equalsIgnoreCase(uri.getScheme());
        boolean localPlaintext = uri != null && bearerToken != null && "ws".equalsIgnoreCase(uri.getScheme())
                && ("127.0.0.1".equals(uri.getHost()) || "localhost".equalsIgnoreCase(uri.getHost()));
        if (uri == null || (!tls && !localPlaintext) || uri.getHost() == null || uri.getUserInfo() != null
                || uri.getRawQuery() != null || uri.getFragment() != null || maximum < 1 || ctx == null
                || uri.getPort() == 0 || uri.getPort() > 65535) { throw failure("INVALID_ARGUMENT"); }
        ctx.check(false); Socket plain = new Socket();
        java.util.concurrent.ScheduledExecutorService deadline = java.util.concurrent.Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "wuying-dial-deadline"); t.setDaemon(true); return t;
        });
        deadline.schedule(() -> { try { plain.close(); } catch (IOException ignored) { } }, ctx.remainingNanos(), java.util.concurrent.TimeUnit.NANOSECONDS);
        try (AutoCloseable cancelled = ctx.onCancel(() -> { try { plain.close(); } catch (IOException ignored) { } })) {
            int timeout = (int) Math.min(Integer.MAX_VALUE, Math.max(1, java.util.concurrent.TimeUnit.NANOSECONDS.toMillis(ctx.remainingNanos())));
            int port = uri.getPort() == -1 ? (tls ? 443 : 80) : uri.getPort();
            InetSocketAddress address = localPlaintext && "localhost".equalsIgnoreCase(uri.getHost())
                    ? new InetSocketAddress(InetAddress.getLoopbackAddress(), port) : new InetSocketAddress(uri.getHost(), port);
            plain.connect(address, timeout);
            Socket connected = plain;
            if (tls) {
                SSLSocket secure = (SSLSocket) factory.createSocket(plain, uri.getHost(), port, true);
                SSLParameters p = secure.getSSLParameters(); p.setEndpointIdentificationAlgorithm("HTTPS"); secure.setSSLParameters(p);
                List<String> protocols = new ArrayList<>(); for (String v : secure.getEnabledProtocols()) { if (v.equals("TLSv1.2") || v.equals("TLSv1.3")) { protocols.add(v); } }
                secure.setEnabledProtocols(protocols.toArray(new String[0])); secure.setSoTimeout(timeout); secure.startHandshake();
                connected = secure;
            }
            connected.setSoTimeout(timeout);
            SocketConnection c = new SocketConnection(connected, maximum); c.handshake(uri, bearerToken); ctx.check(false); connected.setSoTimeout(0); return c;
        } catch (Exception e) {
            try { plain.close(); } catch (IOException ignored) { }
            ctx.check(false);
            if (e instanceof BusinessException) { throw (BusinessException) e; }
            if (e instanceof UpgradeRejectedException) {
                if (bearerToken != null) { throw (UpgradeRejectedException) e; }
                throw failure("PROTOCOL_ERROR");
            }
            throw failure("LOCAL_OFFLINE");
        } finally { deadline.shutdownNow(); }
    }
    /** Status only: remote bodies, locations and credentials never escape the handshake. */
    public static final class UpgradeRejectedException extends RuntimeException {
        private static final long serialVersionUID = 1L;
        private final int statusCode;
        private UpgradeRejectedException(int statusCode) { super("websocket upgrade rejected"); this.statusCode = statusCode; }
        public int statusCode() { return statusCode; }
    }
    /** Raised after replying to the peer Close and releasing the underlying socket. */
    public static final class PeerClosedException extends EOFException {
        private static final long serialVersionUID = 1L;
        private final int closeCode;
        private PeerClosedException(int closeCode) { super("websocket closed by peer"); this.closeCode = closeCode; }
        public int closeCode() { return closeCode; }
    }
    private void handshake(URI uri, String bearerToken) throws Exception {
        byte[] nonce = new byte[16]; random.nextBytes(nonce); String key = Base64.getEncoder().encodeToString(nonce);
        String path = uri.getRawPath() == null || uri.getRawPath().isEmpty() ? "/" : uri.getRawPath();
        String request = "GET " + path + " HTTP/1.1\r\nHost: " + uri.getRawAuthority() + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: " + key + "\r\nSec-WebSocket-Version: 13\r\nUser-Agent: wuying-sdk-java/0.1.0\r\n"
                + (bearerToken == null ? "" : "Authorization: Bearer " + bearerToken + "\r\n") + "\r\n";
        out.write(request.getBytes(StandardCharsets.US_ASCII)); out.flush();
        ByteArrayOutputStream header = new ByteArrayOutputStream(); int suffix = 0;
        while (suffix != 4) {
            int b = in.read(); if (b == -1 || header.size() == 16384) { throw failure("PROTOCOL_ERROR"); }
            header.write(b); int expected = suffix % 2 == 0 ? 13 : 10; suffix = b == expected ? suffix + 1 : (b == 13 ? 1 : 0);
        }
        String[] lines = new String(header.toByteArray(), StandardCharsets.US_ASCII).split("\r\n");
        if (!lines[0].matches("HTTP/1\\.1 [0-9]{3}(?: .*)?")) { throw failure("PROTOCOL_ERROR"); }
        int status = Integer.parseInt(lines[0].substring(9, 12));
        if (status != 101) { throw new UpgradeRejectedException(status); }
        Map<String,String> h = new HashMap<>();
        for (int i = 1; i < lines.length; i++) {
            int colon = lines[i].indexOf(':'); if (colon < 1) { throw failure("PROTOCOL_ERROR"); }
            String name = lines[i].substring(0, colon).toLowerCase(Locale.ROOT), value = lines[i].substring(colon + 1).trim();
            if (h.put(name, value) != null) { throw failure("PROTOCOL_ERROR"); }
        }
        String accept = Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1").digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").getBytes(StandardCharsets.US_ASCII)));
        if (!accept.equals(h.get("sec-websocket-accept")) || !"websocket".equalsIgnoreCase(h.get("upgrade"))
                || !tokens(h.get("connection")).contains("upgrade") || h.containsKey("sec-websocket-extensions") || h.containsKey("sec-websocket-protocol")) { throw failure("PROTOCOL_ERROR"); }
    }
    private static List<String> tokens(String value) { return value == null ? Collections.emptyList() : Arrays.asList(value.toLowerCase(Locale.ROOT).split("\\s*,\\s*")); }
    public byte[] read() throws IOException {
        ByteArrayOutputStream message = new ByteArrayOutputStream(); boolean fragmented = false;
        while (!closed) {
            int first = octet(), second = octet(); boolean fin = (first & 128) != 0; int opcode = first & 15;
            if ((first & 112) != 0 || (second & 128) != 0) { throw failure("PROTOCOL_ERROR"); }
            long length = second & 127;
            if (length == 126) { length = ((long) octet() << 8) | octet(); if (length < 126) { throw failure("PROTOCOL_ERROR"); } }
            else if (length == 127) {
                length = 0; for (int i = 0; i < 8; i++) { int b = octet(); if (i == 0 && (b & 128) != 0) { throw failure("PROTOCOL_ERROR"); } length = (length << 8) | b; }
                if (length < 65536) { throw failure("PROTOCOL_ERROR"); }
            }
            boolean control = (opcode & 8) != 0;
            if (control && (!fin || length > 125)) { throw failure("PROTOCOL_ERROR"); }
            if (!control && (length > maximum || length + message.size() > maximum)) { throw failure("DATA_TOO_LARGE"); }
            if (!control && !((opcode == 1 && !fragmented) || (opcode == 0 && fragmented))) { throw failure("PROTOCOL_ERROR"); }
            if (control && opcode != 8 && opcode != 9 && opcode != 10) { throw failure("PROTOCOL_ERROR"); }
            byte[] payload = new byte[(int) length]; int offset = 0;
            while (offset < payload.length) { int n = in.read(payload, offset, payload.length - offset); if (n < 0) { throw new EOFException(); } offset += n; }
            if (opcode == 8) {
                if (payload.length == 1) { throw failure("PROTOCOL_ERROR"); }
                if (payload.length > 1) {
                    int code = ((payload[0] & 255) << 8) | (payload[1] & 255);
                    if (!((code >= 1000 && code <= 1014 && code != 1004 && code != 1005 && code != 1006) || code >= 3000 && code <= 4999)) { throw failure("PROTOCOL_ERROR"); }
                    utf8(Arrays.copyOfRange(payload, 2, payload.length));
                }
                int code = payload.length < 2 ? 1005 : ((payload[0] & 255) << 8) | (payload[1] & 255);
                try { write(8, payload); } catch (IOException ignored) { /* Peer may already have closed TCP. */ } finally { close(); }
                throw new PeerClosedException(code);
            }
            if (opcode == 9) { write(10, payload); continue; }
            if (opcode == 10) { awaitingPong = false; continue; }
            message.write(payload); if (fin) { byte[] result = message.toByteArray(); utf8(result); return result; } fragmented = true;
        }
        throw new EOFException();
    }
    /** One outstanding heartbeat; a missing Pong fails the next heartbeat. */
    public synchronized void ping() throws IOException {
        if (awaitingPong) { throw new IOException("websocket pong timeout"); }
        awaitingPong = true; write(9, new byte[0]);
    }
    public void send(byte[] bytes) throws IOException { if (bytes.length > maximum) { throw failure("DATA_TOO_LARGE"); } utf8(bytes); write(1, bytes); }
    private synchronized void write(int opcode, byte[] bytes) throws IOException {
        if (closed) { throw new EOFException(); } out.write(128 | opcode); int n = bytes.length;
        if (n < 126) { out.write(128 | n); }
        else if (n <= 65535) { out.write(128 | 126); out.write(n >>> 8); out.write(n & 255); }
        else { out.write(128 | 127); for (int shift = 56; shift >= 0; shift -= 8) { out.write((int) (((long) n >>> shift) & 255)); } }
        byte[] mask = new byte[4]; random.nextBytes(mask); out.write(mask);
        byte[] chunk = new byte[Math.min(8192, n)];
        for (int at = 0; at < n;) { int count = Math.min(chunk.length, n - at); for (int i = 0; i < count; i++) { chunk[i] = (byte) (bytes[at + i] ^ mask[(at + i) % 4]); } out.write(chunk, 0, count); at += count; } out.flush();
    }
    private static void utf8(byte[] value) {
        try { StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(value)); }
        catch (CharacterCodingException e) { throw failure("PROTOCOL_ERROR"); }
    }
    private int octet() throws IOException { int b = in.read(); if (b == -1) { throw new EOFException(); } return b; }
    private static BusinessException failure(String code) { return new BusinessException(code, "not_started"); }
    @Override public void close() { closed = true; try { socket.close(); } catch (IOException ignored) { } }
}
