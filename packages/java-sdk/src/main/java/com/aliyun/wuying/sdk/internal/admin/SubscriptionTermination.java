package com.aliyun.wuying.sdk.internal.admin;

import java.util.Objects;

public final class SubscriptionTermination {

    private final SubscriptionTerminationReason reason;
    private final String detail;

    public SubscriptionTermination(SubscriptionTerminationReason reason, String detail) {
        this.reason = Objects.requireNonNull(reason, "reason");
        this.detail = detail == null ? "" : detail;
    }

    public SubscriptionTerminationReason reason() {
        return reason;
    }

    public String detail() {
        return detail;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof SubscriptionTermination)) {
            return false;
        }
        SubscriptionTermination that = (SubscriptionTermination) other;
        return reason == that.reason && detail.equals(that.detail);
    }

    @Override
    public int hashCode() {
        return Objects.hash(reason, detail);
    }

    @Override
    public String toString() {
        return "SubscriptionTermination[reason=" + reason + ", detail=" + detail + "]";
    }
}
