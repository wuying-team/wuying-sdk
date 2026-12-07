package com.aliyun.wuying.sdk.model;

/** One immutable ordinary login tuple; explicit export must be protected by the caller. */
public final class LoginCredentials {
    public final String sessionId, endUserId, loginToken;
    public LoginCredentials(String sessionId, String endUserId, String loginToken) {
        if (blank(sessionId) || blank(endUserId) || blank(loginToken))
            throw new BusinessException("INVALID_ARGUMENT", "not_started");
        this.sessionId = sessionId;
        this.endUserId = endUserId;
        this.loginToken = loginToken;
    }
    private static boolean blank(String value) { return value == null || value.trim().isEmpty(); }
    @Override public String toString() { return "LoginCredentials[redacted]"; }
}
