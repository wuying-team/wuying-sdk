package com.aliyun.wuying.sdk.config;

import com.aliyun.wuying.sdk.internal.admin.AdminAuthentication;

import com.aliyun.wuying.sdk.model.BusinessException;

/** Credentials for one Client lifetime; never persisted or included in toString. */
public final class ClientOptions {
    private final String organizationId, username, password;
    private final String authCode, loginToken, sessionId, endUserId, loginRegionId;
    private final AdminAuthentication adminAuthentication;
    private final String accessKeyId, accessKeySecret;
    private ClientOptions(Builder b) {
        organizationId = b.organizationId; username = b.username; password = b.password;
        authCode = b.authCode; loginToken = b.loginToken; sessionId = b.sessionId;
        endUserId = b.endUserId; loginRegionId = b.loginRegionId;
        adminAuthentication = b.adminAuthentication;
        accessKeyId = b.accessKeyId; accessKeySecret = b.accessKeySecret;
        if (organizationId != null || username != null || password != null) {
            if (!present(organizationId) || !present(username) || !present(password)
                    || accessKeyId != null || accessKeySecret != null || adminAuthentication != null
                    || authCode != null || loginToken != null || sessionId != null || endUserId != null) { invalid(); }
        } else if (accessKeyId != null || accessKeySecret != null) {
            if (!present(accessKeyId) || !present(accessKeySecret) || adminAuthentication != null
                    || authCode != null || loginToken != null || sessionId != null
                    || endUserId != null || loginRegionId != null) { invalid(); }
        } else if (adminAuthentication != null) {
            if (authCode != null || loginToken != null || sessionId != null
                    || endUserId != null || loginRegionId != null) { invalid(); }
        } else if (present(loginToken)) {
            if (!present(sessionId) || !present(endUserId)) { invalid(); }
        } else if (!present(authCode)) { invalid(); }
    }
    private static boolean present(String value) { return value != null && !value.trim().isEmpty(); }
    private static void invalid() { throw new BusinessException("INVALID_ARGUMENT", "not_started"); }
    public static Builder builder() { return new Builder(); }
    public String getOrganizationId() { return organizationId; }
    public String getUsername() { return username; }
    public String getPassword() { return password; }
    public String getAuthCode() { return authCode; }
    public String getLoginToken() { return loginToken; }
    public String getSessionId() { return sessionId; }
    public String getEndUserId() { return endUserId; }
    public String getLoginRegionId() { return loginRegionId; }
    /** @hidden Internal IM assembly, outside the customer API. */
    public AdminAuthentication getAdminAuthentication() { return adminAuthentication; }
    /** @hidden Internal IM assembly, outside the customer API. */
    public boolean isAdministrator() { return adminAuthentication != null; }
    public boolean isAccessKey() { return accessKeyId != null; }
    public String getAccessKeyId() { return accessKeyId; }
    public String getAccessKeySecret() { return accessKeySecret; }
    @Override public String toString() { return "ClientOptions[redacted]"; }
    public static final class Builder {
        private String organizationId, username, password;
        /** Organization ID is LoginIdentifier, never OfficeSiteId. */
        public Builder passwordAuthentication(String organization, String user, String secret) {
            if (organization == null || user == null || secret == null) { invalid(); }
            organizationId = organization; username = user; password = secret; return this;
        }
        private String authCode, loginToken, sessionId, endUserId, loginRegionId;
        private AdminAuthentication adminAuthentication;
        private String accessKeyId, accessKeySecret;
        /** Selects signed POP administration through the same WuyingClient entry point. */
        public Builder accessKey(String id, String secret) {
            if (id == null || secret == null) { invalid(); }
            accessKeyId = id; accessKeySecret = secret; return this;
        }
        public Builder authCode(String v) { authCode = v; return this; }
        public Builder loginToken(String v) { loginToken = v; return this; }
        public Builder sessionId(String v) { sessionId = v; return this; }
        public Builder endUserId(String v) { endUserId = v; return this; }
        public Builder loginRegionId(String v) { loginRegionId = v; return this; }
        /** Uses administrator authentication instead of every ordinary login credential field. */
        /** @hidden Internal IM assembly, outside the customer API. */
        public Builder adminAuthentication(AdminAuthentication value) {
            if (value == null) { invalid(); }
            adminAuthentication = value;
            return this;
        }
        public ClientOptions build() { return new ClientOptions(this); }
    }
}
