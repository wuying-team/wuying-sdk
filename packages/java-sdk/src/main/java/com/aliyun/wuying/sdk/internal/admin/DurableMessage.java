package com.aliyun.wuying.sdk.internal.admin;

import java.util.Objects;

/**
 * A persisted durable message from an {@code agv_} virtual group.
 *
 * <p>{@code seq} is the per-group ordering and cursor key. {@code messageId} is the caller-facing
 * idempotency key for business processing.
 */
public final class DurableMessage {

    private final String groupId;
    private final long seq;
    private final String messageId;
    private final DurablePayload payload;

    public DurableMessage(String groupId, long seq, String messageId, DurablePayload payload) {
        GroupIds.requireVirtualGroup(groupId);
        if (seq < 1) {
            throw new IllegalArgumentException("seq must be >= 1");
        }
        if (AdminValues.isBlank(messageId)) {
            throw new IllegalArgumentException("messageId must not be blank");
        }
        this.groupId = groupId;
        this.seq = seq;
        this.messageId = messageId;
        this.payload = Objects.requireNonNull(payload, "payload");
    }

    public DurableMessage(String groupId, long seq, String messageId, byte[] data) {
        this(groupId, seq, messageId, new DurablePayload(data));
    }

    public String groupId() {
        return groupId;
    }

    public long seq() {
        return seq;
    }

    public String messageId() {
        return messageId;
    }

    public DurablePayload payload() {
        return payload;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof DurableMessage)) {
            return false;
        }
        DurableMessage that = (DurableMessage) other;
        return seq == that.seq
                && groupId.equals(that.groupId)
                && messageId.equals(that.messageId)
                && payload.equals(that.payload);
    }

    @Override
    public int hashCode() {
        return Objects.hash(groupId, seq, messageId, payload);
    }

    @Override
    public String toString() {
        return "DurableMessage[groupId=" + groupId
                + ", seq=" + seq
                + ", messageId=" + messageId
                + ", payload=" + payload + "]";
    }
}
