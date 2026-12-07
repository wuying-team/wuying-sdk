package com.aliyun.wuying.sdk.internal.admin;

import java.util.Objects;

/**
 * One history-export page request.
 *
 * <p>The first page uses {@code pinnedSnapshot == null}; the server returns the fixed snapshot. A
 * continuation page must pass the exact snapshot returned by the first page. The SDK never selects
 * or enlarges an upper bound from one user's authorization.
 */
public final class HistoryQuery {

    private final String targetUserId;
    private final String groupId;
    private final HistorySnapshot pinnedSnapshot;
    private final long afterSeq;
    private final int limit;

    public HistoryQuery(
            String targetUserId,
            String groupId,
            HistorySnapshot pinnedSnapshot,
            long afterSeq,
            int limit) {
        if (AdminValues.isBlank(targetUserId)) {
            throw new IllegalArgumentException("targetUserId must not be blank");
        }
        GroupIds.requireVirtualGroup(groupId);
        if (afterSeq < 0) {
            throw new IllegalArgumentException("afterSeq must be >= 0");
        }
        if (limit < 1) {
            throw new IllegalArgumentException("limit must be >= 1");
        }
        if (pinnedSnapshot != null) {
            if (!pinnedSnapshot.groupId().equals(groupId)) {
                throw new IllegalArgumentException("pinnedSnapshot belongs to a different group");
            }
            if (afterSeq > pinnedSnapshot.maxSeq()) {
                throw new IllegalArgumentException("afterSeq must not exceed the pinned snapshot");
            }
        }
        this.targetUserId = targetUserId;
        this.groupId = groupId;
        this.pinnedSnapshot = pinnedSnapshot;
        this.afterSeq = afterSeq;
        this.limit = limit;
    }

    public String targetUserId() {
        return targetUserId;
    }

    public String groupId() {
        return groupId;
    }

    public HistorySnapshot pinnedSnapshot() {
        return pinnedSnapshot;
    }

    public long afterSeq() {
        return afterSeq;
    }

    public int limit() {
        return limit;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof HistoryQuery)) {
            return false;
        }
        HistoryQuery that = (HistoryQuery) other;
        return afterSeq == that.afterSeq
                && limit == that.limit
                && targetUserId.equals(that.targetUserId)
                && groupId.equals(that.groupId)
                && Objects.equals(pinnedSnapshot, that.pinnedSnapshot);
    }

    @Override
    public int hashCode() {
        return Objects.hash(targetUserId, groupId, pinnedSnapshot, afterSeq, limit);
    }

    @Override
    public String toString() {
        return "HistoryQuery[targetUserId=" + targetUserId
                + ", groupId=" + groupId
                + ", pinnedSnapshot=" + pinnedSnapshot
                + ", afterSeq=" + afterSeq
                + ", limit=" + limit + "]";
    }
}
