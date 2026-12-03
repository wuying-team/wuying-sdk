package com.aliyun.wuying.sdk;
import com.aliyun.wuying.sdk.model.Runtime;
import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.manager.*;
import com.aliyun.wuying.sdk.model.*;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import static org.junit.jupiter.api.Assertions.*;
import static com.aliyun.wuying.sdk.ClientFakeIT.get;
class RuntimeManagerFakeIT {
    @TempDir Path directory;
    @Test void discoveryUsesRootServiceAndCloseLifetime() throws Exception {
        try (ClientFakeIT.Peer peer = new ClientFakeIT.Peer();
             WuyingClient client = new WuyingClient(
                 ClientOptions.builder().loginToken("fixture").sessionId("session").endUserId("end-user").build(),
                 SdkConfig.builder().appStreamEndpoint(peer.server.url("/").toString()).dataPath(directory.resolve("runtime.db")).build(),
                 peer.environment());
             CallContext ctx = CallContext.defaults()) {
            RuntimeManager runtimes = client.buildRuntimeManager(ctx);
            AgentManager agents = client.buildAgentManager(ctx);
            List<Runtime> current = get(runtimes.listRuntimes(ctx)).items;
            List<Runtime> repeated = get(runtimes.listRuntimes(ctx)).items;
            assertEquals(current.get(0).runtimeId, repeated.get(0).runtimeId);
            assertThrows(NoSuchMethodException.class, () -> AgentManager.class.getMethod("listRuntimes", CallContext.class));
            assertThrows(ClassNotFoundException.class, () -> Class.forName("com.aliyun.wuying.sdk.manager.CloudAgentManager"));
            assertThrows(ClassNotFoundException.class, () -> Class.forName("com.aliyun.wuying.sdk.model.RuntimeSummary"));
            RuntimeRef ref = new RuntimeRef(); ref.runtimeId = current.get(0).runtimeId;
            assertEquals(get(runtimes.getHostCapabilities(ref, ctx)).projection.generation,
                         get(runtimes.getHostCapabilities(ref, ctx)).projection.generation);
            client.close();
            assertThrows(Exception.class, () -> get(runtimes.listRuntimes(ctx)));
        }
    }
}
