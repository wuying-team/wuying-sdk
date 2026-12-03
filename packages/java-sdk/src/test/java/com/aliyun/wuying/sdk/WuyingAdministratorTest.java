package com.aliyun.wuying.sdk;

import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.internal.admin.AdminToken;
import com.aliyun.wuying.sdk.internal.admin.AdminAuthentication;
import com.aliyun.wuying.sdk.internal.admin.AdminImConfig;
import com.aliyun.wuying.sdk.config.ClientOptions;
import com.aliyun.wuying.sdk.config.SdkConfig;
import com.aliyun.wuying.sdk.internal.ClientEnvironment;
import com.aliyun.wuying.sdk.internal.Lifetime;
import com.aliyun.wuying.sdk.internal.http.HttpRpc;
import com.aliyun.wuying.sdk.internal.transport.FrameLink;
import com.aliyun.wuying.sdk.model.BusinessException;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class WuyingAdministratorTest {
    @TempDir Path directory;

    @Test
    void administratorConstructionDoesNotOpenOrdinaryStorageAuthenticationOrNetwork() throws Exception {
        Path parentFile = Files.write(directory.resolve("not-a-directory"), new byte[] {1});
        Path database = parentFile.resolve("ordinary.db");
        AtomicInteger tokenCalls = new AtomicInteger();
        ClientOptions options = ClientOptions.builder().adminAuthentication(
                AdminAuthentication.of("administrator-a", () -> {
                    tokenCalls.incrementAndGet();
                    return AdminToken.of("opaque");
                })).build();
        SdkConfig config = SdkConfig.builder().adminIm(adminIm()).dataPath(database).build();
        ClientEnvironment ordinaryResourcesForbidden = new ClientEnvironment() {
            @Override
            public HttpRpc http(SdkConfig unused, Lifetime life) {
                throw new AssertionError("administrator opened ordinary authentication HTTP");
            }

            @Override
            public FrameLink.Dialer dialer() {
                throw new AssertionError("administrator opened ordinary IM transport");
            }
        };
        try (WuyingClient client = new WuyingClient(options, config, ordinaryResourcesForbidden);
                CallContext context = CallContext.defaults()) {
            assertNotNull(client.buildConversationManager(context));
            assertEquals(0, tokenCalls.get());
            assertFalse(Files.exists(database));
        }
        assertEquals(0, tokenCalls.get());
    }

    @Test
    void administratorModeRejectsOrdinaryManagersAndRawStreams() {
        try (WuyingClient client = new WuyingClient(administrator(),
                SdkConfig.builder().adminIm(adminIm()).build());
                CallContext context = CallContext.defaults()) {
            assertUnsupported(() -> client.buildAgentManager(context));
            assertUnsupported(() -> client.buildAttachmentManager(context));
            assertUnsupported(() -> client.buildSkillManager(context));
            assertUnsupported(() -> client.buildCreditManager(context));
            assertUnsupported(() -> client.buildRuntimeManager(context));
            assertUnsupported(() -> client.buildRuntimeManager(context));
            assertUnsupported(() -> client.subscribeStreamEvents(context, ignored -> { }));
            assertUnsupported(client::getAuthCodeCredential);
            assertUnsupported(() -> client.getAuthCodeCredential(context));
            assertEquals("INVALID_ARGUMENT", assertThrows(BusinessException.class,
                    () -> client.buildAgentManager(null)).getCode());
            assertNotNull(client.buildConversationManager(context));
            client.close();
            assertEquals("CLIENT_CLOSED", assertThrows(BusinessException.class,
                    () -> client.buildAgentManager(context)).getCode());
            assertEquals("CLIENT_CLOSED", assertThrows(BusinessException.class,
                    () -> client.buildConversationManager(context)).getCode());
        }
    }

    @Test
    void ordinaryCredentialOperationsFailAsStagesForAnAdministrator() throws Exception {
        try (WuyingClient client = new WuyingClient(administrator(),
                SdkConfig.builder().adminIm(adminIm()).build());
                CallContext context = CallContext.defaults()) {
            assertUnsupported(client.getIMCredentials(context));
            assertUnsupported(client.refreshLogin(context));
            assertUnsupported(client.updateLoginCredentials(ordinary(), context));
        }
    }

    @Test
    void authenticationModeAndAdministratorConfigurationMustAgree() {
        assertEquals("INVALID_ARGUMENT", assertThrows(BusinessException.class,
                () -> new WuyingClient(administrator())).getCode());
        assertEquals("INVALID_ARGUMENT", assertThrows(BusinessException.class,
                () -> new WuyingClient(ordinary(),
                        SdkConfig.builder().adminIm(adminIm()).build())).getCode());
    }

    @Test
    void ordinaryClientRetainsAllExistingManagerBuilders() {
        try (WuyingClient client = new WuyingClient(ordinary(),
                SdkConfig.builder().dataPath(directory.resolve("ordinary.db")).build());
                CallContext context = CallContext.defaults()) {
            assertNotNull(client.buildAgentManager(context));
            assertNotNull(client.buildConversationManager(context));
            assertNotNull(client.buildAttachmentManager(context));
            assertNotNull(client.buildSkillManager(context));
            assertNotNull(client.buildCreditManager(context));
            assertNotNull(client.buildRuntimeManager(context));
            assertNotNull(client.buildRuntimeManager(context));
        }
    }

    private static ClientOptions administrator() {
        return ClientOptions.builder().adminAuthentication(AdminAuthentication.of(
                "administrator-a", () -> AdminToken.of("opaque"))).build();
    }

    private static ClientOptions ordinary() {
        return ClientOptions.builder().loginToken("ordinary-token").sessionId("session")
                .endUserId("user").build();
    }

    private static AdminImConfig adminIm() {
        return AdminImConfig.builder().manageEndpoint(URI.create("https://manage.example.invalid"))
                .gatewayEndpoint(URI.create("https://gateway.example.invalid")).build();
    }

    private static void assertUnsupported(org.junit.jupiter.api.function.Executable action) {
        BusinessException error = assertThrows(BusinessException.class, action);
        assertEquals("UNSUPPORTED", error.getCode());
        assertEquals("not_started", error.getOutcome());
    }

    private static void assertUnsupported(CompletionStage<?> stage) throws Exception {
        ExecutionException failure = assertThrows(ExecutionException.class,
                () -> stage.toCompletableFuture().get(5, TimeUnit.SECONDS));
        assertTrue(failure.getCause() instanceof BusinessException);
        BusinessException error = (BusinessException) failure.getCause();
        assertEquals("UNSUPPORTED", error.getCode());
        assertEquals("not_started", error.getOutcome());
    }
}
