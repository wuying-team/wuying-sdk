package com.aliyun.wuying.sdk.config;

import com.aliyun.wuying.sdk.internal.admin.AdminAuthentication;
import com.aliyun.wuying.sdk.internal.admin.AdminImConfig;

import static org.junit.jupiter.api.Assertions.*;

import com.aliyun.wuying.sdk.internal.admin.AdminToken;
import com.aliyun.wuying.sdk.internal.admin.AdminTokenProvider;
import com.aliyun.wuying.sdk.internal.admin.CursorKey;
import com.aliyun.wuying.sdk.internal.admin.GroupCursorStore;
import com.aliyun.wuying.sdk.internal.admin.HttpAdminTransport;
import com.aliyun.wuying.sdk.model.BusinessException;
import java.net.URI;
import java.time.Duration;
import java.util.Arrays;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;
import org.junit.jupiter.api.Test;

class AdminConfigurationTest {
    @Test
    void administratorAndEveryOrdinaryCredentialFieldAreMutuallyExclusive() {
        AdminAuthentication administrator = authentication();
        List<Consumer<ClientOptions.Builder>> credentials = Arrays.asList(
                b -> b.authCode("ordinary-auth-code"),
                b -> b.loginToken("ordinary-login-token"),
                b -> b.sessionId("ordinary-session"),
                b -> b.endUserId("ordinary-user"),
                b -> b.loginRegionId("cn-shanghai"),
                b -> b.authCode(""),
                b -> b.loginRegionId(" "));
        for (Consumer<ClientOptions.Builder> credential : credentials) {
            ClientOptions.Builder first = ClientOptions.builder().adminAuthentication(administrator);
            credential.accept(first);
            assertInvalid(first::build);
            ClientOptions.Builder second = ClientOptions.builder();
            credential.accept(second);
            assertInvalid(() -> second.adminAuthentication(administrator).build());
        }
        assertInvalid(() -> ClientOptions.builder().adminAuthentication(null));
    }

    @Test
    void administratorConfigurationIsLazyOpaqueAndRedacted() {
        String token = "opaque-administrator-credential";
        AtomicInteger calls = new AtomicInteger();
        AdminTokenProvider provider = new AdminTokenProvider() {
            @Override
            public AdminToken currentToken() {
                calls.incrementAndGet();
                return AdminToken.of(token);
            }

            @Override
            public String toString() {
                return token;
            }
        };
        AdminAuthentication auth = AdminAuthentication.of("administrator-a", provider);
        ClientOptions options = ClientOptions.builder().adminAuthentication(auth).build();
        AdminImConfig im = endpoints().build();
        SdkConfig config = SdkConfig.builder().adminIm(im).build();

        assertEquals(0, calls.get());
        assertTrue(options.isAdministrator());
        assertSame(auth, options.getAdminAuthentication());
        assertEquals("administrator-a", auth.getCursorNamespace());
        assertSame(provider, auth.getTokenProvider());
        assertSame(im, config.getAdminIm());
        assertNull(options.getAuthCode());
        assertNull(options.getLoginToken());
        assertNull(options.getSessionId());
        assertNull(options.getEndUserId());
        assertNull(options.getLoginRegionId());
        assertFalse(auth.toString().contains(token));
        assertFalse(options.toString().contains(token));
        assertFalse(config.toString().contains(token));
        assertFalse(im.toString().contains(token));
        assertEquals(0, calls.get());
    }

    @Test
    void missingAdministratorIdentityAndProviderFailClosedWithoutCallingProvider() {
        AdminTokenProvider provider = () -> { throw new AssertionError("configuration called provider"); };
        assertInvalid(() -> AdminAuthentication.of(null, provider));
        assertInvalid(() -> AdminAuthentication.of("", provider));
        assertInvalid(() -> AdminAuthentication.of(" \t\r\n", provider));
        assertInvalid(() -> AdminAuthentication.of("\u2003\u00a0", provider));
        assertInvalid(() -> AdminAuthentication.of("administrator-a", null));
        assertInvalid(() -> SdkConfig.builder().adminIm(null));
        assertInvalid(() -> ClientOptions.builder().build());
    }

    @Test
    void existingOrdinaryLoginOptionsKeepTheirBehavior() {
        ClientOptions code = ClientOptions.builder().authCode("code").build();
        ClientOptions login = ClientOptions.builder()
                .authCode("fallback-code").loginToken("token")
                .sessionId("session").endUserId("user").loginRegionId("region").build();
        assertFalse(code.isAdministrator());
        assertFalse(login.isAdministrator());
        assertNull(code.getAdminAuthentication());
        assertNull(SdkConfig.builder().build().getAdminIm());
        assertEquals("token", login.getLoginToken());
        assertEquals("session", login.getSessionId());
        assertEquals("user", login.getEndUserId());
        assertEquals("region", login.getLoginRegionId());
        assertInvalid(() -> ClientOptions.builder().loginToken("token").build());
    }

    @Test
    void administratorEndpointsMatchTheTransportSecurityPolicy() {
        String[] valid = {
            "https://manage.example.invalid", "HTTPS://manage.example.invalid:443/",
            "https://[::1]:8443", "http://127.0.0.1:18080", "http://LOCALHOST:18081/"
        };
        for (String text : valid) {
            URI endpoint = URI.create(text);
            AdminImConfig config = endpoints().manageEndpoint(endpoint).gatewayEndpoint(endpoint).build();
            try (HttpAdminTransport ignored = new HttpAdminTransport(
                    config.getManageEndpoint(), config.getGatewayEndpoint(),
                    config.getConnectTimeout(), config.getReadTimeout())) {
                assertNull(config.getManageEndpoint().getQuery());
                assertEquals("", config.getManageEndpoint().getPath());
            }
        }
        String[] invalid = {
            "http://manage.example.invalid", "http://localhost.example.invalid", "http://127.0.0.2",
            "http://[::1]", "http://127.0.0.1.example.invalid", "//manage.example.invalid",
            "https:manage.example.invalid", "wss://manage.example.invalid", "https:///missing-host",
            "https://admin:opaque-secret@manage.example.invalid", "https://manage.example.invalid/path",
            "https://manage.example.invalid/%2F", "https://manage.example.invalid?token=opaque-secret",
            "https://manage.example.invalid#opaque-secret", "https://manage.example.invalid:0",
            "https://manage.example.invalid:65536"
        };
        for (String text : invalid) {
            URI endpoint = URI.create(text);
            BusinessException manage = assertInvalid(() -> endpoints().manageEndpoint(endpoint).build());
            BusinessException gateway = assertInvalid(() -> endpoints().gatewayEndpoint(endpoint).build());
            assertFalse(manage.toString().contains("opaque-secret"));
            assertFalse(gateway.toString().contains("opaque-secret"));
            assertThrows(RuntimeException.class, () -> new HttpAdminTransport(
                    endpoint, Duration.ofSeconds(5), Duration.ofSeconds(30)));
        }
        assertInvalid(() -> AdminImConfig.builder().build());
        assertInvalid(() -> endpoints().manageEndpoint(null).build());
        assertInvalid(() -> endpoints().gatewayEndpoint(null).build());
    }

    @Test
    void timeoutsAreBoundedAndCursorStoreRemainsOptionalAndCallerOwned() {
        AdminImConfig defaults = endpoints().build();
        assertEquals(Duration.ofSeconds(5), defaults.getConnectTimeout());
        assertEquals(Duration.ofSeconds(30), defaults.getReadTimeout());
        assertNull(defaults.getCursorStore());
        GroupCursorStore store = new GroupCursorStore() {
            @Override public Optional<Long> load(CursorKey key) { return Optional.empty(); }
            @Override public void save(CursorKey key, long committedSeq) { }
        };
        assertSame(store, endpoints().cursorStore(store).build().getCursorStore());
        AdminImConfig limits = endpoints().connectTimeout(Duration.ofSeconds(30))
                .readTimeout(Duration.ofMinutes(2)).build();
        try (HttpAdminTransport ignored = new HttpAdminTransport(
                limits.getManageEndpoint(), limits.getGatewayEndpoint(),
                limits.getConnectTimeout(), limits.getReadTimeout())) {
            assertEquals(Duration.ofSeconds(30), limits.getConnectTimeout());
        }
        Duration[] invalid = {null, Duration.ZERO, Duration.ofMillis(-1), Duration.ofNanos(999_999),
                Duration.ofSeconds(Long.MAX_VALUE)};
        for (Duration timeout : invalid) {
            assertInvalid(() -> endpoints().connectTimeout(timeout).build());
            assertInvalid(() -> endpoints().readTimeout(timeout).build());
        }
        assertInvalid(() -> endpoints().connectTimeout(Duration.ofMillis(30_001)).build());
        assertInvalid(() -> endpoints().readTimeout(Duration.ofMillis(120_001)).build());
    }

    private static AdminAuthentication authentication() {
        return AdminAuthentication.of("administrator-a", () -> AdminToken.of("opaque"));
    }

    private static AdminImConfig.Builder endpoints() {
        return AdminImConfig.builder().manageEndpoint(URI.create("https://manage.example.invalid"))
                .gatewayEndpoint(URI.create("https://gateway.example.invalid"));
    }

    private static BusinessException assertInvalid(org.junit.jupiter.api.function.Executable action) {
        BusinessException error = assertThrows(BusinessException.class, action);
        assertEquals("INVALID_ARGUMENT", error.getCode());
        assertEquals("not_started", error.getOutcome());
        return error;
    }
}
