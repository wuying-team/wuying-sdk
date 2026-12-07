import com.aliyun.wuying.sdk.*;
import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.SdkInfo;
import java.nio.file.*;
/** Packaging test only; no network, real credentials or SDK source directory is used. */
public final class ArtifactSmoke {
    public static void main(String[] args) throws Exception {
        Path directory=Files.createTempDirectory("wuying-artifact-");
        try(WuyingClient client=new WuyingClient(ClientOptions.builder().loginToken("fake").sessionId("fake").endUserId("fake").build(),SdkConfig.builder().dataPath(directory.resolve("store.db")).build()); CallContext context=CallContext.defaults()) {
            client.buildAgentManager(context); client.buildConversationManager(context); client.buildAttachmentManager(context); client.buildWorkspaceManager(context); client.buildSkillManager(context); client.buildCreditManager(context); client.buildRuntimeManager(context);
            if(!SdkInfo.client("standalone-host").path("sdkName").asText().equals("wuying-sdk-java") || SdkInfo.client("standalone-host").path("sdkVersion").asText().startsWith("HOST")) { throw new AssertionError("Host version leaked into SDK metadata"); }
            System.out.println("ARTIFACT_SMOKE_PASS java="+System.getProperty("java.specification.version")+" sdk="+SdkInfo.client("standalone-host").path("sdkVersion").asText());
        } finally { try(java.util.stream.Stream<Path> files=Files.walk(directory)) { files.sorted(java.util.Comparator.reverseOrder()).forEach(file -> { try { Files.delete(file); } catch(java.io.IOException e) { throw new IllegalStateException("Smoke cleanup failed"); } }); } }
    }
}
