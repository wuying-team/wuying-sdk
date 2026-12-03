package com.aliyun.wuying.sdk.internal.admin;

import java.util.Objects;

/**
 * Publish outcome plus the exact original request.
 *
 * <p>For {@link PublishStatus#UNKNOWN}, callers should persist {@link #request()} and later
 * re-submit that same object unchanged. The SDK does not auto-retry with a new id.
 */
public final class PublishReceipt {

    private final PublishStatus status;
    private final PublishRequest request;
    private final String messageId;
    private final PublishRejection rejection;

    public PublishReceipt(
            PublishStatus status,
            PublishRequest request,
            String messageId,
            PublishRejection rejection) {
        this.status = Objects.requireNonNull(status, "status");
        this.request = Objects.requireNonNull(request, "request");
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

    public PublishRequest request() {
        return request;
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
        if (!(other instanceof PublishReceipt)) {
            return false;
        }
        PublishReceipt that = (PublishReceipt) other;
        return status == that.status
                && request.equals(that.request)
                && Objects.equals(messageId, that.messageId)
                && Objects.equals(rejection, that.rejection);
    }

    @Override
    public int hashCode() {
        return Objects.hash(status, request, messageId, rejection);
    }

    @Override
    public String toString() {
        return "PublishReceipt[status=" + status
                + ", request=" + request
                + ", messageId=" + messageId
                + ", rejection=" + rejection + "]";
    }
}
