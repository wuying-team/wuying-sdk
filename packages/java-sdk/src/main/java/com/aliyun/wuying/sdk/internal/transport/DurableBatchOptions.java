package com.aliyun.wuying.sdk.internal.transport;

import com.aliyun.wuying.sdk.model.BusinessException;

/** Immutable machine ordered-batch limits. Defaults and bounds match the Node SDK. */
public final class DurableBatchOptions {
    public final int waitMs,
            maxItems,
            maxRequestBytes,
            maxQueuedItems,
            maxQueuedBytes,
            maxGroups,
            maxInFlightGroups,
            maxRetriesPerConnection,
            retryInitialBackoffMs,
            retryMaxBackoffMs,
            claimLeaseMs;

    private DurableBatchOptions(Builder b) {
        waitMs = option(b.waitMs, 0, 5, 2);
        maxItems = option(b.maxItems, 1, 32, 32);
        maxRequestBytes = option(b.maxRequestBytes, 1, 192 * 1024, 192 * 1024);
        maxQueuedItems = option(b.maxQueuedItems, 1, 1024, 1024);
        maxQueuedBytes = option(b.maxQueuedBytes, 1, 32 * 1024 * 1024, 32 * 1024 * 1024);
        maxGroups = option(b.maxGroups, 1, 128, 128);
        // An omitted value retains Node's default of four even when maxGroups is smaller.
        maxInFlightGroups = option(b.maxInFlightGroups, 1, maxGroups, 4);
        maxRetriesPerConnection = option(b.maxRetriesPerConnection, 0, 5, 5);
        retryInitialBackoffMs = option(b.retryInitialBackoffMs, 1, 60_000, 100);
        retryMaxBackoffMs = option(b.retryMaxBackoffMs, retryInitialBackoffMs, 600_000, 2_000);
        claimLeaseMs = option(b.claimLeaseMs, 100, 600_000, 10_000);
    }

    private static int option(Integer value, int min, int max, int fallback) {
        if (value == null) return fallback;
        if (value < min || value > max)
            throw new BusinessException("INVALID_ARGUMENT", "not_started");
        return value;
    }

    public static Builder builder() {
        return new Builder();
    }

    public static final class Builder {
        private Integer waitMs,
                maxItems,
                maxRequestBytes,
                maxQueuedItems,
                maxQueuedBytes,
                maxGroups,
                maxInFlightGroups,
                maxRetriesPerConnection,
                retryInitialBackoffMs,
                retryMaxBackoffMs,
                claimLeaseMs;

        private Builder() {}

        public Builder waitMs(int value) {
            waitMs = value;
            return this;
        }

        public Builder maxItems(int value) {
            maxItems = value;
            return this;
        }

        public Builder maxRequestBytes(int value) {
            maxRequestBytes = value;
            return this;
        }

        public Builder maxQueuedItems(int value) {
            maxQueuedItems = value;
            return this;
        }

        public Builder maxQueuedBytes(int value) {
            maxQueuedBytes = value;
            return this;
        }

        public Builder maxGroups(int value) {
            maxGroups = value;
            return this;
        }

        public Builder maxInFlightGroups(int value) {
            maxInFlightGroups = value;
            return this;
        }

        public Builder maxRetriesPerConnection(int value) {
            maxRetriesPerConnection = value;
            return this;
        }

        public Builder retryInitialBackoffMs(int value) {
            retryInitialBackoffMs = value;
            return this;
        }

        public Builder retryMaxBackoffMs(int value) {
            retryMaxBackoffMs = value;
            return this;
        }

        public Builder claimLeaseMs(int value) {
            claimLeaseMs = value;
            return this;
        }

        public DurableBatchOptions build() {
            return new DurableBatchOptions(this);
        }
    }
}
