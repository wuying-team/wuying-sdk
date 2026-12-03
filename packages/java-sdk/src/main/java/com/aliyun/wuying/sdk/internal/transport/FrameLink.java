package com.aliyun.wuying.sdk.internal.transport;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.config.SdkConfig;
import com.aliyun.wuying.sdk.internal.Await;
import com.aliyun.wuying.sdk.internal.Lifetime;
import com.aliyun.wuying.sdk.internal.auth.Authentication;
import com.aliyun.wuying.sdk.internal.protocol.*;
import com.aliyun.wuying.sdk.model.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.net.URI;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import java.util.function.*;

/** One independently reconnecting link; pending requests are never replayed on reconnect. */
public final class FrameLink implements AutoCloseable {
    public interface Dialer {
        SocketConnection connect(URI uri, int maximum, CallContext context);
    }

    public interface Listener {
        default void validateWelcome(JsonNode welcome) {}

        void connected(long generation, JsonNode welcome);

        void frame(long generation, JsonNode frame);

        void disconnected(long generation);
    }

    private static final class Pending {
        final CompletableFuture<JsonNode> result = new CompletableFuture<>();
        final AtomicBoolean sent = new AtomicBoolean();
        final AtomicBoolean written = new AtomicBoolean();
        final Set<String> expected;

        Pending(String... expected) {
            this.expected = new HashSet<>(Arrays.asList(expected));
        }
    }

    private final class Connection implements AutoCloseable {
        final long generation;
        final SocketConnection socket;
        final ConcurrentHashMap<String, Pending> pending = new ConcurrentHashMap<>();
        final ThreadPoolExecutor writer;
        final CompletableFuture<JsonNode> welcome = new CompletableFuture<>();
        final Semaphore pendingSlots = new Semaphore(128);
        final AtomicLong queuedBytes = new AtomicLong(), eventBytes = new AtomicLong();
        final AtomicBoolean stopped = new AtomicBoolean();
        volatile long lastRead = System.nanoTime();
        volatile boolean handshaken;
        final Object admission = new Object();
        String fenceSession;
        long nextFence = 1;
        boolean fenced;
        String sessionId = "", clientInstanceId = "";
        final ConcurrentHashMap<Runnable, RelayRequestDiagnostics.Trace> queuedTraces = new ConcurrentHashMap<>();

        Connection(long generation, SocketConnection socket) {
            this.generation = generation;
            this.socket = socket;
            writer =
                    new ThreadPoolExecutor(
                            1,
                            1,
                            0,
                            TimeUnit.MILLISECONDS,
                            new ArrayBlockingQueue<>(128),
                            r -> daemon(r, "writer"),
                            new ThreadPoolExecutor.AbortPolicy());
        }

        void write(JsonNode frame, Pending p) {
            write(frame, p, null);
        }

        void write(JsonNode frame, Pending p, java.util.function.Consumer<ObjectNode> freeze) {
            synchronized (admission) {
                if (relay && frame.path("type").asText().equals("request")) {
                    ObjectNode request = (ObjectNode) frame;
                    if (request.has("requestFence")) {
                        if (!fenced
                                || !request.path("requestFence")
                                        .path("sessionId")
                                        .asText()
                                        .equals(fenceSession))
                            throw new BusinessException("REQUEST_STATE_LOST", "not_started");
                    } else if (fenced) {
                        synchronized (fenceLock) {
                            if (!fenceSession.equals(fenceSessionId)
                                    || fenceSequence >= 9007199254740991L)
                                throw new BusinessException("REQUEST_STATE_LOST", "not_started");
                            request.set(
                                    "requestFence",
                                    Json.object()
                                            .put("sessionId", fenceSession)
                                            .put("sequence", ++fenceSequence));
                        }
                    }
                }
                if (freeze != null) freeze.accept((ObjectNode) frame);
                byte[] bytes = relay ? RelayCodec.encode(frame) : AgMessageCodec.encode(frame);
                RelayRequestDiagnostics.Trace trace = relay && frame.path("type").asText().equals("request") ? diagnostics.create(
                        frame.path("requestId").asText(), sessionId, clientInstanceId,
                        frame.path("issuedAt").asLong()) : null;
                final RelayRequestDiagnostics.Trace writeTrace = trace;
                if (queuedBytes.addAndGet(bytes.length) > byteBudget()) {
                    if (writeTrace != null) writeTrace.emit("not_enqueued", true);
                    queuedBytes.addAndGet(-bytes.length);
                    throw error("OVERLOADED", false);
                }
                try {
                    Runnable work = new Runnable() {
                            @Override public void run() {
                                if (writeTrace != null) synchronized (admission) { queuedTraces.remove(this); }
                                try {
                                    if (p != null && p.result.isDone()) {
                                        if (writeTrace != null) writeTrace.emit("dropped_before_write", true);
                                        return;
                                    }
                                    if (active != Connection.this || closed.get() || stopped.get()) {
                                        if (writeTrace != null) writeTrace.emit("dropped_before_write", true);
                                        if (p != null) {
                                            p.result.completeExceptionally(
                                                    error("LOCAL_OFFLINE", false));
                                        }
                                        return;
                                    }
                                    if (p != null) {
                                        p.sent.set(true);
                                    }
                                    if (writeTrace != null) writeTrace.emit("write_started", false);
                                    socket.send(bytes);
                                    if (writeTrace != null) writeTrace.emit("write_finished", false);
                                    if (p != null) {
                                        p.written.set(true);
                                        if (p.expected.isEmpty()) {
                                            p.result.complete(frame);
                                        }
                                    }
                                } catch (Exception e) {
                                    if (writeTrace != null) writeTrace.emit("write_finished", true);
                                    if (p != null) {
                                        p.result.completeExceptionally(
                                                error("OUTCOME_UNKNOWN", p.sent.get()));
                                    }
                                    Connection.this.close();
                                } finally {
                                    queuedBytes.addAndGet(-bytes.length);
                                }
                            }
                    };
                    if (writeTrace != null) queuedTraces.put(work, writeTrace);
                    try {
                        writer.execute(work);
                        if (writeTrace != null) writeTrace.emit("enqueued", false);
                    } catch (RejectedExecutionException e) {
                        queuedTraces.remove(work);
                        throw e;
                    }
                } catch (RejectedExecutionException e) {
                    if (writeTrace != null) writeTrace.emit("not_enqueued", true);
                    queuedBytes.addAndGet(-bytes.length);
                    throw error("OVERLOADED", false);
                }
            }
        }

        @Override
        public void close() {
            if (!stopped.compareAndSet(false, true)) {
                return;
            }
            socket.close();
            for (Runnable work : writer.shutdownNow()) {
                RelayRequestDiagnostics.Trace trace = queuedTraces.remove(work);
                if (trace != null) trace.emit("dropped_before_write", true);
            }
            welcome.completeExceptionally(error("LOCAL_OFFLINE", false));
            for (Pending p : pending.values()) {
                p.result.completeExceptionally(error("OUTCOME_UNKNOWN", p.sent.get()));
            }
            pending.clear();
        }
    }

    private final boolean relay;
    private final RelayRequestDiagnostics diagnostics;
    private final Function<CallContext, Authentication.Ticket> credentials;
    private final Dialer dialer;
    private final Lifetime life;
    private final Function<Authentication.Ticket, ObjectNode> hello;
    private final Listener listener;
    private final ThreadPoolExecutor events;
    private final ScheduledExecutorService timer;
    private final AtomicBoolean closed = new AtomicBoolean();
    private final AtomicLong generations = new AtomicLong();
    private final Thread reader;
    private volatile Connection active;
    private final Object fenceLock = new Object();
    private String fenceSessionId;
    private long fenceSequence;
    private volatile boolean legacyHello;

    private long byteBudget() {
        return Math.max(
                1048576L,
                2L * (relay ? RelayCodec.MAX_FRAME_BYTES : AgMessageCodec.MAX_FRAME_BYTES));
    }

    public FrameLink(
            boolean relay,
            Authentication auth,
            Lifetime life,
            Function<Authentication.Ticket, ObjectNode> hello,
            Listener listener) {
        this(relay, auth::ticket, life, hello, listener, SocketConnection::connect);
    }

    public FrameLink(
            boolean relay,
            Function<CallContext, Authentication.Ticket> credentials,
            Lifetime life,
            Function<Authentication.Ticket, ObjectNode> hello,
            Listener listener,
            Dialer dialer) {
        this(relay, credentials, life, hello, listener, dialer, null);
    }

    public FrameLink(boolean relay, Function<CallContext, Authentication.Ticket> credentials,
            Lifetime life, Function<Authentication.Ticket, ObjectNode> hello,
            Listener listener, Dialer dialer, SdkConfig config) {
        this.relay = relay;
        diagnostics = new RelayRequestDiagnostics(relay && config != null
                && config.isRelayRequestDiagnostics(), config == null ? null : config.getLogger());
        this.credentials = credentials;
        this.life = life;
        this.hello = hello;
        this.listener = listener;
        this.dialer = dialer;
        events =
                new ThreadPoolExecutor(
                        1,
                        1,
                        0,
                        TimeUnit.MILLISECONDS,
                        new ArrayBlockingQueue<>(128),
                        r -> daemon(r, "events"),
                        new ThreadPoolExecutor.AbortPolicy());
        timer = Executors.newSingleThreadScheduledExecutor(r -> daemon(r, "heartbeat"));
        reader = daemon(this::readLoop, "reader");
        life.register(this);
    }

    private Thread daemon(Runnable r, String suffix) {
        Thread t = new Thread(r, "wuying-" + (relay ? "relay-" : "agmsg-") + suffix);
        t.setDaemon(true);
        return t;
    }

    public void start() {
        life.check();
        reader.start();
        timer.scheduleAtFixedRate(
                () -> {
                    Connection c = active;
                    if (c == null || !c.handshaken) {
                        return;
                    }
                    if (System.nanoTime() - c.lastRead > TimeUnit.SECONDS.toNanos(30)) {
                        c.close();
                        return;
                    }
                    ObjectNode ping = envelope("ping");
                    if (relay) {
                        ping.put("frameId", UUID.randomUUID().toString());
                    } else {
                        ping.put("tsMs", System.currentTimeMillis());
                    }
                    try {
                        c.write(ping, null);
                    } catch (RuntimeException e) {
                        c.close();
                    }
                },
                10,
                10,
                TimeUnit.SECONDS);
    }

    public boolean current(long generation) {
        Connection c = active;
        return !closed.get()
                && !life.isClosed()
                && c != null
                && !c.stopped.get()
                && c.generation == generation
                && c.handshaken;
    }

    public boolean connected() {
        Connection c = active;
        return c != null && current(c.generation);
    }

    public long generation() {
        Connection c = active;
        return c == null ? 0 : c.generation;
    }

    private Connection ready(CallContext ctx) {
        while (true) {
            life.check(ctx);
            if (closed.get()) {
                throw error("CLIENT_CLOSED", false);
            }
            Connection c = active;
            if (c != null && !c.stopped.get() && c.handshaken) {
                return c;
            }
            java.util.concurrent.locks.LockSupport.parkNanos(
                    Math.min(ctx.remainingNanos(), TimeUnit.MILLISECONDS.toNanos(10)));
            if (Thread.currentThread().isInterrupted()) {
                throw error("CANCELLED", false);
            }
        }
    }

    public JsonNode request(CallContext ctx, ObjectNode frame, String... expected) {
        return requestOnGeneration(ctx, frame, 0, expected);
    }

    public JsonNode requestOnGeneration(
            CallContext ctx, ObjectNode frame, long expectedGeneration, String... expected) {
        return requestPrepared(ctx, frame, expectedGeneration, null, expected);
    }

    public JsonNode requestPrepared(
            CallContext ctx,
            ObjectNode frame,
            long expectedGeneration,
            java.util.function.Consumer<ObjectNode> freeze,
            String... expected) {
        if (expected.length == 0) {
            throw error("INVALID_ARGUMENT", false);
        }
        Connection c = ready(ctx);
        if (expectedGeneration != 0 && c.generation != expectedGeneration) {
            throw error("CONNECTION_LOST", false);
        }
        String type = frame.path("type").asText();
        String key =
                frame.path(
                                relay && type.equals("request")
                                        ? "requestId"
                                        : relay && type.equals("response")
                                                ? "deliveryId"
                                                : "frameId")
                        .asText();
        if (key.isEmpty()) {
            throw error("INVALID_ARGUMENT", false);
        }
        if (!c.pendingSlots.tryAcquire()) {
            throw error("OVERLOADED", false);
        }
        Pending p = new Pending(expected);
        if (c.pending.putIfAbsent(key, p) != null) {
            c.pendingSlots.release();
            throw error("CONFLICT", false);
        }
        try {
            life.check(ctx);
            if (active != c) {
                throw error("LOCAL_OFFLINE", false);
            }
            c.write(frame, p, freeze);
            return Await.get(ctx, p.result, true);
        } catch (BusinessException e) {
            if (p.sent.get() && !p.written.get()) {
                c.close();
            }
            throw e;
        } finally {
            p.result.cancel(false);
            c.pending.remove(key, p);
            c.pendingSlots.release();
        }
    }

    public void send(CallContext ctx, ObjectNode frame) {
        sendOnGeneration(ctx, frame, 0);
    }

    public void sendOnGeneration(CallContext ctx, ObjectNode frame, long expectedGeneration) {
        Connection c = ready(ctx);
        if (expectedGeneration != 0 && c.generation != expectedGeneration) {
            throw error("CONNECTION_LOST", false);
        }
        Pending p = new Pending();
        // Complete after the serialized write; send() provides a bounded write deadline too.
        c.write(frame, p);
        try {
            Await.get(ctx, p.result, true);
        } catch (BusinessException e) {
            if (p.sent.get() && !p.written.get()) {
                c.close();
            }
            throw e;
        } finally {
            p.result.cancel(false);
        }
    }

    private void readLoop() {
        long backoff = 100;
        while (!closed.get() && !life.isClosed()) {
            Connection c = null;
            try (CallContext dial = CallContext.withTimeout(Duration.ofSeconds(15));
                    AutoCloseable registered = life.register(dial::cancel)) {
                Authentication.Ticket ticket = credentials.apply(dial);
                String path = relay ? "/relay/v1/ws" : "/agmsg/v1/ws";
                SocketConnection socket =
                        dialer.connect(
                                URI.create("wss://" + ticket.gateway.getRawAuthority() + path),
                                relay ? RelayCodec.MAX_FRAME_BYTES : AgMessageCodec.MAX_FRAME_BYTES,
                                dial);
                c = new Connection(generations.incrementAndGet(), socket);
                active = c;
                ObjectNode first = hello.apply(ticket);
                c.clientInstanceId = first.path("clientInstanceId").asText();
                if (relay && legacyHello)
                    first.remove(Arrays.asList("deliveryDedupMode", "requestFenceMode"));
                c.write(first, null);
                final Connection handshake = c;
                ScheduledFuture<?> expiry =
                        timer.schedule(
                                () -> {
                                    if (!handshake.handshaken) {
                                        handshake.close();
                                    }
                                },
                                10,
                                TimeUnit.SECONDS);
                try {
                    while (!closed.get() && !life.isClosed() && active == c) {
                        byte[] bytes = c.socket.read();
                        JsonNode frame =
                                relay
                                        ? RelayCodec.decode(bytes, false)
                                        : AgMessageCodec.decode(bytes, false);
                        c.lastRead = System.nanoTime();
                        String type = frame.path(relay ? "type" : "t").asText();
                        if (!c.handshaken) {
                            if (!type.equals("welcome")) {
                                if (relay
                                        && !legacyHello
                                        && type.equals("error")
                                        && frame.path("error")
                                                .path("code")
                                                .asText()
                                                .equals("INVALID_ARGUMENT")
                                        && frame.path("error")
                                                .path("message")
                                                .asText()
                                                .matches(
                                                        "(?i)^(?:envelope-unknown-field|frame-field-unknown|unknown"
                                                            + " field)(?:\\s*:\\s*|\\s+)(?:deliveryDedupMode|requestFenceMode)(?:\\s.*)?$"))
                                    legacyHello = true;
                                throw error("PROTOCOL_ERROR", false);
                            }
                            listener.validateWelcome(frame);
                            if (relay) {
                                c.fenced =
                                        !legacyHello
                                                && frame.path("deliveryDedupMode")
                                                        .asText()
                                                        .equals("server_once_v1")
                                                && frame.path("requestFenceMode")
                                                        .asText()
                                                        .equals("session_seq_v1");
                                c.fenceSession = frame.path("sessionId").asText();
                                synchronized (fenceLock) {
                                    if (!c.fenceSession.equals(fenceSessionId)) {
                                        fenceSessionId = c.fenceSession;
                                        fenceSequence = 0;
                                    }
                                }
                            }
                            c.sessionId = frame.path("sessionId").asText();
                            c.handshaken = true;
                            c.welcome.complete(frame);
                            backoff = 100;
                            final Connection connected = c;
                            event(
                                    c,
                                    bytes.length,
                                    () -> listener.connected(connected.generation, frame));
                            continue;
                        }
                        if (type.equals("welcome")) {
                            throw error("PROTOCOL_ERROR", false);
                        }
                        if (type.equals("ping")) {
                            ObjectNode pong = envelope("pong");
                            if (relay) {
                                pong.put("frameId", frame.path("frameId").asText());
                            } else {
                                pong.set("tsMs", frame.get("tsMs"));
                            }
                            c.write(pong, null);
                            continue;
                        }
                        if (type.equals("pong")) {
                            continue;
                        }
                        String key = frame.path("frameId").asText();
                        if (key.isEmpty()) {
                            key =
                                    frame.path("type").asText().equals("response_ack")
                                            ? frame.path("deliveryId").asText()
                                            : frame.path("requestId").asText();
                        }
                        Pending p = c.pending.get(key);
                        if (p != null && type.equals("error")) {
                            String code =
                                    relay
                                            ? frame.path("error").path("code").asText()
                                            : frame.path("code").asText();
                            p.result.completeExceptionally(
                                    new BusinessException(code, "confirmed"));
                            continue;
                        }
                        if (p != null && p.expected.contains(type)) {
                            if (!p.result.complete(frame) && relay && type.equals("response")) {
                                Connection source = c;
                                event(
                                        c,
                                        bytes.length,
                                        () -> listener.frame(source.generation, frame));
                            }
                            continue;
                        }
                        if (p != null && relay && type.equals("ack")) {
                            continue;
                        }
                        final Connection source = c;
                        event(c, bytes.length, () -> listener.frame(source.generation, frame));
                    }
                } finally {
                    expiry.cancel(false);
                }
            } catch (Exception ignored) {
                /* Emit only fixed link state, never raw TLS/wire exceptions. */
            } finally {
                if (c != null) {
                    if (active == c) {
                        active = null;
                    }
                    c.close();
                    final long generation = c.generation;
                    try {
                        events.execute(
                                () -> {
                                    if (!closed.get() && !life.isClosed()) {
                                        listener.disconnected(generation);
                                    }
                                });
                    } catch (RejectedExecutionException ignored) {
                    }
                }
            }
            if (!closed.get() && !life.isClosed()) {
                java.util.concurrent.locks.LockSupport.parkNanos(
                        TimeUnit.MILLISECONDS.toNanos(
                                backoff
                                        + java.util.concurrent.ThreadLocalRandom.current()
                                                .nextLong(100)));
                backoff = Math.min(30000, backoff * 2);
            }
        }
    }

    private void event(Connection c, int bytes, Runnable callback) {
        if (c.eventBytes.addAndGet(bytes) > byteBudget()) {
            c.eventBytes.addAndGet(-bytes);
            c.close();
            return;
        }
        try {
            events.execute(
                    () -> {
                        try {
                            if (current(c.generation)) {
                                try {
                                    callback.run();
                                } catch (RuntimeException e) {
                                    c.close();
                                }
                            }
                        } finally {
                            c.eventBytes.addAndGet(-bytes);
                        }
                    });
        } catch (RejectedExecutionException e) {
            c.eventBytes.addAndGet(-bytes);
            c.close();
        }
    }

    public ObjectNode envelope(String type) {
        ObjectNode frame = Json.object();
        if (relay) {
            frame.put("version", 1).put("type", type).putNull("data");
        } else {
            frame.put("t", type);
        }
        return frame;
    }

    private static BusinessException error(String code, boolean sent) {
        return new BusinessException(code, sent ? "unknown" : "not_started");
    }

    @Override
    public void close() {
        if (closed.compareAndSet(false, true)) {
            Connection c = active;
            active = null;
            if (c != null) {
                c.close();
            }
            timer.shutdownNow();
            diagnostics.close();
            events.shutdownNow();
            reader.interrupt();
        }
    }
}
