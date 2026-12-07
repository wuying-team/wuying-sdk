package com.aliyun.wuying.sdk.internal.cloudapi;

import com.aliyun.wuying.sdk.config.Logger;
import com.aliyun.wuying.sdk.internal.EndpointValidation;

import com.aliyun.wuying.sdk.model.BusinessException;
import java.net.URI;
import java.time.Duration;

/** Immutable POP AK/SK configuration. Browser proxy paths do not apply to the JVM. */
public final class CloudClientOptions {
    private final URI endpoint;
    private final String accessKeyId, accessKeySecret;
    private final Duration timeout;
    private final Logger logger;

    private CloudClientOptions(Builder builder) {
        endpoint = EndpointValidation.endpoint(builder.endpoint == null ? null : builder.endpoint.toString());
        accessKeyId = builder.accessKeyId;
        accessKeySecret = builder.accessKeySecret;
        timeout = builder.timeout;
        logger = builder.logger;
        if (accessKeyId == null || accessKeyId.trim().isEmpty()
                || accessKeySecret == null || accessKeySecret.trim().isEmpty()
                || timeout == null || timeout.isZero() || timeout.isNegative() || logger == null) {
            throw new BusinessException("INVALID_ARGUMENT", "not_started");
        }
    }

    public static Builder builder() { return new Builder(); }
    public URI getEndpoint() { return endpoint; }
    public String getAccessKeyId() { return accessKeyId; }
    public String getAccessKeySecret() { return accessKeySecret; }
    public Duration getTimeout() { return timeout; }
    public Logger getLogger() { return logger; }
    @Override public String toString() { return "CloudClientOptions[redacted]"; }

    public static final class Builder {
        private URI endpoint;
        private String accessKeyId, accessKeySecret;
        private Duration timeout = Duration.ofSeconds(30);
        private Logger logger = Logger.quiet();
        public Builder endpoint(URI value) { endpoint = value; return this; }
        public Builder accessKey(String id, String secret) {
            accessKeyId = id; accessKeySecret = secret; return this;
        }
        public Builder timeout(Duration value) { timeout = value; return this; }
        public Builder logger(Logger value) { logger = value; return this; }
        public CloudClientOptions build() { return new CloudClientOptions(this); }
    }
}
