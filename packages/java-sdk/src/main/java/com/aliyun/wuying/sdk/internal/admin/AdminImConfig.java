package com.aliyun.wuying.sdk.internal.admin;

import com.aliyun.wuying.sdk.internal.admin.GroupCursorStore;
import com.aliyun.wuying.sdk.model.BusinessException;
import java.net.URI;
import java.time.Duration;
import java.util.Locale;

/**
 * Immutable administrator IM endpoints and timeouts. Construction performs no network I/O.
 *
 * <p>Both endpoints are explicit HTTP service origins: HTTPS for remote services, or HTTP for
 * {@code 127.0.0.1} / {@code localhost} development services. Paths, credentials, queries and
 * fragments are rejected. The optional cursor store belongs to the caller and is not closed by
 * the SDK; omit it for operations that do not require durable subscriptions.
 */
public final class AdminImConfig {
    private final URI manageEndpoint;
    private final URI gatewayEndpoint;
    private final GroupCursorStore cursorStore;
    private final Duration connectTimeout;
    private final Duration readTimeout;

    private AdminImConfig(Builder builder) {
        manageEndpoint = endpoint(builder.manageEndpoint);
        gatewayEndpoint = endpoint(builder.gatewayEndpoint);
        connectTimeout = timeout(builder.connectTimeout, 30_000L);
        readTimeout = timeout(builder.readTimeout, 120_000L);
        cursorStore = builder.cursorStore;
    }

    public static Builder builder() {
        return new Builder();
    }

    public URI getManageEndpoint() {
        return manageEndpoint;
    }

    public URI getGatewayEndpoint() {
        return gatewayEndpoint;
    }

    public GroupCursorStore getCursorStore() {
        return cursorStore;
    }

    public Duration getConnectTimeout() {
        return connectTimeout;
    }

    public Duration getReadTimeout() {
        return readTimeout;
    }

    private static URI endpoint(URI value) {
        if (value == null || !value.isAbsolute() || value.isOpaque()) {
            throw invalid();
        }
        String scheme = value.getScheme().toLowerCase(Locale.ROOT);
        String host = value.getHost();
        String path = value.getRawPath();
        if ((!"https".equals(scheme) && !"http".equals(scheme))
                || value.getRawUserInfo() != null
                || value.getRawQuery() != null
                || value.getRawFragment() != null
                || (path != null && !path.isEmpty() && !"/".equals(path))
                || host == null
                || host.isEmpty()
                || ("http".equals(scheme)
                        && !"127.0.0.1".equals(host)
                        && !"localhost".equalsIgnoreCase(host))
                || value.getPort() == 0
                || value.getPort() > 65535) {
            throw invalid();
        }
        return URI.create(scheme + "://" + value.getRawAuthority());
    }

    private static Duration timeout(Duration value, long maxMillis) {
        if (value == null) {
            throw invalid();
        }
        long millis;
        try {
            millis = value.toMillis();
        } catch (ArithmeticException failure) {
            throw invalid();
        }
        if (millis < 1 || millis > maxMillis) {
            throw invalid();
        }
        return value;
    }

    private static BusinessException invalid() {
        return new BusinessException("INVALID_ARGUMENT", "not_started");
    }

    @Override
    public String toString() {
        return "AdminImConfig[redacted]";
    }

    public static final class Builder {
        private URI manageEndpoint;
        private URI gatewayEndpoint;
        private GroupCursorStore cursorStore;
        private Duration connectTimeout = Duration.ofSeconds(5);
        private Duration readTimeout = Duration.ofSeconds(30);

        public Builder manageEndpoint(URI value) {
            manageEndpoint = value;
            return this;
        }

        public Builder gatewayEndpoint(URI value) {
            gatewayEndpoint = value;
            return this;
        }

        public Builder cursorStore(GroupCursorStore value) {
            cursorStore = value;
            return this;
        }

        public Builder connectTimeout(Duration value) {
            connectTimeout = value;
            return this;
        }

        public Builder readTimeout(Duration value) {
            readTimeout = value;
            return this;
        }

        public AdminImConfig build() {
            return new AdminImConfig(this);
        }
    }
}
