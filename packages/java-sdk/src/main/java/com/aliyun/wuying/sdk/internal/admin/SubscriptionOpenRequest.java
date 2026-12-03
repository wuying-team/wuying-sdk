package com.aliyun.wuying.sdk.internal.admin;

import java.util.Objects;

/**
 * Explicit logical-subscription handshake.
 *
 * <p>{@code lastCommittedSeq} is the last business-acknowledged sequence for this group, or
 * {@code 0} when the caller's cursor store has no entry.
 */
public final class SubscriptionOpenRequest {

    private final String targetUserId;
    private final String groupId;
    private final long lastCommittedSeq;

    public SubscriptionOpenRequest(String targetUserId, String groupId, long lastCommittedSeq) {
        if (AdminValues.isBlank(targetUserId)) {
            throw new IllegalArgumentException("targetUserId must not be blank");
        }
        GroupIds.requireVirtualGroup(groupId);
        if (lastCommittedSeq < 0) {
            throw new IllegalArgumentException("lastCommittedSeq must be >= 0");
        }
        this.targetUserId = targetUserId;
        this.groupId = groupId;
        this.lastCommittedSeq = lastCommittedSeq;
    }

    public String targetUserId() {
        return targetUserId;
    }

    public String groupId() {
        return groupId;
    }

    public long lastCommittedSeq() {
        return lastCommittedSeq;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof SubscriptionOpenRequest)) {
            return false;
        }
        SubscriptionOpenRequest that = (SubscriptionOpenRequest) other;
        return lastCommittedSeq == that.lastCommittedSeq
                && targetUserId.equals(that.targetUserId)
                && groupId.equals(that.groupId);
    }

    @Override
    public int hashCode() {
        return Objects.hash(targetUserId, groupId, lastCommittedSeq);
    }

    @Override
    public String toString() {
        return "SubscriptionOpenRequest[targetUserId=" + targetUserId
                + ", groupId=" + groupId
                + ", lastCommittedSeq=" + lastCommittedSeq + "]";
    }
}
