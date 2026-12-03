package com.aliyun.wuying.sdk.internal.admin;

import java.util.Objects;

/**
 * One administrator durable publish.
 *
 * <p>The caller owns {@code clientMessageId}; the SDK never generates or replaces it. Re-submitting
 * this exact request is the J0 recovery path for an {@link PublishStatus#UNKNOWN} result.
 */
public final class PublishRequest {

    private final String targetUserId;
    private final String groupId;
    private final String clientMessageId;
    private final DurablePayload payload;

    public PublishRequest(
            String targetUserId,
            String groupId,
            String clientMessageId,
            DurablePayload payload) {
        if (AdminValues.isBlank(targetUserId)) {
            throw new IllegalArgumentException("targetUserId must not be blank");
        }
        GroupIds.requireVirtualGroup(groupId);
        if (AdminValues.isBlank(clientMessageId)) {
            throw new IllegalArgumentException("clientMessageId must not be blank");
        }
        this.targetUserId = targetUserId;
        this.groupId = groupId;
        this.clientMessageId = clientMessageId;
        this.payload = Objects.requireNonNull(payload, "payload");
    }

    public String targetUserId() {
        return targetUserId;
    }

    public String groupId() {
        return groupId;
    }

    public String clientMessageId() {
        return clientMessageId;
    }

    public DurablePayload payload() {
        return payload;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof PublishRequest)) {
            return false;
        }
        PublishRequest that = (PublishRequest) other;
        return targetUserId.equals(that.targetUserId)
                && groupId.equals(that.groupId)
                && clientMessageId.equals(that.clientMessageId)
                && payload.equals(that.payload);
    }

    @Override
    public int hashCode() {
        return Objects.hash(targetUserId, groupId, clientMessageId, payload);
    }

    @Override
    public String toString() {
        return "PublishRequest[targetUserId=" + targetUserId
                + ", groupId=" + groupId
                + ", clientMessageId=" + clientMessageId
                + ", payload=" + payload + "]";
    }
}
