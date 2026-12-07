package com.aliyun.wuying.sdk.internal.admin;

import java.util.Objects;

/**
 * Bounded gap/backfill request. The response must cover only sequences in
 * {@code (afterSeq, throughSeqInclusive]}.
 */
public final class BackfillRequest {

    private final String targetUserId;
    private final String groupId;
    private final long afterSeq;
    private final long throughSeqInclusive;
    private final int limit;

    public BackfillRequest(
            String targetUserId,
            String groupId,
            long afterSeq,
            long throughSeqInclusive,
            int limit) {
        if (AdminValues.isBlank(targetUserId)) {
            throw new IllegalArgumentException("targetUserId must not be blank");
        }
        GroupIds.requireVirtualGroup(groupId);
        if (afterSeq < 0) {
            throw new IllegalArgumentException("afterSeq must be >= 0");
        }
        if (throughSeqInclusive <= afterSeq) {
            throw new IllegalArgumentException("throughSeqInclusive must be > afterSeq");
        }
        if (limit < 1) {
            throw new IllegalArgumentException("limit must be >= 1");
        }
        this.targetUserId = targetUserId;
        this.groupId = groupId;
        this.afterSeq = afterSeq;
        this.throughSeqInclusive = throughSeqInclusive;
        this.limit = limit;
    }

    public String targetUserId() {
        return targetUserId;
    }

    public String groupId() {
        return groupId;
    }

    public long afterSeq() {
        return afterSeq;
    }

    public long throughSeqInclusive() {
        return throughSeqInclusive;
    }

    public int limit() {
        return limit;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof BackfillRequest)) {
            return false;
        }
        BackfillRequest that = (BackfillRequest) other;
        return afterSeq == that.afterSeq
                && throughSeqInclusive == that.throughSeqInclusive
                && limit == that.limit
                && targetUserId.equals(that.targetUserId)
                && groupId.equals(that.groupId);
    }

    @Override
    public int hashCode() {
        return Objects.hash(targetUserId, groupId, afterSeq, throughSeqInclusive, limit);
    }

    @Override
    public String toString() {
        return "BackfillRequest[targetUserId=" + targetUserId
                + ", groupId=" + groupId
                + ", afterSeq=" + afterSeq
                + ", throughSeqInclusive=" + throughSeqInclusive
                + ", limit=" + limit + "]";
    }
}
