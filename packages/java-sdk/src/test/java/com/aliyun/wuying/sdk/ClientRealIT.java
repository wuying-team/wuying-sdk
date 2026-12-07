package com.aliyun.wuying.sdk;
import com.aliyun.wuying.sdk.model.Runtime;
import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.manager.*;
import com.aliyun.wuying.sdk.model.*;
import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.fasterxml.jackson.databind.JsonNode;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import java.nio.file.*;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import static org.junit.jupiter.api.Assertions.*;
/** Explicit opt-in. Uses the same local Shell login tuple as the JS V3 demo; never prints it. */
class ClientRealIT {
    @TempDir Path temp;
    @Test void realCloudDirectoryAndAuthorizedGatewayProducts() throws Exception {
        assertEquals("true",System.getProperty("wuying.realE2e"),"real-e2e profile required");
        String file = System.getenv("WUYING_DEMO_LOGIN_FILE"); Path path = file == null ? Paths.get(System.getProperty("user.home"),"Library/Application Support/com.mindcenter.shell/auth/auth.json") : Paths.get(file);
        if (!Files.isRegularFile(path)) { fail("JS demo login file unavailable; configure WUYING_DEMO_LOGIN_FILE"); }
        JsonNode credential = Json.parse(Files.readAllBytes(path)).path("credential");
        ClientOptions options = ClientOptions.builder().loginToken(credential.path("login").path("accessToken").asText()).sessionId(credential.path("login").path("sessionId").asText()).endUserId(credential.path("principal").path("end_user_id").asText()).build();
        SdkConfig.Builder builder = SdkConfig.builder().clientId("java-sdk-validation").dataPath(temp.resolve("real.db")).timeout(Duration.ofSeconds(45));
        String endpoint = System.getenv("WUYING_APPSTREAM_ENDPOINT"); if (endpoint != null) { builder.appStreamEndpoint(endpoint); }
        try (WuyingClient client = new WuyingClient(options,builder.build()); CallContext ctx = CallContext.withTimeout(Duration.ofSeconds(90))) {
            AgentManager agents = client.buildAgentManager(ctx); List<Runtime> runtimes = client.buildRuntimeManager(ctx).listRuntimes(ctx).toCompletableFuture().get(50,TimeUnit.SECONDS).items;
            assertFalse(runtimes.isEmpty(),"No authorized Runtime"); String wanted = System.getenv("WUYING_RUNTIME_ID"); List<Agent> products = null; String lastCode="NO_MATCHING_RUNTIME"; int checked=0;
            for (Runtime runtime : runtimes) { if (wanted != null && !wanted.equals(runtime.runtimeId)) { continue; } RuntimeRef ref = new RuntimeRef(); ref.runtimeId = runtime.runtimeId; checked++; try { products = agents.listAgents(ref,ctx).toCompletableFuture().get(50,TimeUnit.SECONDS).items; if(products!=null && !products.isEmpty()) { break; } } catch(ExecutionException e) { lastCode=BusinessService.unwrap(e).getCode(); if(!Arrays.asList("PEER_OFFLINE","LOCAL_OFFLINE","TIMEOUT").contains(lastCode)) { throw e; } } }
            assertNotNull(products,"No online authorized Runtime: discovered="+runtimes.size()+" checked="+checked+" lastCode="+lastCode); assertFalse(products.isEmpty(),"Gateway product directory empty");
            System.out.println("REAL_READ_SMOKE_PASS runtimes="+runtimes.size()+" products="+products.size());
        } catch (ExecutionException e) { BusinessException failure = BusinessService.unwrap(e); fail("REAL_READ_SMOKE_FAILED code="+failure.getCode()+" outcome="+failure.getOutcome()); }
    }
}
