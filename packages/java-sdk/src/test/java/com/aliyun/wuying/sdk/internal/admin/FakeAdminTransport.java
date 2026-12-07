package com.aliyun.wuying.sdk.internal.admin;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Queue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * In-memory transport for J0 tests only. It does not model any production IM protocol.
 */
final class FakeAdminTransport implements AdminTransport {

    private final AtomicInteger subscriptionSequence = new AtomicInteger();
    private final ConcurrentHashMap<String, AtomicInteger> openCounts = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, CopyOnWriteArrayList<FakeSubscription>>
            subscriptionsByGroup = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, RuntimeException> openFailures =
            new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, List<DurableMessage>> durableMessages =
            new ConcurrentHashMap<>();
    private final Queue<TransportPublishResult> publishResults = new ConcurrentLinkedQueue<>();

    final CopyOnWriteArrayList<BackfillRequest> backfillRequests = new CopyOnWriteArrayList<>();
    final CopyOnWriteArrayList<HistoryQuery> historyQueries = new CopyOnWriteArrayList<>();
    final CopyOnWriteArrayList<PublishRequest> publishRequests = new CopyOnWriteArrayList<>();

    volatile List<AuthorizedUser> authorizedUsers = Collections.emptyList();
    volatile List<UserGroup> groups = Collections.emptyList();
    volatile Function<HistoryQuery, HistoryPage> historyResponder = this::defaultHistory;
    volatile boolean closed;

    void setMessages(String groupId, long... sequences) {
        List<DurableMessage> messages = new ArrayList<>();
        for (long seq : sequences) {
            messages.add(TestMessages.message(groupId, seq));
        }
        durableMessages.put(groupId, messages);
    }

    void setMessages(String groupId, List<DurableMessage> messages) {
        durableMessages.put(
                groupId, Collections.unmodifiableList(new ArrayList<>(messages)));
    }

    void failOpen(String groupId, RuntimeException failure) {
        openFailures.put(groupId, failure);
    }

    void enqueuePublishResult(TransportPublishResult result) {
        publishResults.add(result);
    }

    int openCount(String groupId) {
        AtomicInteger count = openCounts.get(groupId);
        return count == null ? 0 : count.get();
    }

    FakeSubscription latest(String groupId) {
        List<FakeSubscription> subscriptions =
                subscriptionsByGroup.getOrDefault(groupId, new CopyOnWriteArrayList<>());
        return subscriptions.isEmpty() ? null : subscriptions.get(subscriptions.size() - 1);
    }

    void disconnectAll() {
        for (CopyOnWriteArrayList<FakeSubscription> subscriptions : subscriptionsByGroup.values()) {
            for (FakeSubscription subscription : subscriptions) {
                if (!subscription.closed.get() && subscription.disconnected.compareAndSet(false, true)) {
                    subscription.listener.onDisconnected(new IOException("test disconnect"));
                }
            }
        }
    }

    @Override
    public AdminPage<AuthorizedUser> listAuthorizedUsers(
            AdminToken token, String cursor, int limit) {
        return page(authorizedUsers, cursor, limit);
    }

    @Override
    public AdminPage<UserGroup> listGroups(
            AdminToken token, String targetUserId, String cursor, int limit) {
        List<UserGroup> matching = groups.stream()
                .filter(group -> group.targetUserId().equals(targetUserId))
                .collect(Collectors.toList());
        return page(matching, cursor, limit);
    }

    @Override
    public UserGroup getGroup(AdminToken token, String targetUserId, String groupId) {
        return groups.stream()
                .filter(group -> group.targetUserId().equals(targetUserId))
                .filter(group -> group.groupId().equals(groupId))
                .findFirst()
                .orElseThrow(() -> new AdminSdkException(
                        AdminSdkException.ErrorCode.GROUP_NOT_FOUND, "fake group not found"));
    }

    @Override
    public HistoryPage exportHistory(AdminToken token, HistoryQuery query) {
        historyQueries.add(query);
        return historyResponder.apply(query);
    }

    @Override
    public TransportPublishResult publishDurable(AdminToken token, PublishRequest request) {
        publishRequests.add(request);
        TransportPublishResult result = publishResults.poll();
        return result != null
                ? result
                : new TransportPublishResult(PublishStatus.ACCEPTED, null, null);
    }

    @Override
    public BackfillPage backfill(AdminToken token, BackfillRequest request) {
        backfillRequests.add(request);
        List<DurableMessage> candidates = durableMessages
                .getOrDefault(request.groupId(), Collections.<DurableMessage>emptyList())
                .stream()
                .filter(message -> message.seq() > request.afterSeq())
                .filter(message -> message.seq() <= request.throughSeqInclusive())
                .sorted(Comparator.comparingLong(DurableMessage::seq))
                .collect(Collectors.toList());
        List<DurableMessage> page = candidates.subList(0, Math.min(request.limit(), candidates.size()));
        boolean more = candidates.size() > page.size();
        long nextAfter = page.isEmpty()
                ? request.throughSeqInclusive()
                : page.get(page.size() - 1).seq();
        return new BackfillPage(request.groupId(), page, nextAfter, more);
    }

    @Override
    public SubscriptionStream openSubscription(
            AdminToken token,
            SubscriptionOpenRequest request,
            SubscriptionTransportListener listener) {
        openCounts.computeIfAbsent(request.groupId(), ignored -> new AtomicInteger())
                .incrementAndGet();
        RuntimeException failure = openFailures.get(request.groupId());
        if (failure != null) {
            throw failure;
        }
        FakeSubscription subscription = new FakeSubscription(
                "fake-sub-" + subscriptionSequence.incrementAndGet(), request, listener);
        subscriptionsByGroup
                .computeIfAbsent(request.groupId(), ignored -> new CopyOnWriteArrayList<>())
                .add(subscription);
        return subscription;
    }

    @Override
    public void close() {
        closed = true;
    }

    private HistoryPage defaultHistory(HistoryQuery query) {
        HistorySnapshot snapshot = new HistorySnapshot(
                query.groupId(), "fake-snapshot-" + query.groupId(), query.afterSeq());
        return new HistoryPage(snapshot, Collections.<DurableMessage>emptyList(), query.afterSeq(), false);
    }

    private static <T> AdminPage<T> page(List<T> all, String cursor, int limit) {
        int offset = cursor == null || cursor.trim().isEmpty() ? 0 : Integer.parseInt(cursor);
        int end = Math.min(all.size(), offset + limit);
        boolean more = end < all.size();
        return new AdminPage<>(
                all.subList(offset, end),
                more ? Integer.toString(end) : null,
                more);
    }

    static final class FakeSubscription implements SubscriptionStream {

        private final String subscriptionId;
        private final SubscriptionOpenRequest request;
        private final SubscriptionTransportListener listener;
        private final AtomicBoolean closed = new AtomicBoolean();
        private final AtomicBoolean disconnected = new AtomicBoolean();

        FakeSubscription(
                String subscriptionId,
                SubscriptionOpenRequest request,
                SubscriptionTransportListener listener) {
            this.subscriptionId = subscriptionId;
            this.request = request;
            this.listener = listener;
        }

        SubscriptionOpenRequest request() {
            return request;
        }

        void ack(long liveFromSeq) {
            listener.onAck(new SubscriptionAck(subscriptionId, liveFromSeq));
        }

        void push(DurableMessage message) {
            listener.onMessage(message);
        }

        void watermark(long persistedSeq) {
            listener.onPersistedWatermark(persistedSeq);
        }

        void terminate(SubscriptionTerminationReason reason, String detail) {
            listener.onTerminated(new SubscriptionTermination(reason, detail));
        }

        boolean isClosed() {
            return closed.get();
        }

        @Override
        public void close() {
            closed.set(true);
        }
    }
}
