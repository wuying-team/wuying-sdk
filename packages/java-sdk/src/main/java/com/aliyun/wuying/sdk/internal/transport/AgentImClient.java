package com.aliyun.wuying.sdk.internal.transport;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.admin.AdminImClient;
import com.aliyun.wuying.sdk.model.BusinessException;
import java.util.function.Function;

/** Internal IM integration port. Adapters retain their protocol and state owners. */
public interface AgentImClient extends AutoCloseable {
    default Messaging messaging(CallContext context) {
        throw new BusinessException("UNSUPPORTED", "not_started");
    }

    default AdminImClient administrator() {
        throw new BusinessException("UNSUPPORTED", "not_started");
    }

    boolean isAdministrator();

    @Override
    void close();

    /** Reuses the business service's one existing member connection and replica. */
    static AgentImClient member(Function<CallContext, Messaging> existing) {
        return new AgentImClient() {
            public Messaging messaging(CallContext context) { return existing.apply(context); }
            public boolean isAdministrator() { return false; }
            public void close() { /* Member resources remain owned by BusinessService. */ }
        };
    }

    static AgentImClient administrator(AdminImClient client) {
        return new AgentImClient() {
            public AdminImClient administrator() { return client; }
            public boolean isAdministrator() { return true; }
            public void close() { client.close(); }
        };
    }
}
