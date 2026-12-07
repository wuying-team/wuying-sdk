package com.aliyun.wuying.sdk.config;

import com.aliyun.wuying.sdk.internal.admin.AdminImConfig;

import com.aliyun.wuying.sdk.model.BusinessException;

import java.net.URI;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.time.Duration;

/** Immutable environment configuration; one database belongs to one Client. */
public final class SdkConfig {
    private final String clientId;
    private final String readinessMode;
    private final URI appStreamEndpoint, skillEndpoint, salesEndpoint;
    private final Path dataPath;
    private final Duration timeout, directoryReconcileInterval;
    private final Duration authCodeRefreshInterval, loginTokenDefaultExpiry;
    private final int maxRetries;
    private final Logger logger;
    private final int readyGroupLimit, relayMaxDataBytes;
    private final boolean waitForAllGroups, streamingEnabled, relayRequestDiagnostics;
    private final String accessKeyId, accessKeySecret;
    private final AdminImConfig adminIm;

    private SdkConfig(Builder b) {
        clientId = b.clientId;
        readinessMode = b.readinessMode;
        if (!java.util.Arrays.asList("legacy", "scoped").contains(readinessMode)) invalid();
        if (clientId == null || clientId.isEmpty() || clientId.length() > 128) {
            invalid();
        }
        for (int i = 0; i < clientId.length(); i++) {
            if (clientId.charAt(i) < 33 || clientId.charAt(i) > 126) {
                invalid();
            }
        }
        appStreamEndpoint = endpoint(b.appStreamEndpoint);
        skillEndpoint = endpoint(b.skillEndpoint);
        salesEndpoint = endpoint(b.salesEndpoint);
        if (b.dataPath == null
                || b.timeout == null
                || b.timeout.isNegative()
                || b.timeout.isZero()) {
            invalid();
        }
        dataPath = b.dataPath.toAbsolutePath().normalize();
        timeout = b.timeout;
        if (b.authCodeRefreshInterval == null || b.authCodeRefreshInterval.isNegative()
                || b.authCodeRefreshInterval.isZero() || b.loginTokenDefaultExpiry == null
                || b.loginTokenDefaultExpiry.isNegative() || b.loginTokenDefaultExpiry.isZero()
                || b.maxRetries < 0 || b.logger == null) invalid();
        authCodeRefreshInterval = b.authCodeRefreshInterval;
        loginTokenDefaultExpiry = b.loginTokenDefaultExpiry;
        maxRetries = b.maxRetries;
        logger = b.logger;
        if (b.directoryReconcileInterval == null
                || b.directoryReconcileInterval.isNegative()
                || b.directoryReconcileInterval.isZero()) invalid();
        directoryReconcileInterval = b.directoryReconcileInterval;
        readyGroupLimit = b.readyGroupLimit == 0 ? 5 : b.readyGroupLimit;
        relayMaxDataBytes = b.relayMaxDataBytes == 0 ? 10485760 : b.relayMaxDataBytes;
        if (readyGroupLimit < 1
                || readyGroupLimit > 100
                || relayMaxDataBytes < 1
                || relayMaxDataBytes > 10485760
                || (b.accessKeyId == null) != (b.accessKeySecret == null)) {
            invalid();
        }
        waitForAllGroups = b.waitForAllGroups;
        if (readinessMode.equals("scoped") && waitForAllGroups) invalid();
        streamingEnabled = b.streamingEnabled;
        relayRequestDiagnostics = b.relayRequestDiagnostics;
        accessKeyId = b.accessKeyId;
        accessKeySecret = b.accessKeySecret;
        adminIm = b.adminIm;
    }

    static URI endpoint(String text) {
        return com.aliyun.wuying.sdk.internal.EndpointValidation.endpoint(text);
    }

    private static void invalid() {
        throw new BusinessException("INVALID_ARGUMENT", "not_started");
    }

    public static Builder builder() {
        return new Builder();
    }

    public boolean isScopedReadiness() {
        return readinessMode.equals("scoped");
    }

    public String getReadinessMode() {
        return readinessMode;
    }

    public String getClientId() {
        return clientId;
    }

    public URI getAppStreamEndpoint() {
        return appStreamEndpoint;
    }

    public URI getSkillEndpoint() {
        return skillEndpoint;
    }

    public URI getSalesEndpoint() {
        return salesEndpoint;
    }

    public Path getDataPath() {
        return dataPath;
    }

    public Duration getTimeout() {
        return timeout;
    }

    public int getMaxRetries() { return maxRetries; }
    public Logger getLogger() { return logger; }
    public Duration getRetryBaseDelay() { return Duration.ofMillis(200); }
    public Duration getRetryMaxDelay() { return Duration.ofSeconds(5); }
    public Duration getAuthCodeRefreshInterval() { return authCodeRefreshInterval; }
    public Duration getLoginTokenDefaultExpiry() { return loginTokenDefaultExpiry; }

    public Duration getDirectoryReconcileInterval() {
        return directoryReconcileInterval;
    }

    public int getReadyGroupLimit() {
        return readyGroupLimit;
    }

    public boolean isWaitForAllGroups() {
        return waitForAllGroups;
    }

    public boolean isStreamingEnabled() {
        return streamingEnabled;
    }

    public boolean isRelayRequestDiagnostics() { return relayRequestDiagnostics; }

    public int getRelayMaxDataBytes() {
        return relayMaxDataBytes;
    }

    public String getAccessKeyId() {
        return accessKeyId;
    }

    public String getAccessKeySecret() {
        return accessKeySecret;
    }

    /** @hidden Internal IM assembly, outside the customer API. */
    public AdminImConfig getAdminIm() {
        return adminIm;
    }

    @Override
    public String toString() {
        return "SdkConfig[redacted]";
    }

    public static final class Builder {
        private String readinessMode = "legacy";
        private String clientId = "sdk-client";
        private String appStreamEndpoint = "https://appstream-center.cn-shanghai.aliyuncs.com";
        private String skillEndpoint = "https://ecd.cn-shanghai.aliyuncs.com";
        private String salesEndpoint = "https://ecd.cn-shanghai.aliyuncs.com";
        private Path dataPath =
                Paths.get(
                        System.getProperty("user.home"),
                        ".cache",
                        "wuying-sdk-java",
                        "business.db");
        private Duration timeout = Duration.ofSeconds(30),
                directoryReconcileInterval = Duration.ofMinutes(30);
        private Duration authCodeRefreshInterval = Duration.ofMinutes(30),
                loginTokenDefaultExpiry = Duration.ofHours(2);
        private int maxRetries = 3;
        private Logger logger = Logger.quiet();
        private int readyGroupLimit, relayMaxDataBytes;
        private boolean waitForAllGroups, streamingEnabled;
        private boolean relayRequestDiagnostics = true;
        private String accessKeyId, accessKeySecret;
        private AdminImConfig adminIm;

        /** @hidden Internal IM assembly, outside the customer API. */
        public Builder adminIm(AdminImConfig value) {
            if (value == null) {
                invalid();
            }
            adminIm = value;
            return this;
        }

        public Builder directoryReconcileInterval(Duration value) {
            directoryReconcileInterval = value;
            return this;
        }

        public Builder readinessMode(String value) {
            readinessMode = value;
            return this;
        }

        public Builder clientId(String v) {
            clientId = v;
            return this;
        }

        public Builder appStreamEndpoint(String v) {
            appStreamEndpoint = v;
            return this;
        }

        public Builder skillEndpoint(String v) {
            skillEndpoint = v;
            return this;
        }

        public Builder salesEndpoint(String v) {
            salesEndpoint = v;
            return this;
        }

        public Builder dataPath(Path v) {
            dataPath = v;
            return this;
        }

        public Builder timeout(Duration v) {
            timeout = v;
            return this;
        }

        /** Total attempts for supported safe cloud reads; writes are never retried automatically. */
        public Builder maxRetries(int value) { maxRetries = value; return this; }
        public Builder logger(Logger value) { logger = value; return this; }
        public Builder authCodeRefreshInterval(Duration value) {
            authCodeRefreshInterval = value; return this;
        }
        public Builder loginTokenDefaultExpiry(Duration value) {
            loginTokenDefaultExpiry = value; return this;
        }

        public Builder readyGroupLimit(int v) {
            readyGroupLimit = v;
            return this;
        }

        public Builder waitForAllGroups(boolean v) {
            waitForAllGroups = v;
            return this;
        }

        public Builder streamingEnabled(boolean v) {
            streamingEnabled = v;
            return this;
        }

        public Builder relayRequestDiagnostics(boolean value) {
            relayRequestDiagnostics = value;
            return this;
        }

        public Builder relayMaxDataBytes(int v) {
            relayMaxDataBytes = v;
            return this;
        }

        public Builder accessKey(String id, String secret) {
            accessKeyId = id;
            accessKeySecret = secret;
            return this;
        }

        public SdkConfig build() {
            return new SdkConfig(this);
        }
    }
}
