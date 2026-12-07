package com.aliyun.wuying.sdk.internal;

import com.aliyun.wuying.sdk.config.SdkConfig;
import com.aliyun.wuying.sdk.internal.admin.AdminImConfig;
import com.aliyun.wuying.sdk.internal.admin.AdminTransport;
import com.aliyun.wuying.sdk.internal.admin.HttpAdminTransport;
import com.aliyun.wuying.sdk.internal.http.HttpRpc;
import com.aliyun.wuying.sdk.internal.transport.*;

/** Internal dependency seam for deterministic peers; production has no trust-all switch. */
public class ClientEnvironment {
    public AdminTransport adminTransport(AdminImConfig config) {
        return new HttpAdminTransport(config.getManageEndpoint(), config.getGatewayEndpoint(),
                config.getConnectTimeout(), config.getReadTimeout());
    }
    public HttpRpc http(SdkConfig config, Lifetime lifetime) { return new HttpRpc(config.getTimeout(), lifetime); }
    public FrameLink.Dialer dialer() { return SocketConnection::connect; }
}
