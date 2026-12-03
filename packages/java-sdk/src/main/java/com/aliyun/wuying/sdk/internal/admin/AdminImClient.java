package com.aliyun.wuying.sdk.internal.admin;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.model.BusinessException;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * J0 administrator IM client for MC virtual groups.
 *
 * <p>Construction, listing, history export and publishing never open a message subscription. Only
 * explicit {@link #subscribeGroup(String, String, DurableMessageHandler)} calls create logical
 * group subscriptions.
 *
 * <p>The port is not production-ready: production transport paths, authorization contracts and
 * capacity values are not frozen. The injected {@link AdminTransport} is the only network port.
 */
public final class AdminImClient implements AutoCloseable {

    static final int DEFAULT_EVENT_QUEUE_CAPACITY = 256;
    static final int DEFAULT_MAX_PENDING_MESSAGES = 10_000;
    static final int DEFAULT_MAX_SUBSCRIPTIONS = 64;
    static final long DEFAULT_MAX_PENDING_BYTES = 32L * 1024 * 1024;

    private final AdminTransport transport;
    private final AdminTokenProvider tokenProvider;
    private final GroupCursorStore cursorStore;
    private final String cursorNamespace;
    private final int eventQueueCapacity;
    private final int maxPendingMessages;
    private final int maxSubscriptions;
    private final long maxPendingBytes;
    private final ConcurrentHashMap<GroupSubscription, SubscriptionRunner> subscriptions =
            new ConcurrentHashMap<>();
    private final Object lifecycleLock = new Object();
    private final AtomicBoolean closed = new AtomicBoolean();

    private AdminImClient(Builder builder) {
        this.transport = builder.transport;
        this.tokenProvider = builder.tokenProvider;
        this.cursorStore = builder.cursorStore;
        this.cursorNamespace = builder.cursorNamespace;
        this.eventQueueCapacity = builder.eventQueueCapacity;
        this.maxPendingMessages = builder.maxPendingMessages;
        this.maxSubscriptions = builder.maxSubscriptions;
        this.maxPendingBytes = builder.maxPendingBytes;
    }

    public static Builder builder() {
        return new Builder();
    }

    public AdminPage<AuthorizedUser> listAuthorizedUsers(String cursor, int limit) {
        return listAuthorizedUsers(null, cursor, limit);
    }

    /**
     * Lists authorized users with an optional local deadline/cancellation scope.
     *
     * <p>The context is checked before and after the blocking transport call. The transport adapter
     * is responsible for aborting an in-flight network request when the caller needs prompt
     * cancellation.
     */
    public AdminPage<AuthorizedUser> listAuthorizedUsers(
            CallContext context, String cursor, int limit) {
        ensureOpen();
        checkContext(context);
        if (limit < 1 || limit > 100) {
            throw new AdminSdkException(
                    AdminSdkException.ErrorCode.INVALID_ARGUMENT, "limit must be 1..100");
        }
        AdminPage<AuthorizedUser> page = callTransport(
                () -> transport.listAuthorizedUsers(token(context), normalizeCursor(cursor), limit));
        if (page == null) {
            throw protocol("listAuthorizedUsers returned null");
        }
        checkContext(context);
        return page;
    }

    public AdminPage<UserGroup> listGroups(String targetUserId, String cursor, int limit) {
        return listGroups(null, targetUserId, cursor, limit);
    }

    /**
     * Lists groups associated with one target user, including closed/historical associations.
     * The context semantics are the same as {@link #listAuthorizedUsers(CallContext, String, int)}.
     */
    public AdminPage<UserGroup> listGroups(
            CallContext context, String targetUserId, String cursor, int limit) {
        ensureOpen();
        checkContext(context);
        requireTarget(targetUserId);
        if (limit < 1 || limit > 100) {
            throw new AdminSdkException(
                    AdminSdkException.ErrorCode.INVALID_ARGUMENT, "limit must be 1..100");
        }
        AdminPage<UserGroup> page = callTransport(
                () -> transport.listGroups(token(context), targetUserId, normalizeCursor(cursor), limit));
        if (page == null) {
            throw protocol("listGroups returned null");
        }
        for (UserGroup group : page.items()) {
            if (group == null || !targetUserId.equals(group.targetUserId())) {
                throw protocol("listGroups returned a group for a different target user");
            }
        }
        checkContext(context);
        return page;
    }

    public UserGroup getGroup(String targetUserId, String groupId) {
        return getGroup(null, targetUserId, groupId);
    }

    /**
     * Reads one group for one target user. The group is still verified by the server; this SDK call
     * is not an authorization decision.
     */
    public UserGroup getGroup(CallContext context, String targetUserId, String groupId) {
        ensureOpen();
        checkContext(context);
        requireTarget(targetUserId);
        requireGroup(groupId);
        UserGroup group = callTransport(() -> transport.getGroup(token(context), targetUserId, groupId));
        if (group == null
                || !targetUserId.equals(group.targetUserId())
                || !groupId.equals(group.groupId())) {
            throw protocol("getGroup returned a mismatched target user or group");
        }
        checkContext(context);
        return group;
    }

    /**
     * Reads one fixed-snapshot history page. A continuation must pass the exact snapshot returned by
     * the first page; any changed snapshot id or widened upper bound is rejected.
     */
    public HistoryPage exportHistory(HistoryQuery query) {
        return exportHistory(null, query);
    }

    /**
     * Reads one fixed-snapshot history page with an optional local deadline/cancellation scope.
     * The context is checked before and after the blocking transport call.
     */
    public HistoryPage exportHistory(CallContext context, HistoryQuery query) {
        ensureOpen();
        checkContext(context);
        Objects.requireNonNull(query, "query");
        HistoryPage page = callTransport(() -> transport.exportHistory(token(context), query));
        if (page == null) {
            throw protocol("exportHistory returned null");
        }
        HistorySnapshot snapshot = page.snapshot();
        if (query.pinnedSnapshot() != null) {
            if (!query.pinnedSnapshot().equals(snapshot)) {
                throw new AdminSdkException(
                        AdminSdkException.ErrorCode.HISTORY_SNAPSHOT_MISMATCH,
                        "server changed the fixed export snapshot on a continuation page");
            }
        } else if (!query.groupId().equals(snapshot.groupId())) {
            throw new AdminSdkException(
                    AdminSdkException.ErrorCode.HISTORY_PAGE_VIOLATION,
                    "server returned a snapshot for a different group");
        }
        if (query.afterSeq() > snapshot.maxSeq() || page.nextAfterSeq() > snapshot.maxSeq()) {
            throw new AdminSdkException(
                    AdminSdkException.ErrorCode.HISTORY_PAGE_VIOLATION,
                    "history page exceeds the fixed snapshot upper bound");
        }

        long previousSeq = query.afterSeq();
        for (DurableMessage message : page.messages()) {
            if (message.seq() != previousSeq + 1) {
                throw new AdminSdkException(
                        AdminSdkException.ErrorCode.HISTORY_PAGE_VIOLATION,
                        "history page has a sequence gap: expected "
                                + (previousSeq + 1)
                                + " but received "
                                + message.seq());
            }
            previousSeq = message.seq();
        }
        if (page.messages().isEmpty()) {
            if (query.afterSeq() != snapshot.maxSeq() || page.more()) {
                throw new AdminSdkException(
                        AdminSdkException.ErrorCode.HISTORY_PAGE_VIOLATION,
                        "empty history page before the fixed snapshot upper bound");
            }
            if (page.nextAfterSeq() != query.afterSeq()) {
                throw new AdminSdkException(
                        AdminSdkException.ErrorCode.HISTORY_PAGE_VIOLATION,
                        "empty history page changed the continuation cursor");
            }
        } else {
            if (page.nextAfterSeq() != previousSeq) {
                throw new AdminSdkException(
                        AdminSdkException.ErrorCode.HISTORY_PAGE_VIOLATION,
                        "history continuation cursor must equal the last returned sequence");
            }
            if (!page.more() && previousSeq != snapshot.maxSeq()) {
                throw new AdminSdkException(
                        AdminSdkException.ErrorCode.HISTORY_PAGE_VIOLATION,
                        "history page ended before the fixed snapshot upper bound");
            }
            if (page.more() && previousSeq == snapshot.maxSeq()) {
                throw new AdminSdkException(
                        AdminSdkException.ErrorCode.HISTORY_PAGE_VIOLATION,
                        "history page reports more pages at the fixed snapshot upper bound");
            }
        }
        checkContext(context);
        return page;
    }

    /**
     * Sends one durable administrator message. The original request is always returned with the
     * receipt; UNKNOWN is never retried by the SDK and never receives a replacement id.
     */
    public PublishReceipt publishDurable(PublishRequest request) {
        return publishDurable(null, request);
    }

    /**
     * Sends one durable administrator message with an optional local deadline/cancellation scope.
     *
     * <p>The context and Client are checked again after token acquisition, before transport
     * admission. Once the transport returns a definitive receipt it
     * is returned even if the deadline expired during the call, so a caller never loses the actual
     * accepted/persisted/rejected/unknown outcome; an UNKNOWN still requires same-id recovery.
     */
    public PublishReceipt publishDurable(CallContext context, PublishRequest request) {
        ensureOpen();
        checkContext(context);
        Objects.requireNonNull(request, "request");
        TransportPublishResult result =
                callTransport(() -> transport.publishDurable(token(context), request));
        if (result == null) {
            throw protocol("publishDurable returned null");
        }
        return new PublishReceipt(
                result.status(), request, result.messageId(), result.rejection());
    }

    public GroupSubscription subscribeGroup(
            String targetUserId,
            String groupId,
            DurableMessageHandler handler) {
        return subscribeGroup(targetUserId, groupId, handler, GroupSubscriptionListener.noop());
    }

    /**
     * Creates one explicit logical subscription. This is the only SDK path that opens a message
     * connection. The injected cursor store is required.
     *
     * <p>The subscription lifetime is controlled by the returned handle and the client, not by a
     * one-shot {@link CallContext}.
     */
    public GroupSubscription subscribeGroup(
            String targetUserId,
            String groupId,
            DurableMessageHandler handler,
            GroupSubscriptionListener listener) {
        return subscribeGroup(null, targetUserId, groupId, handler, listener);
    }

    /**
     * The optional setup context fences only initial admission, including a blocking token provider.
     * Once setup returns, the handle/client control the low-level subscription lifetime.
     */
    public GroupSubscription subscribeGroup(
            CallContext setupContext,
            String targetUserId,
            String groupId,
            DurableMessageHandler handler,
            GroupSubscriptionListener listener) {
        ensureOpen();
        checkContext(setupContext);
        requireTarget(targetUserId);
        requireGroup(groupId);
        Objects.requireNonNull(handler, "handler");
        Objects.requireNonNull(listener, "listener");
        if (cursorStore == null || cursorNamespace == null) {
            throw new AdminSdkException(
                    AdminSdkException.ErrorCode.CURSOR_STORE_REQUIRED,
                    "subscribeGroup requires an injected GroupCursorStore and cursor namespace");
        }
        SubscriptionRunner runner;
        GroupSubscription handle;
        synchronized (lifecycleLock) {
            ensureOpen();
            checkContext(setupContext);
            int activeSubscriptions = 0;
            for (SubscriptionRunner existing : subscriptions.values()) {
                if (existing.state() == GroupSubscriptionState.STOPPED) {
                    continue;
                }
                activeSubscriptions++;
                if (existing.groupId().equals(groupId)) {
                    throw new AdminSdkException(
                            AdminSdkException.ErrorCode.SUBSCRIPTION_ALREADY_EXISTS,
                            "group is already explicitly subscribed: " + groupId);
                }
            }
            if (activeSubscriptions >= maxSubscriptions) {
                throw new AdminSdkException(
                        AdminSdkException.ErrorCode.SUBSCRIPTION_LIMIT_REACHED,
                        "client subscription limit " + maxSubscriptions
                                + " reached; refusing group " + groupId);
            }
            CursorKey cursorKey = new CursorKey(cursorNamespace, targetUserId, groupId);
            runner = new SubscriptionRunner(
                    transport,
                    () -> token(null),
                    cursorStore,
                    cursorKey,
                    targetUserId,
                    groupId,
                    handler,
                    listener,
                    subscription -> subscriptions.remove(subscription),
                    eventQueueCapacity,
                    maxPendingMessages,
                    maxPendingBytes);
            handle = runner.subscription();
            subscriptions.put(handle, runner);
        }
        // Do not hold the lifecycle lock while a provider or transport can block: close must
        // be able to fence this already-registered runner before initial network admission.
        try {
            ensureOpen();
            checkContext(setupContext);
            runner.start(setupContext);
        } catch (RuntimeException failure) {
            subscriptions.remove(handle);
            runner.requestStop(SubscriptionStopReason.TRANSPORT_ERROR, "subscription setup failed");
            throw failure;
        }
        return handle;
    }

    public void unsubscribeGroup(GroupSubscription handle) {
        Objects.requireNonNull(handle, "handle");
        SubscriptionRunner runner = subscriptions.get(handle);
        if (runner == null) {
            if (handle.state() == GroupSubscriptionState.STOPPED) {
                return;
            }
            throw new AdminSdkException(
                    AdminSdkException.ErrorCode.SUBSCRIPTION_NOT_OWNED,
                    "subscription handle is not owned by this client");
        }
        runner.requestStop(SubscriptionStopReason.UNSUBSCRIBED, "unsubscribed by caller");
    }

    @Override
    public void close() {
        List<SubscriptionRunner> runners;
        synchronized (lifecycleLock) {
            if (!closed.compareAndSet(false, true)) {
                return;
            }
            runners = new ArrayList<>(subscriptions.values());
        }
        for (SubscriptionRunner runner : runners) {
            runner.requestStop(SubscriptionStopReason.CLIENT_CLOSED, "client closed");
        }
        try {
            transport.close();
        } catch (RuntimeException ignored) {
            // Closing is best-effort; no cursor or delivered data is removed.
        }
    }

    private AdminToken token(CallContext context) {
        ensureOpen();
        checkContext(context);
        final AdminToken token;
        try {
            token = tokenProvider.currentToken();
        } catch (AdminSdkException failure) {
            throw failure;
        } catch (Exception failure) {
            throw new AdminSdkException(
                    AdminSdkException.ErrorCode.TOKEN_UNAVAILABLE,
                    "token provider failed",
                    true,
                    failure);
        }
        // A provider may ignore interrupts or perform blocking I/O. Recheck admission after
        // it returns, before any transport operation can start with its result.
        ensureOpen();
        checkContext(context);
        if (token == null) {
            throw new AdminSdkException(AdminSdkException.ErrorCode.TOKEN_UNAVAILABLE,
                    "token provider returned null", true);
        }
        return token;
    }

    private <T> T callTransport(TransportCall<T> call) {
        try {
            return call.execute();
        } catch (AdminSdkException failure) {
            throw failure;
        } catch (RuntimeException failure) {
            throw new AdminSdkException(
                    AdminSdkException.ErrorCode.TRANSPORT_ERROR,
                    "transport call failed",
                    true,
                    failure);
        }
    }

    private void ensureOpen() {
        if (closed.get()) {
            throw new AdminSdkException(
                    AdminSdkException.ErrorCode.CLIENT_CLOSED, "client is closed");
        }
    }

    static void checkContext(CallContext context) {
        if (context == null) {
            return;
        }
        try {
            context.check(false);
        } catch (BusinessException failure) {
            if ("CANCELLED".equals(failure.getCode())) {
                throw new AdminSdkException(
                        AdminSdkException.ErrorCode.CANCELLED,
                        "administrator call was cancelled",
                        false,
                        failure);
            }
            if ("TIMEOUT".equals(failure.getCode())) {
                throw new AdminSdkException(
                        AdminSdkException.ErrorCode.TIMEOUT,
                        "administrator call deadline expired",
                        false,
                        failure);
            }
            throw new AdminSdkException(
                    AdminSdkException.ErrorCode.INVALID_ARGUMENT,
                    "invalid call context",
                    false,
                    failure);
        }
    }

    private static String normalizeCursor(String cursor) {
        return AdminValues.isBlank(cursor) ? null : cursor;
    }

    private static void requireTarget(String targetUserId) {
        if (AdminValues.isBlank(targetUserId)) {
            throw new AdminSdkException(
                    AdminSdkException.ErrorCode.INVALID_ARGUMENT,
                    "targetUserId must not be blank");
        }
    }

    private static void requireGroup(String groupId) {
        if (AdminValues.isBlank(groupId)) {
            throw new AdminSdkException(
                    AdminSdkException.ErrorCode.INVALID_ARGUMENT, "groupId must not be blank");
        }
        if (!GroupIds.isVirtualGroup(groupId)) {
            throw new AdminSdkException(
                    AdminSdkException.ErrorCode.INVALID_ARGUMENT,
                    "groupId must be a new-link agv_ virtual group id: " + groupId);
        }
    }

    private static AdminSdkException protocol(String message) {
        return new AdminSdkException(AdminSdkException.ErrorCode.PROTOCOL_VIOLATION, message);
    }

    @FunctionalInterface
    private interface TransportCall<T> {
        T execute();
    }

    public static final class Builder {

        private AdminTransport transport;
        private AdminTokenProvider tokenProvider;
        private GroupCursorStore cursorStore;
        private String cursorNamespace;
        private int eventQueueCapacity = DEFAULT_EVENT_QUEUE_CAPACITY;
        private int maxPendingMessages = DEFAULT_MAX_PENDING_MESSAGES;
        private int maxSubscriptions = DEFAULT_MAX_SUBSCRIPTIONS;
        private long maxPendingBytes = DEFAULT_MAX_PENDING_BYTES;

        private Builder() {
        }

        public Builder transport(AdminTransport transport) {
            this.transport = Objects.requireNonNull(transport, "transport");
            return this;
        }

        public Builder tokenProvider(AdminTokenProvider tokenProvider) {
            this.tokenProvider = Objects.requireNonNull(tokenProvider, "tokenProvider");
            return this;
        }

        /**
         * Configures caller-owned durable cursors. The namespace separates administrators/tenants;
         * tokens are never parsed to derive it.
         */
        public Builder cursorStore(String cursorNamespace, GroupCursorStore cursorStore) {
            if (AdminValues.isBlank(cursorNamespace)) {
                throw new IllegalArgumentException("cursorNamespace must not be blank");
            }
            this.cursorNamespace = cursorNamespace;
            this.cursorStore = Objects.requireNonNull(cursorStore, "cursorStore");
            return this;
        }

        /**
         * Caps the number of active group subscriptions (and therefore per-group worker threads).
         * The default is a protective bound, not a throughput or capacity commitment.
         */
        public Builder maxSubscriptions(int maxSubscriptions) {
            if (maxSubscriptions < 1) {
                throw new IllegalArgumentException("maxSubscriptions must be >= 1");
            }
            this.maxSubscriptions = maxSubscriptions;
            return this;
        }

        /**
         * Caps the total payload bytes retained in one group's out-of-order pending buffer. A
         * message whose payload alone exceeds this bound is rejected before it is buffered. The
         * default is a protective bound, not a throughput or capacity commitment.
         */
        public Builder maxPendingBytes(long maxPendingBytes) {
            if (maxPendingBytes < 1) {
                throw new IllegalArgumentException("maxPendingBytes must be >= 1");
            }
            this.maxPendingBytes = maxPendingBytes;
            return this;
        }

        /** Package-private test hook; J0 production defaults are fixed safety bounds. */
        Builder subscriptionLimits(int eventQueueCapacity, int maxPendingMessages) {
            if (eventQueueCapacity < 1) {
                throw new IllegalArgumentException("eventQueueCapacity must be >= 1");
            }
            if (maxPendingMessages < 1) {
                throw new IllegalArgumentException("maxPendingMessages must be >= 1");
            }
            this.eventQueueCapacity = eventQueueCapacity;
            this.maxPendingMessages = maxPendingMessages;
            return this;
        }

        public AdminImClient build() {
            if (transport == null) {
                throw new IllegalStateException("transport is required");
            }
            if (tokenProvider == null) {
                throw new IllegalStateException("tokenProvider is required");
            }
            return new AdminImClient(this);
        }
    }
}
