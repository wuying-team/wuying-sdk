package com.aliyun.wuying.sdk.internal.admin;

import java.util.Objects;

/**
 * Group-local pause. Other groups continue independently. Cursor advancement stops at
 * {@code lastCommittedSeq}.
 */
public final class SubscriptionPause {

    private final SubscriptionPauseReason reason;
    private final String detail;
    private final long lastCommittedSeq;
    private final long blockedAtSeq;

    public SubscriptionPause(
            SubscriptionPauseReason reason,
            String detail,
            long lastCommittedSeq,
            long blockedAtSeq) {
        this.reason = Objects.requireNonNull(reason, "reason");
        this.detail = detail == null ? "" : detail;
        if (lastCommittedSeq < 0 || blockedAtSeq < 0) {
            throw new IllegalArgumentException("sequence values must be >= 0");
        }
        this.lastCommittedSeq = lastCommittedSeq;
        this.blockedAtSeq = blockedAtSeq;
    }

    public SubscriptionPauseReason reason() {
        return reason;
    }

    public String detail() {
        return detail;
    }

    public long lastCommittedSeq() {
        return lastCommittedSeq;
    }

    public long blockedAtSeq() {
        return blockedAtSeq;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof SubscriptionPause)) {
            return false;
        }
        SubscriptionPause that = (SubscriptionPause) other;
        return lastCommittedSeq == that.lastCommittedSeq
                && blockedAtSeq == that.blockedAtSeq
                && reason == that.reason
                && detail.equals(that.detail);
    }

    @Override
    public int hashCode() {
        return Objects.hash(reason, detail, lastCommittedSeq, blockedAtSeq);
    }

    @Override
    public String toString() {
        return "SubscriptionPause[reason=" + reason
                + ", detail=" + detail
                + ", lastCommittedSeq=" + lastCommittedSeq
                + ", blockedAtSeq=" + blockedAtSeq + "]";
    }
}
