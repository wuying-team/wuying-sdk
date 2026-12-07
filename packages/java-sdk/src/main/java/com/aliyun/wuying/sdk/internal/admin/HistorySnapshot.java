package com.aliyun.wuying.sdk.internal.admin;

import java.util.Objects;

/**
 * Server-issued, per-group fixed export snapshot.
 *
 * <p>{@code maxSeq} is the smaller durable/authorization watermark chosen by the server. An SDK
 * client must reuse this exact snapshot for every continuation page and never widen it from a
 * target user's individual cutoff.
 */
public final class HistorySnapshot {

    private final String groupId;
    private final String snapshotId;
    private final long maxSeq;

    public HistorySnapshot(String groupId, String snapshotId, long maxSeq) {
        GroupIds.requireVirtualGroup(groupId);
        if (AdminValues.isBlank(snapshotId)) {
            throw new IllegalArgumentException("snapshotId must not be blank");
        }
        if (maxSeq < 0) {
            throw new IllegalArgumentException("maxSeq must be >= 0");
        }
        this.groupId = groupId;
        this.snapshotId = snapshotId;
        this.maxSeq = maxSeq;
    }

    public String groupId() {
        return groupId;
    }

    public String snapshotId() {
        return snapshotId;
    }

    public long maxSeq() {
        return maxSeq;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof HistorySnapshot)) {
            return false;
        }
        HistorySnapshot that = (HistorySnapshot) other;
        return maxSeq == that.maxSeq
                && groupId.equals(that.groupId)
                && snapshotId.equals(that.snapshotId);
    }

    @Override
    public int hashCode() {
        return Objects.hash(groupId, snapshotId, maxSeq);
    }

    @Override
    public String toString() {
        return "HistorySnapshot[groupId=" + groupId
                + ", snapshotId=" + snapshotId
                + ", maxSeq=" + maxSeq + "]";
    }
}
