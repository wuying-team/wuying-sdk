package com.aliyun.wuying.sdk.internal.admin;

import com.aliyun.wuying.sdk.CallContext;
import java.util.Optional;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentSkipListMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;

/**
 * Single-group delivery actor. All sequence decisions run on one dedicated thread per subscription,
 * so one blocked or failing handler cannot stall another group.
 */
final class SubscriptionRunner {

    // The IM administrator backfill HTTP contract caps every page at 100.
    private static final int BACKFILL_PAGE_LIMIT = 100;

    private final AdminTransport transport;
    private final AdminTokenProvider tokenProvider;
    private final GroupCursorStore cursorStore;
    private final CursorKey cursorKey;
    private final String targetUserId;
    private final String groupId;
    private final DurableMessageHandler handler;
    private final GroupSubscriptionListener listener;
    private final Consumer<GroupSubscription> onTerminal;
    private final GroupSubscription subscription;
    private final ExecutorService executor;
    private final int maxPendingMessages;
    private final long maxPendingBytes;
    private final AtomicBoolean stopIntent = new AtomicBoolean();
    private final AtomicBoolean watermarkTaskQueued = new AtomicBoolean();
    private volatile long pendingBytes;
    private final ConcurrentSkipListMap<Long, DurableMessage> pending =
            new ConcurrentSkipListMap<Long, DurableMessage>();

    private volatile GroupSubscriptionState state = GroupSubscriptionState.STARTING;
    private volatile long committedSeq;
    private volatile DurableMessage lastCommittedMessage;
    private volatile SubscriptionPause pause;
    private volatile SubscriptionStopReason stopReason;
    private volatile String stopDetail = "";
    private volatile SubscriptionStream stream;
    private volatile int generation;

    private boolean acked;
    private long initialLiveFromSeq;
    private boolean reconnectRequired;
    private boolean startedNotified;
    private int disconnectsWithoutProgress;

    SubscriptionRunner(
            AdminTransport transport,
            AdminTokenProvider tokenProvider,
            GroupCursorStore cursorStore,
            CursorKey cursorKey,
            String targetUserId,
            String groupId,
            DurableMessageHandler handler,
            GroupSubscriptionListener listener,
            Consumer<GroupSubscription> onTerminal,
            int eventQueueCapacity,
            int maxPendingMessages,
            long maxPendingBytes) {
        if (eventQueueCapacity < 1 || maxPendingMessages < 1 || maxPendingBytes < 1) {
            throw new IllegalArgumentException("subscription limits must be >= 1");
        }
        this.transport = transport;
        this.tokenProvider = tokenProvider;
        this.cursorStore = cursorStore;
        this.cursorKey = cursorKey;
        this.targetUserId = targetUserId;
        this.groupId = groupId;
        this.handler = handler;
        this.listener = listener;
        this.onTerminal = onTerminal;
        this.maxPendingMessages = maxPendingMessages;
        this.maxPendingBytes = maxPendingBytes;
        this.subscription = new GroupSubscription(this, targetUserId, groupId);
        this.executor = new ThreadPoolExecutor(
                1,
                1,
                0L,
                TimeUnit.MILLISECONDS,
                new ArrayBlockingQueue<Runnable>(eventQueueCapacity),
                task -> {
                    Thread thread = new Thread(task, "wuying-admin-im-sub-" + groupId);
                    thread.setDaemon(true);
                    return thread;
                },
                new ThreadPoolExecutor.AbortPolicy());
    }

    GroupSubscription subscription() {
        return subscription;
    }

    String groupId() {
        return groupId;
    }

    void start(CallContext setupContext) {
        try {
            committedSeq = loadCursor();
            openInitialSubscription(setupContext);
        } catch (RuntimeException failure) {
            requestStop(SubscriptionStopReason.TRANSPORT_ERROR, "subscription setup failed");
            throw failure;
        }
    }

    void resume() {
        GroupSubscriptionState current = state;
        if (stopIntent.get() || current == GroupSubscriptionState.STOPPED) {
            throw new AdminSdkException(
                    AdminSdkException.ErrorCode.SUBSCRIPTION_STOPPED,
                    "subscription is stopped");
        }
        if (current != GroupSubscriptionState.PAUSED) {
            throw new AdminSdkException(
                    AdminSdkException.ErrorCode.SUBSCRIPTION_NOT_PAUSED,
                    "subscription is not paused");
        }
        post(this::doResume, "resume request");
    }

    void requestStop(SubscriptionStopReason reason, String detail) {
        requestStop(reason, detail, 0);
    }

    private void requestStop(SubscriptionStopReason reason, String detail, int adapterGeneration) {
        SubscriptionStream old;
        synchronized (this) {
            if ((adapterGeneration != 0 && adapterGeneration != generation)
                    || !stopIntent.compareAndSet(false, true)) {
                return;
            }
            old = stream;
            stream = null;
        }
        // Reclaim the transport even when an application handler is blocking the actor.
        closeQuietly(old);
        try {
            executor.execute(() -> doStop(reason, detail));
        } catch (RejectedExecutionException ignored) {
            doStop(reason, detail);
        }
    }

    GroupSubscriptionState state() {
        return state;
    }

    long lastCommittedSeq() {
        return committedSeq;
    }

    Optional<SubscriptionPause> pause() {
        return Optional.ofNullable(pause);
    }

    Optional<SubscriptionStopReason> stopReason() {
        return Optional.ofNullable(stopReason);
    }

    String stopDetail() {
        return stopDetail;
    }

    private void openInitialSubscription(CallContext setupContext) {
        AdminImClient.checkContext(setupContext);
        AdminToken token = obtainToken();
        AdminImClient.checkContext(setupContext);
        ensureRunning();
        int adapterGeneration = nextGeneration();
        SubscriptionStream opened;
        try {
            opened = transport.openSubscription(
                    token,
                    new SubscriptionOpenRequest(targetUserId, groupId, committedSeq),
                    new TransportAdapter(adapterGeneration));
        } catch (AdminSdkException failure) {
            throw failure;
        } catch (RuntimeException failure) {
            throw new AdminSdkException(
                    AdminSdkException.ErrorCode.TRANSPORT_ERROR,
                    "opening the subscription failed",
                    true,
                    failure);
        }
        if (opened == null) {
            throw protocol("openSubscription returned null");
        }
        synchronized (this) {
            if (stopIntent.get() || state == GroupSubscriptionState.STOPPED) {
                closeQuietly(opened);
                throw new AdminSdkException(
                        AdminSdkException.ErrorCode.SUBSCRIPTION_STOPPED,
                        "subscription was stopped during setup");
            }
            if (adapterGeneration != generation) {
                closeQuietly(opened);
                return;
            }
            stream = opened;
        }
    }

    private long loadCursor() {
        try {
            Optional<Long> loaded = cursorStore.load(cursorKey);
            long value = loaded == null ? 0L : loaded.orElse(0L);
            if (value < 0) {
                throw new AdminSdkException(
                        AdminSdkException.ErrorCode.CURSOR_LOAD_FAILED,
                        "cursor store returned a negative sequence");
            }
            return value;
        } catch (AdminSdkException failure) {
            throw failure;
        } catch (Exception failure) {
            throw new AdminSdkException(
                    AdminSdkException.ErrorCode.CURSOR_LOAD_FAILED,
                    "loading the group cursor failed",
                    false,
                    failure);
        }
    }

    private void post(Runnable action, String eventDescription) {
        if (stopIntent.get()) {
            return;
        }
        try {
            executor.execute(() -> {
                if (stopIntent.get() || state == GroupSubscriptionState.STOPPED) {
                    return;
                }
                try {
                    action.run();
                } catch (RuntimeException failure) {
                    if (stopIntent.compareAndSet(false, true)) {
                        doStop(
                                SubscriptionStopReason.PROTOCOL_ERROR,
                                "internal subscription failure: " + failure.getMessage());
                    }
                }
            });
        } catch (RejectedExecutionException rejected) {
            if (!stopIntent.get()) {
                requestStop(
                        SubscriptionStopReason.LOCAL_OVERFLOW,
                        "bounded event queue exhausted while receiving " + eventDescription);
            }
        }
    }

    private void handleAck(int adapterGeneration, SubscriptionAck ack) {
        if (isStale(adapterGeneration)) {
            return;
        }
        if (ack == null) {
            stopWithProtocolError("subscription ack was null");
            return;
        }
        if (acked) {
            return;
        }
        acked = true;
        initialLiveFromSeq = ack.liveFromSeq();
        if (!startedNotified) {
            startedNotified = true;
            notifyStarted();
        }
        if (state == GroupSubscriptionState.STARTING
                || state == GroupSubscriptionState.RECONNECTING) {
            setState(GroupSubscriptionState.BACKFILLING);
        }
        reconcile();
    }

    private void handleMessage(int adapterGeneration, DurableMessage message) {
        if (isStale(adapterGeneration)) {
            return;
        }
        if (message == null) {
            stopWithProtocolError("subscription delivered a null message");
            return;
        }
        if (!groupId.equals(message.groupId())) {
            stopWithProtocolError("subscription delivered a message for another group");
            return;
        }
        if (message.seq() == committedSeq) {
            DurableMessage committed = lastCommittedMessage;
            if (committed != null && !sameMessage(committed, message)) {
                stopWithProtocolError(
                        "committed seq " + message.seq()
                                + " was delivered with a different messageId or payload");
            }
            return;
        }
        if (message.seq() < committedSeq) {
            return;
        }
        if (!bufferMessage(message)) {
            return;
        }
        if (acked) {
            reconcile();
        }
    }

    private void handlePersistedWatermark(int adapterGeneration, long persistedSeq) {
        if (isStale(adapterGeneration) || !acked || state == GroupSubscriptionState.PAUSED
                || persistedSeq <= committedSeq) {
            return;
        }
        setState(GroupSubscriptionState.BACKFILLING);
        if (backfillThrough(persistedSeq)) {
            reconcile();
        }
    }

    private void handleDisconnected(int adapterGeneration, Throwable cause) {
        SubscriptionStream old;
        synchronized (this) {
            if (isStale(adapterGeneration)) {
                return;
            }
            // Fence late callbacks and an initial open that has not yet returned its stream.
            ++generation;
            old = stream;
            stream = null;
        }
        closeQuietly(old);
        acked = false;
        initialLiveFromSeq = 0;
        reconnectRequired = true;
        if (state == GroupSubscriptionState.PAUSED
                || state == GroupSubscriptionState.STOPPED
                || stopIntent.get()) {
            return;
        }
        if (cause instanceof AdminSdkException) {
            AdminSdkException failure = (AdminSdkException) cause;
            if (failure.code() == AdminSdkException.ErrorCode.PROTOCOL_VIOLATION) {
                requestStop(SubscriptionStopReason.PROTOCOL_ERROR, failure.getMessage());
                return;
            }
            if (!failure.retryable()) {
                pause(SubscriptionPauseReason.TRANSPORT_ERROR,
                        "subscription disconnected: " + failure.getMessage(), expectedSeq());
                return;
            }
        }
        if (++disconnectsWithoutProgress >= 2) {
            pause(SubscriptionPauseReason.TRANSPORT_ERROR,
                    "subscription disconnected repeatedly without committed message progress",
                    expectedSeq());
            return;
        }
        setState(GroupSubscriptionState.RECONNECTING);
        String detail = cause == null
                ? "transport disconnected"
                : "transport disconnected: " + cause.getMessage();
        reconnect(detail);
    }

    private void reconcile() {
        if (!acked || isStale()) {
            return;
        }
        while (!isStale() && state != GroupSubscriptionState.PAUSED) {
            deliverContiguous();
            if (isStale() || state == GroupSubscriptionState.PAUSED) {
                return;
            }
            long target = backfillTarget();
            if (target <= committedSeq) {
                setState(GroupSubscriptionState.ACTIVE);
                return;
            }
            setState(GroupSubscriptionState.BACKFILLING);
            if (!backfillThrough(target)) {
                return;
            }
        }
    }

    private long backfillTarget() {
        long target = 0;
        if (initialLiveFromSeq > 0) {
            long initialBoundary = initialLiveFromSeq - 1;
            if (initialBoundary > committedSeq) {
                target = initialBoundary;
            }
        }
        Long firstPending = pending.ceilingKey(1L);
        if (firstPending != null && firstPending > committedSeq + 1) {
            target = Math.max(target, firstPending - 1);
        }
        return target;
    }

    private boolean backfillThrough(long throughSeq) {
        long fetchAfter = committedSeq;
        while (fetchAfter < throughSeq) {
            if (isStale() || state == GroupSubscriptionState.PAUSED) {
                return false;
            }
            int tokenGeneration = generation;
            AdminToken token;
            try {
                token = obtainToken();
            } catch (AdminSdkException failure) {
                pause(
                        SubscriptionPauseReason.TRANSPORT_ERROR,
                        "token unavailable during backfill: " + failure.getMessage(),
                        expectedSeq());
                return false;
            }

            if (isStale(tokenGeneration)) { return false; }
            BackfillPage page;
            try {
                page = transport.backfill(
                        token,
                        new BackfillRequest(
                                targetUserId,
                                groupId,
                                fetchAfter,
                                throughSeq,
                                BACKFILL_PAGE_LIMIT));
            } catch (AdminSdkException failure) {
                handleBackfillFailure(failure);
                return false;
            } catch (RuntimeException failure) {
                pause(
                        SubscriptionPauseReason.TRANSPORT_ERROR,
                        "backfill failed: " + failure.getMessage(),
                        expectedSeq());
                return false;
            }

            if (page == null) {
                stopWithProtocolError("backfill returned null");
                return false;
            }
            if (!groupId.equals(page.groupId())) {
                stopWithProtocolError("backfill returned a different group");
                return false;
            }
            for (DurableMessage message : page.messages()) {
                if (isStale()) {
                    return false;
                }
                if (!groupId.equals(message.groupId())) {
                    stopWithProtocolError("backfill message belongs to another group");
                    return false;
                }
                if (message.seq() > throughSeq) {
                    stopWithProtocolError("backfill exceeded its requested upper bound");
                    return false;
                }
                if (message.seq() == committedSeq) {
                    DurableMessage committed = lastCommittedMessage;
                    if (committed != null && !sameMessage(committed, message)) {
                        stopWithProtocolError(
                                "committed seq " + message.seq()
                                        + " was backfilled with a different messageId or payload");
                        return false;
                    }
                    continue;
                }
                if (message.seq() < committedSeq) {
                    continue;
                }
                if (!bufferMessage(message)) {
                    return false;
                }
            }

            deliverContiguous();
            if (isStale() || state == GroupSubscriptionState.PAUSED) {
                return false;
            }

            long nextAfter = page.nextAfterSeq();
            if (nextAfter <= fetchAfter) {
                if (page.messages().isEmpty() && !page.more()) {
                    pause(
                            SubscriptionPauseReason.GAP_UNRESOLVED,
                            "no durable message is available for the missing sequence",
                            expectedSeq());
                    return false;
                }
                stopWithProtocolError("backfill page did not advance its cursor");
                return false;
            }
            if (nextAfter > throughSeq) {
                stopWithProtocolError("backfill cursor exceeded the requested upper bound");
                return false;
            }
            fetchAfter = nextAfter;

            if (!page.more()) {
                if (committedSeq < throughSeq) {
                    pause(
                            SubscriptionPauseReason.GAP_UNRESOLVED,
                            "backfill was exhausted before the gap was filled",
                            expectedSeq());
                    return false;
                }
                return true;
            }
        }
        if (committedSeq < throughSeq) {
            pause(
                    SubscriptionPauseReason.GAP_UNRESOLVED,
                    "backfill reached its bound without filling the gap",
                    expectedSeq());
            return false;
        }
        return true;
    }

    private void deliverContiguous() {
        while (!isStale() && state != GroupSubscriptionState.PAUSED) {
            DurableMessage next = pending.get(committedSeq + 1);
            if (next == null) {
                return;
            }
            try {
                handler.onDurableMessage(next);
            } catch (Exception failure) {
                pause(
                        SubscriptionPauseReason.HANDLER_FAILURE,
                        "handler failed: " + failure.getMessage(),
                        next.seq());
                return;
            }
            if (isStale() || state == GroupSubscriptionState.PAUSED) {
                return;
            }
            try {
                cursorStore.save(cursorKey, next.seq());
            } catch (Exception failure) {
                pause(
                        SubscriptionPauseReason.CURSOR_STORE_FAILURE,
                        "saving the group cursor failed: " + failure.getMessage(),
                        next.seq());
                return;
            }
            committedSeq = next.seq();
            disconnectsWithoutProgress = 0;
            lastCommittedMessage = next;
            pending.remove(next.seq());
            pendingBytes = Math.max(0L, pendingBytes - next.payload().size());
            notifyMessageCommitted(next);
        }
    }

    /**
     * Bounded out-of-order buffer. Re-delivery of the same seq is accepted only when its identity
     * and payload are unchanged; otherwise the group is stopped as a protocol violation.
     */
    private boolean bufferMessage(DurableMessage message) {
        DurableMessage existing = pending.get(message.seq());
        if (existing != null) {
            if (!sameMessage(existing, message)) {
                stopWithProtocolError(
                        "seq " + message.seq()
                                + " was delivered with a different messageId or payload");
                return false;
            }
            return true;
        }
        int messageBytes = message.payload().size();
        if (messageBytes > maxPendingBytes) {
            requestStop(
                    SubscriptionStopReason.LOCAL_OVERFLOW,
                    "message seq " + message.seq() + " has " + messageBytes
                            + " payload bytes, exceeding the pending byte limit "
                            + maxPendingBytes);
            return false;
        }
        if (pending.size() >= maxPendingMessages) {
            requestStop(
                    SubscriptionStopReason.LOCAL_OVERFLOW,
                    "pending buffer limit " + maxPendingMessages
                            + " reached before seq " + message.seq());
            return false;
        }
        if (pendingBytes > maxPendingBytes - messageBytes) {
            requestStop(
                    SubscriptionStopReason.LOCAL_OVERFLOW,
                    "pending byte limit " + maxPendingBytes + " would be exceeded by seq "
                            + message.seq() + " (" + pendingBytes + " bytes already buffered)");
            return false;
        }
        pending.put(message.seq(), message);
        pendingBytes += messageBytes;
        return true;
    }

    private static boolean sameMessage(DurableMessage left, DurableMessage right) {
        return left.messageId().equals(right.messageId())
                && left.payload().equals(right.payload());
    }

    private void handleBackfillFailure(AdminSdkException failure) {
        switch (failure.code()) {
            case AUTHORIZATION_DENIED:
                requestStop(SubscriptionStopReason.AUTHORIZATION_REVOKED, failure.getMessage());
                break;
            case AUTHORIZATION_UNAVAILABLE:
                requestStop(SubscriptionStopReason.AUTHORIZATION_UNAVAILABLE, failure.getMessage());
                break;
            case GROUP_CLOSED:
            case GROUP_NOT_READY:
            case GROUP_NOT_FOUND:
                requestStop(SubscriptionStopReason.GROUP_CLOSED, failure.getMessage());
                break;
            case GROUP_UNSUPPORTED:
                requestStop(SubscriptionStopReason.GROUP_UNSUPPORTED, failure.getMessage());
                break;
            default:
                pause(
                        SubscriptionPauseReason.TRANSPORT_ERROR,
                        "backfill failed: " + failure.getMessage(),
                        expectedSeq());
                break;
        }
    }

    private void doResume() {
        if (state != GroupSubscriptionState.PAUSED || stopIntent.get()) {
            return;
        }
        pause = null;
        disconnectsWithoutProgress = 0;
        notifyResumed();
        if (reconnectRequired || stream == null) {
            setState(GroupSubscriptionState.RECONNECTING);
            reconnect("resuming a paused group");
        } else {
            setState(GroupSubscriptionState.BACKFILLING);
            reconcile();
        }
    }

    private void reconnect(String trigger) {
        if (stopIntent.get()) {
            return;
        }
        int tokenGeneration = generation;
        AdminToken token;
        try {
            token = obtainToken();
        } catch (AdminSdkException failure) {
            reconnectRequired = true;
            pause(
                    SubscriptionPauseReason.TRANSPORT_ERROR,
                    "token unavailable while reconnecting: " + failure.getMessage(),
                    expectedSeq());
            return;
        }

        if (isStale(tokenGeneration)) { return; }
        int adapterGeneration = nextGeneration();
        SubscriptionStream opened;
        try {
            opened = transport.openSubscription(
                    token,
                    new SubscriptionOpenRequest(targetUserId, groupId, committedSeq),
                    new TransportAdapter(adapterGeneration));
        } catch (AdminSdkException failure) {
            handleReconnectFailure(failure);
            return;
        } catch (RuntimeException failure) {
            reconnectRequired = true;
            pause(
                    SubscriptionPauseReason.TRANSPORT_ERROR,
                    "reconnect failed: " + failure.getMessage(),
                    expectedSeq());
            return;
        }
        if (opened == null) {
            reconnectRequired = true;
            pause(
                    SubscriptionPauseReason.TRANSPORT_ERROR,
                    "reconnect returned null",
                    expectedSeq());
            return;
        }
        synchronized (this) {
            if (isStale(adapterGeneration)) {
                closeQuietly(opened);
                return;
            }
            stream = opened;
        }
        acked = false;
        initialLiveFromSeq = 0;
        reconnectRequired = false;
        setState(GroupSubscriptionState.STARTING);
    }

    private void handleReconnectFailure(AdminSdkException failure) {
        reconnectRequired = true;
        SubscriptionStopReason terminal = terminalReason(failure);
        if (terminal != null) {
            requestStop(terminal, failure.getMessage());
        } else {
            pause(
                    SubscriptionPauseReason.TRANSPORT_ERROR,
                    "reconnect failed: " + failure.getMessage(),
                    expectedSeq());
        }
    }

    private static SubscriptionStopReason terminalReason(AdminSdkException failure) {
        switch (failure.code()) {
            case AUTHORIZATION_DENIED:
                return SubscriptionStopReason.AUTHORIZATION_REVOKED;
            case AUTHORIZATION_UNAVAILABLE:
                return SubscriptionStopReason.AUTHORIZATION_UNAVAILABLE;
            case GROUP_CLOSED:
            case GROUP_NOT_READY:
            case GROUP_NOT_FOUND:
                return SubscriptionStopReason.GROUP_CLOSED;
            case GROUP_UNSUPPORTED:
                return SubscriptionStopReason.GROUP_UNSUPPORTED;
            case PROTOCOL_VIOLATION:
                return SubscriptionStopReason.PROTOCOL_ERROR;
            default:
                return null;
        }
    }

    private synchronized int nextGeneration() {
        return ++generation;
    }

    private void pause(
            SubscriptionPauseReason reason, String detail, long blockedAtSeq) {
        if (stopIntent.get()
                || state == GroupSubscriptionState.STOPPED
                || state == GroupSubscriptionState.PAUSED) {
            return;
        }
        SubscriptionPause next = new SubscriptionPause(
                reason,
                detail,
                committedSeq,
                Math.max(0, blockedAtSeq));
        pause = next;
        reconnectRequired = stream == null;
        setState(GroupSubscriptionState.PAUSED);
        notifyPaused(next);
    }

    private synchronized void doStop(SubscriptionStopReason reason, String detail) {
        if (state == GroupSubscriptionState.STOPPED) {
            return;
        }
        SubscriptionStream old = stream;
        stream = null;
        state = GroupSubscriptionState.STOPPED;
        pause = null;
        stopReason = reason;
        stopDetail = detail == null ? "" : detail;
        reconnectRequired = false;
        pending.clear();
        pendingBytes = 0L;
        closeQuietly(old);
        try {
            onTerminal.accept(subscription);
        } catch (RuntimeException ignored) {
            // Detaching from the client must not suppress the stop report.
        }
        notifyStopped(reason, stopDetail);
        executor.shutdown();
    }

    private void stopWithProtocolError(String detail) {
        requestStop(SubscriptionStopReason.PROTOCOL_ERROR, detail);
    }

    private boolean isStale() {
        return stopIntent.get() || state == GroupSubscriptionState.STOPPED;
    }

    private boolean isStale(int adapterGeneration) {
        return isStale() || adapterGeneration != generation;
    }

    private void setState(GroupSubscriptionState next) {
        if (state != GroupSubscriptionState.STOPPED) {
            state = next;
        }
    }

    private long expectedSeq() {
        return committedSeq == Long.MAX_VALUE ? Long.MAX_VALUE : committedSeq + 1;
    }

    private void ensureRunning() {
        if (isStale()) {
            throw new AdminSdkException(AdminSdkException.ErrorCode.SUBSCRIPTION_STOPPED,
                    "subscription is stopped", false);
        }
    }

    private AdminToken obtainToken() {
        ensureRunning();
        try {
            AdminToken token = tokenProvider.currentToken();
            ensureRunning();
            if (token == null) {
                throw new AdminSdkException(
                        AdminSdkException.ErrorCode.TOKEN_UNAVAILABLE,
                        "token provider returned null",
                        true);
            }
            return token;
        } catch (AdminSdkException failure) {
            throw failure;
        } catch (Exception failure) {
            throw new AdminSdkException(
                    AdminSdkException.ErrorCode.TOKEN_UNAVAILABLE,
                    "token provider failed",
                    true,
                    failure);
        }
    }

    private void notifyStarted() {
        try {
            listener.onStarted(subscription);
        } catch (RuntimeException ignored) {
            // Application callbacks cannot break the subscription actor.
        }
    }

    private void notifyMessageCommitted(DurableMessage message) {
        try {
            listener.onMessageCommitted(subscription, message);
        } catch (RuntimeException ignored) {
            // Application callbacks cannot break the subscription actor.
        }
    }

    private void notifyPaused(SubscriptionPause next) {
        try {
            listener.onPaused(subscription, next);
        } catch (RuntimeException ignored) {
            // Application callbacks cannot break the subscription actor.
        }
    }

    private void notifyResumed() {
        try {
            listener.onResumed(subscription);
        } catch (RuntimeException ignored) {
            // Application callbacks cannot break the subscription actor.
        }
    }

    private void notifyStopped(SubscriptionStopReason reason, String detail) {
        try {
            listener.onStopped(subscription, reason, detail);
        } catch (RuntimeException ignored) {
            // Application callbacks cannot break the subscription actor.
        }
    }

    private static void closeQuietly(SubscriptionStream stream) {
        if (stream == null) {
            return;
        }
        try {
            stream.close();
        } catch (RuntimeException ignored) {
            // Closing is best-effort.
        }
    }

    private static AdminSdkException protocol(String detail) {
        return new AdminSdkException(AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, detail);
    }

    private final class TransportAdapter implements SubscriptionTransportListener {

        private final int adapterGeneration;

        private TransportAdapter(int adapterGeneration) {
            this.adapterGeneration = adapterGeneration;
        }

        @Override
        public void onAck(SubscriptionAck ack) {
            post(() -> handleAck(adapterGeneration, ack), "ack");
        }

        @Override
        public void onMessage(DurableMessage message) {
            if (isStale(adapterGeneration)) {
                return;
            }
            if (message != null
                    && groupId.equals(message.groupId())
                    && message.payload().size() > maxPendingBytes) {
                requestStop(
                        SubscriptionStopReason.LOCAL_OVERFLOW,
                        "single message payload of " + message.payload().size()
                                + " bytes exceeds the pending byte limit " + maxPendingBytes);
                return;
            }
            post(() -> handleMessage(adapterGeneration, message), "message");
        }

        @Override
        public void onPersistedWatermark(long persistedSeq) {
            if (persistedSeq < 0 || isStale(adapterGeneration)
                    || !watermarkTaskQueued.compareAndSet(false, true)) {
                return;
            }
            try {
                executor.execute(() -> {
                    try {
                        handlePersistedWatermark(adapterGeneration, persistedSeq);
                    } finally {
                        watermarkTaskQueued.set(false);
                    }
                });
            } catch (RejectedExecutionException ignored) {
                // Maintenance polls never take capacity away from real events.
                watermarkTaskQueued.set(false);
            }
        }

        @Override
        public void onDisconnected(Throwable cause) {
            if (isStale(adapterGeneration)) {
                return;
            }
            if (cause instanceof AdminSdkException) {
                AdminSdkException failure = (AdminSdkException) cause;
                if (failure.code() == AdminSdkException.ErrorCode.PROTOCOL_VIOLATION) {
                    requestStop(SubscriptionStopReason.PROTOCOL_ERROR,
                            failure.getMessage(), adapterGeneration);
                    return;
                }
            }
            post(() -> handleDisconnected(adapterGeneration, cause), "disconnect");
        }

        /**
         * Terminal events set the stop fence on the transport callback thread, before any queued
         * message event can run. Already-running handlers cannot be interrupted; their cursor is
         * not advanced once the fence is set.
         */
        @Override
        public void onTerminated(SubscriptionTermination termination) {
            if (isStale(adapterGeneration)) {
                return;
            }
            if (termination == null) {
                requestStop(
                        SubscriptionStopReason.PROTOCOL_ERROR,
                        "subscription termination was null", adapterGeneration);
                return;
            }
            SubscriptionStopReason reason;
            switch (termination.reason()) {
                case AUTHORIZATION_REVOKED:
                    reason = SubscriptionStopReason.AUTHORIZATION_REVOKED;
                    break;
                case GROUP_CLOSED:
                    reason = SubscriptionStopReason.GROUP_CLOSED;
                    break;
                case GROUP_UNSUPPORTED:
                    reason = SubscriptionStopReason.GROUP_UNSUPPORTED;
                    break;
                case SERVER_CLOSED:
                    reason = SubscriptionStopReason.SERVER_CLOSED;
                    break;
                default:
                    reason = SubscriptionStopReason.PROTOCOL_ERROR;
                    break;
            }
            requestStop(reason, termination.detail(), adapterGeneration);
        }
    }
}
