package com.aliyun.wuying.sdk.internal.admin;

import java.util.Objects;

/**
 * An opaque administrator token. The SDK never decodes permissions from it.
 *
 * <p>The value is intentionally redacted from {@link #toString()}; callers must not log
 * {@link #value()} or place it in message payloads, cursors or URLs.
 */
public final class AdminToken {

    private final String value;

    public AdminToken(String value) {
        Objects.requireNonNull(value, "value");
        if (AdminValues.isBlank(value)) {
            throw new IllegalArgumentException("token value must not be blank");
        }
        this.value = value;
    }

    public static AdminToken of(String value) {
        return new AdminToken(value);
    }

    public String value() {
        return value;
    }

    @Override
    public boolean equals(Object other) {
        if (this == other) {
            return true;
        }
        if (!(other instanceof AdminToken)) {
            return false;
        }
        return value.equals(((AdminToken) other).value);
    }

    @Override
    public int hashCode() {
        return value.hashCode();
    }

    @Override
    public String toString() {
        return "AdminToken[REDACTED]";
    }
}
