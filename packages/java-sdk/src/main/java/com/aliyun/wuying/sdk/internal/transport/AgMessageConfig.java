package com.aliyun.wuying.sdk.internal.transport;

import com.aliyun.wuying.sdk.config.SdkConfig;
import com.aliyun.wuying.sdk.model.BusinessException;

import java.net.URI;

/** Explicit host identity and link policy. Server authorization remains authoritative. */
public final class AgMessageConfig {
    public enum Role {
        HUMAN,
        MACHINE
    }

    public enum ReceiveMode {
        FULL,
        PUBLISH_ONLY
    }

    public final URI gateway;
    public final SdkConfig sdk;
    public final Role role;
    public final ReceiveMode receiveMode;
    public final boolean disableGroupMessage, disableControlRelay, acceptSyncRequests, durableBatch;
    public final DurableBatchOptions durableBatchOptions;
    public final String runForm;

    private AgMessageConfig(Builder b) {
        try {
            gateway = URI.create(b.gateway);
        } catch (RuntimeException e) {
            throw invalid();
        }
        if (!"https".equals(gateway.getScheme())
                || gateway.getHost() == null
                || gateway.getUserInfo() != null
                || gateway.getQuery() != null
                || gateway.getFragment() != null
                || !gateway.getPath().matches("/?")
                || b.sdk == null
                || b.role == null
                || b.receiveMode == null
                || b.disableGroupMessage && b.disableControlRelay) {
            throw invalid();
        }
        durableBatch = b.durableBatch == null ? b.role == Role.MACHINE : b.durableBatch;
        if (durableBatch && b.role != Role.MACHINE) throw invalid();
        durableBatchOptions = durableBatch
                ? b.durableBatchOptions == null ? DurableBatchOptions.builder().build() : b.durableBatchOptions
                : null;
        sdk = b.sdk;
        role = b.role;
        receiveMode = b.receiveMode;
        disableGroupMessage = b.disableGroupMessage;
        disableControlRelay = b.disableControlRelay;
        acceptSyncRequests = b.acceptSyncRequests;
        runForm =
                b.runForm == null
                        ? role == Role.MACHINE ? "agent_gateway" : "mindcenter"
                        : b.runForm;
        if (!java.util.Arrays.asList("web", "agent_gateway", "mindcenter").contains(runForm)
                || role == Role.MACHINE && !runForm.equals("agent_gateway")
                || role == Role.HUMAN && runForm.equals("agent_gateway")) {
            throw invalid();
        }
    }

    private static BusinessException invalid() {
        return new BusinessException("INVALID_ARGUMENT", "not_started");
    }

    public static Builder builder(String gateway) {
        return new Builder(gateway);
    }

    public static final class Builder {
        private final String gateway;
        private SdkConfig sdk = SdkConfig.builder().build();
        private Role role = Role.HUMAN;
        private ReceiveMode receiveMode = ReceiveMode.FULL;
        private boolean disableGroupMessage, disableControlRelay, acceptSyncRequests;
        private String runForm;
        private Boolean durableBatch;
        private DurableBatchOptions durableBatchOptions;

        private Builder(String gateway) {
            this.gateway = gateway;
        }

        public Builder sdk(SdkConfig value) {
            sdk = value;
            return this;
        }

        public Builder role(Role value) {
            role = value;
            return this;
        }

        public Builder receiveMode(ReceiveMode value) {
            receiveMode = value;
            return this;
        }

        public Builder runForm(String value) {
            runForm = value;
            return this;
        }

        public Builder disableGroupMessage(boolean value) {
            disableGroupMessage = value;
            return this;
        }

        public Builder disableControlRelay(boolean value) {
            disableControlRelay = value;
            return this;
        }

        public Builder durableBatch(boolean value) {
            durableBatch = value;
            durableBatchOptions = null;
            return this;
        }

        public Builder durableBatch(DurableBatchOptions value) {
            if (value == null) throw invalid();
            durableBatch = true;
            durableBatchOptions = value;
            return this;
        }

        public Builder acceptSyncRequests(boolean value) {
            acceptSyncRequests = value;
            return this;
        }

        public AgMessageConfig build() {
            return new AgMessageConfig(this);
        }
    }
}
