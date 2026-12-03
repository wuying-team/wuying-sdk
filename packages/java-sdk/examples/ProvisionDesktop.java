import com.aliyun.wuying.sdk.model.Runtime;
import com.aliyun.wuying.sdk.*;
import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.model.*;
import java.time.Duration;
import java.util.Collections;

/** Trusted-server example. Running main creates billable cloud resources. */
public final class ProvisionDesktop {
    private static String required(String name) {
        String value=System.getenv(name);if(value==null||value.trim().isEmpty())throw new IllegalArgumentException("Missing "+name);return value;
    }
    public static void main(String[] args) throws Exception {
        String region=System.getenv("WUYING_REGION_ID"),userId=required("WUYING_END_USER_ID");
        if(region==null||region.isEmpty())region="cn-shanghai";
        ClientOptions options=ClientOptions.builder().accessKey(required("ALIBABA_CLOUD_ACCESS_KEY_ID"),required("ALIBABA_CLOUD_ACCESS_KEY_SECRET")).build();
        try(WuyingClient admin=new WuyingClient(options);CallContext context=CallContext.withTimeout(Duration.ofMinutes(10))) {
            CreateDesktopsRequest request=new CreateDesktopsRequest();request.regionId=region;request.officeSiteId=System.getenv("WUYING_OFFICE_SITE_ID");
            request.bundleId=System.getenv("WUYING_BUNDLE_ID");request.endUserIds=Collections.singletonList(userId);request.amount=1;request.chargeType="PostPaid";
            CreateDesktopsResponse created=admin.create(request,context).toCompletableFuture().get();
            // Persist recovery coordinates; resume wait rather than issuing another create.
            System.out.println("desktopIds="+created.desktopIds+" requestId="+created.requestId+" orderId="+created.orderId);
            WaitDesktopsRequest waiting=new WaitDesktopsRequest();waiting.regionId=region;waiting.desktopIds=created.desktopIds;
            admin.wait(waiting,context).toCompletableFuture().get();
            GetAuthCodeParams params=new GetAuthCodeParams();params.endUserId=userId;
            GetAuthCodeResponse ticket=admin.getAuthCode(params,context).toCompletableFuture().get();
            // Login region belongs to the authentication service, not the desktop region.
            try(WuyingClient user=new WuyingClient(ClientOptions.builder().authCode(ticket.authCode).build())) {
                Page<Runtime> runtimes=user.buildRuntimeManager(context).listRuntimes(context).toCompletableFuture().get();
                System.out.println("runtimeCount="+runtimes.items.size());
                // Continue through this user's Agent/Conversation managers for an authorized online Runtime.
            }
        }
    }
}
