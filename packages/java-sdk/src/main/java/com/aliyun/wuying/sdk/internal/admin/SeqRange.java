package com.aliyun.wuying.sdk.internal.admin;

import java.util.Objects;

/** Inclusive per-group durable sequence range. Group sequences are one-based in this J0 contract. */
public final class SeqRange {

    private final long fromSeq;
    private final long toSeq;

    public SeqRange(long fromSeq, long toSeq) {
        if (fromSeq < 1) {
            throw new IllegalArgumentException("fromSeq must be >= 1");
        }
        if (toSeq < fromSeq) {
            throw new IllegalArgumentException("toSeq must be >= fromSeq");
        }
        this.fromSeq = fromSeq;
        this.toSeq = toSeq;
    }

    public long fromSeq() {
        return fromSeq;
    }

    public long toSeq() {
        return toSeq;
    }

    public boolean contains(long seq) {
        return seq >= fromSeq && seq <= toSeq;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof SeqRange)) {
            return false;
        }
        SeqRange that = (SeqRange) other;
        return fromSeq == that.fromSeq && toSeq == that.toSeq;
    }

    @Override
    public int hashCode() {
        return Objects.hash(fromSeq, toSeq);
    }

    @Override
    public String toString() {
        return "SeqRange[fromSeq=" + fromSeq + ", toSeq=" + toSeq + "]";
    }
}
