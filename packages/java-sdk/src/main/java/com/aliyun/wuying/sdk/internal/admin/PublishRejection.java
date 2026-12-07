package com.aliyun.wuying.sdk.internal.admin;

import java.util.Objects;

public final class PublishRejection {

    private final PublishRejectionCode code;
    private final String message;
    private final boolean retryable;

    public PublishRejection(PublishRejectionCode code, String message, boolean retryable) {
        this.code = Objects.requireNonNull(code, "code");
        this.message = Objects.requireNonNull(message, "message");
        this.retryable = retryable;
    }

    public PublishRejectionCode code() {
        return code;
    }

    public String message() {
        return message;
    }

    public boolean retryable() {
        return retryable;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof PublishRejection)) {
            return false;
        }
        PublishRejection that = (PublishRejection) other;
        return retryable == that.retryable
                && code == that.code
                && message.equals(that.message);
    }

    @Override
    public int hashCode() {
        return Objects.hash(code, message, retryable);
    }

    @Override
    public String toString() {
        return "PublishRejection[code=" + code
                + ", message=" + message
                + ", retryable=" + retryable + "]";
    }
}
