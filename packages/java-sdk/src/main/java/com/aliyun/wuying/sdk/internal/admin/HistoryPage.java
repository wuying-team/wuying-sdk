package com.aliyun.wuying.sdk.internal.admin;

import java.util.List;
import java.util.Objects;

/**
 * A bounded page of durable history within a fixed snapshot. Messages are strictly ascending by
 * per-group sequence and never exceed the page's snapshot upper bound.
 */
public final class HistoryPage {

    private final HistorySnapshot snapshot;
    private final List<DurableMessage> messages;
    private final long nextAfterSeq;
    private final boolean more;

    public HistoryPage(
            HistorySnapshot snapshot,
            List<DurableMessage> messages,
            long nextAfterSeq,
            boolean more) {
        this.snapshot = Objects.requireNonNull(snapshot, "snapshot");
        this.messages = AdminValues.copyOf(messages, "messages");
        if (nextAfterSeq < 0) {
            throw new IllegalArgumentException("nextAfterSeq must be >= 0");
        }
        long previousSeq = 0;
        for (DurableMessage message : this.messages) {
            Objects.requireNonNull(message, "messages contains null");
            if (!message.groupId().equals(snapshot.groupId())) {
                throw new IllegalArgumentException("message belongs to a different group");
            }
            if (message.seq() <= previousSeq) {
                throw new IllegalArgumentException("messages must be strictly ascending");
            }
            if (message.seq() > snapshot.maxSeq()) {
                throw new IllegalArgumentException("message exceeds the snapshot upper bound");
            }
            previousSeq = message.seq();
        }
        if (!this.messages.isEmpty() && nextAfterSeq < previousSeq) {
            throw new IllegalArgumentException("nextAfterSeq must not precede the last message");
        }
        this.nextAfterSeq = nextAfterSeq;
        this.more = more;
    }

    public HistorySnapshot snapshot() {
        return snapshot;
    }

    public List<DurableMessage> messages() {
        return messages;
    }

    public long nextAfterSeq() {
        return nextAfterSeq;
    }

    public boolean more() {
        return more;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof HistoryPage)) {
            return false;
        }
        HistoryPage that = (HistoryPage) other;
        return nextAfterSeq == that.nextAfterSeq
                && more == that.more
                && snapshot.equals(that.snapshot)
                && messages.equals(that.messages);
    }

    @Override
    public int hashCode() {
        return Objects.hash(snapshot, messages, nextAfterSeq, more);
    }

    @Override
    public String toString() {
        return "HistoryPage[snapshot=" + snapshot
                + ", messages=" + messages
                + ", nextAfterSeq=" + nextAfterSeq
                + ", more=" + more + "]";
    }
}
