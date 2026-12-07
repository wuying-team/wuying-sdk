package com.aliyun.wuying.sdk.internal.admin;

/**
 * Server confirmation of a logical subscription.
 *
 * <p>{@code liveFromSeq} is the first sequence the server will push live; the SDK backfills through
 * {@code liveFromSeq - 1} before treating the group as caught up. A J0 group sequence is one-based.
 */
public final class SubscriptionAck {

    private final String subscriptionId;
    private final long liveFromSeq;

    public SubscriptionAck(String subscriptionId, long liveFromSeq) {
        if (AdminValues.isBlank(subscriptionId)) {
            throw new IllegalArgumentException("subscriptionId must not be blank");
        }
        if (liveFromSeq < 1) {
            throw new IllegalArgumentException("liveFromSeq must be >= 1");
        }
        this.subscriptionId = subscriptionId;
        this.liveFromSeq = liveFromSeq;
    }

    public String subscriptionId() {
        return subscriptionId;
    }

    public long liveFromSeq() {
        return liveFromSeq;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof SubscriptionAck)) {
            return false;
        }
        SubscriptionAck that = (SubscriptionAck) other;
        return liveFromSeq == that.liveFromSeq
                && subscriptionId.equals(that.subscriptionId);
    }

    @Override
    public int hashCode() {
        return 31 * subscriptionId.hashCode() + (int) (liveFromSeq ^ (liveFromSeq >>> 32));
    }

    @Override
    public String toString() {
        return "SubscriptionAck[subscriptionId=" + subscriptionId
                + ", liveFromSeq=" + liveFromSeq + "]";
    }
}
