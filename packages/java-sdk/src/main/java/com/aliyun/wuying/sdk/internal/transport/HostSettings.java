package com.aliyun.wuying.sdk.internal.transport;

import com.aliyun.wuying.sdk.internal.transport.AgMessageConfig;
import com.aliyun.wuying.sdk.internal.transport.DurableBatchOptions;

/** Internal role policy; defaults are the root business Client's human/full links. */
public final class HostSettings {
    public String identity = "human", runForm = "mindcenter";
    public boolean receive = true, group = true, relay = true, accept, durableBatch;
    public DurableBatchOptions durableBatchOptions;

    public HostSettings() {}

    public HostSettings(AgMessageConfig config) {
        identity = config.role == AgMessageConfig.Role.MACHINE ? "desktop" : "human";
        runForm = config.runForm;
        receive = config.receiveMode == AgMessageConfig.ReceiveMode.FULL;
        group = !config.disableGroupMessage;
        relay = !config.disableControlRelay;
        accept = config.acceptSyncRequests;
        durableBatch = config.durableBatch;
        durableBatchOptions = config.durableBatchOptions;
    }

    public boolean onDemand(boolean waitAll) {
        return receive && identity.equals("human") && !waitAll;
    }
}
