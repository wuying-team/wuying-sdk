package example;
import com.aliyun.wuying.sdk.*;
import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.manager.*;
import com.aliyun.wuying.sdk.model.*;
import java.nio.file.Paths;
import java.time.Duration;
import java.util.concurrent.*;
/** Host injects credentials. This read-only example never opens a conversation or sends a message. */
public final class BasicExample {
    public static void main(String[] args) throws Exception {
        ClientOptions.Builder login=ClientOptions.builder(); String code=System.getenv("WUYING_AUTH_CODE");
        if(code!=null && !code.trim().isEmpty()) { login.authCode(code); }
        else { login.loginToken(required("WUYING_LOGIN_TOKEN")).sessionId(required("WUYING_SESSION_ID")).endUserId(required("WUYING_END_USER_ID")); }
        SdkConfig.Builder config=SdkConfig.builder().clientId("java-example"); String db=System.getenv("WUYING_DATA_PATH"); if(db!=null) { config.dataPath(Paths.get(db)); }
        try(WuyingClient client=new WuyingClient(login.build(),config.build()); CallContext ctx=CallContext.withTimeout(Duration.ofSeconds(60))) {
            RuntimeManager runtimes=client.buildRuntimeManager(ctx); System.out.println("Authorized runtimes: "+runtimes.listRuntimes(ctx).toCompletableFuture().get(35,TimeUnit.SECONDS).size());
            String runtime=System.getenv("WUYING_RUNTIME_ID"); if(runtime!=null) { RuntimeRef ref=new RuntimeRef(); ref.runtimeId=runtime; System.out.println("Gateway products: "+client.buildAgentManager(ctx).listAgents(ref,ctx).toCompletableFuture().get(35,TimeUnit.SECONDS).size()); }
        } catch(ExecutionException e) { Throwable error=e.getCause(); if(error instanceof BusinessException) { BusinessException business=(BusinessException)error; throw new IllegalStateException(business.getCode()+"/"+business.getOutcome()); } throw new IllegalStateException("SDK operation failed"); }
    }
    private static String required(String key) { String value=System.getenv(key); if(value==null || value.trim().isEmpty()) { throw new IllegalArgumentException("Missing "+key); } return value; }
}
