package com.aliyun.wuying.sdk.internal.admin;

import java.util.List;
import java.util.Objects;

/**
 * One gap/backfill page. Messages are strictly ascending and belong to exactly {@code groupId}.
 */
public final class BackfillPage {

    private final String groupId;
    private final List<DurableMessage> messages;
    private final long nextAfterSeq;
    private final boolean more;

    public BackfillPage(
            String groupId,
            List<DurableMessage> messages,
            long nextAfterSeq,
            boolean more) {
        GroupIds.requireVirtualGroup(groupId);
        this.groupId = groupId;
        this.messages = AdminValues.copyOf(messages, "messages");
        if (nextAfterSeq < 0) {
            throw new IllegalArgumentException("nextAfterSeq must be >= 0");
        }
        long previousSeq = 0;
        for (DurableMessage message : this.messages) {
            Objects.requireNonNull(message, "messages contains null");
            if (!message.groupId().equals(groupId)) {
                throw new IllegalArgumentException("message belongs to a different group");
            }
            if (message.seq() <= previousSeq) {
                throw new IllegalArgumentException("messages must be strictly ascending");
            }
            previousSeq = message.seq();
        }
        if (!this.messages.isEmpty() && nextAfterSeq < previousSeq) {
            throw new IllegalArgumentException("nextAfterSeq must not precede the last message");
        }
        this.nextAfterSeq = nextAfterSeq;
        this.more = more;
    }

    public String groupId() {
        return groupId;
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
        if (!(other instanceof BackfillPage)) {
            return false;
        }
        BackfillPage that = (BackfillPage) other;
        return nextAfterSeq == that.nextAfterSeq
                && more == that.more
                && groupId.equals(that.groupId)
                && messages.equals(that.messages);
    }

    @Override
    public int hashCode() {
        return Objects.hash(groupId, messages, nextAfterSeq, more);
    }

    @Override
    public String toString() {
        return "BackfillPage[groupId=" + groupId
                + ", messages=" + messages
                + ", nextAfterSeq=" + nextAfterSeq
                + ", more=" + more + "]";
    }
}
