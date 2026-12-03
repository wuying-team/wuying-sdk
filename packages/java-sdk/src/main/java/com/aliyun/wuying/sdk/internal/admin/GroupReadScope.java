package com.aliyun.wuying.sdk.internal.admin;

import java.util.Collections;
import java.util.List;
import java.util.Objects;

/**
 * Group-level readable durable ranges, already merged by the IM/authorization service across all
 * associated users for this group. The SDK never derives or widens this range from one user's
 * cutoff, and never uses it to replace a server-issued export snapshot.
 */
public final class GroupReadScope {

    private final List<SeqRange> readableRanges;

    public GroupReadScope(List<SeqRange> readableRanges) {
        this.readableRanges = AdminValues.copyOf(readableRanges, "readableRanges");
        long previousEnd = 0;
        for (SeqRange range : this.readableRanges) {
            Objects.requireNonNull(range, "readableRanges contains null");
            if (range.fromSeq() <= previousEnd) {
                throw new IllegalArgumentException("readableRanges must be sorted and disjoint");
            }
            previousEnd = range.toSeq();
        }
    }

    public static GroupReadScope empty() {
        return new GroupReadScope(Collections.<SeqRange>emptyList());
    }

    public static GroupReadScope prefixThrough(long upperSeq) {
        if (upperSeq < 1) {
            return empty();
        }
        return new GroupReadScope(Collections.singletonList(new SeqRange(1, upperSeq)));
    }

    public List<SeqRange> readableRanges() {
        return readableRanges;
    }

    public boolean contains(long seq) {
        for (SeqRange range : readableRanges) {
            if (range.contains(seq)) {
                return true;
            }
            if (seq < range.fromSeq()) {
                return false;
            }
        }
        return false;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof GroupReadScope)) {
            return false;
        }
        return readableRanges.equals(((GroupReadScope) other).readableRanges);
    }

    @Override
    public int hashCode() {
        return readableRanges.hashCode();
    }

    @Override
    public String toString() {
        return "GroupReadScope[readableRanges=" + readableRanges + "]";
    }
}
