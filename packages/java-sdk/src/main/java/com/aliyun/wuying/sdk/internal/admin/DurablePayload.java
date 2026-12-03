package com.aliyun.wuying.sdk.internal.admin;

import java.util.Arrays;
import java.util.Objects;

/**
 * Opaque durable message data. Content format is a not-yet-frozen IM contract; this SDK treats it
 * as bytes and never parses or rewrites it.
 */
public final class DurablePayload {

    private final byte[] data;

    public DurablePayload(byte[] data) {
        Objects.requireNonNull(data, "data");
        this.data = data.clone();
    }

    public byte[] data() {
        return data.clone();
    }

    public int size() {
        return data.length;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof DurablePayload)) {
            return false;
        }
        DurablePayload that = (DurablePayload) other;
        return Arrays.equals(data, that.data);
    }

    @Override
    public int hashCode() {
        return Arrays.hashCode(data);
    }

    @Override
    public String toString() {
        return "DurablePayload[size=" + data.length + "]";
    }
}
