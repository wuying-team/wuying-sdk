package com.aliyun.wuying.sdk.internal.admin;

import java.util.Objects;

/**
 * Transport-level publish result. Adapters must return {@link PublishStatus#UNKNOWN} rather than
 * inventing a new id when the send outcome is indeterminate.
 */
public final class TransportPublishResult {

    private final PublishStatus status;
    private final String messageId;
    private final PublishRejection rejection;

    public TransportPublishResult(
            PublishStatus status,
            String messageId,
            PublishRejection rejection) {
        this.status = Objects.requireNonNull(status, "status");
        if (status == PublishStatus.REJECTED && rejection == null) {
            throw new IllegalArgumentException("REJECTED requires a rejection");
        }
        if (status != PublishStatus.REJECTED && rejection != null) {
            throw new IllegalArgumentException("rejection is only valid for REJECTED");
        }
        this.messageId = messageId;
        this.rejection = rejection;
    }

    public PublishStatus status() {
        return status;
    }

    public String messageId() {
        return messageId;
    }

    public PublishRejection rejection() {
        return rejection;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof TransportPublishResult)) {
            return false;
        }
        TransportPublishResult that = (TransportPublishResult) other;
        return status == that.status
                && Objects.equals(messageId, that.messageId)
                && Objects.equals(rejection, that.rejection);
    }

    @Override
    public int hashCode() {
        return Objects.hash(status, messageId, rejection);
    }

    @Override
    public String toString() {
        return "TransportPublishResult[status=" + status
                + ", messageId=" + messageId
                + ", rejection=" + rejection + "]";
    }
}
