package com.aliyun.wuying.sdk.internal.admin;

import com.aliyun.wuying.sdk.internal.admin.AdminTokenProvider;
import com.aliyun.wuying.sdk.model.BusinessException;

/**
 * Administrator authentication for one Client lifetime. Tokens remain opaque and in memory.
 *
 * <p>The caller supplies a stable, non-secret cursor namespace for one administrator identity.
 * Never use a token, or any value derived from a token, as the namespace. The provider may rotate
 * credentials only for the same administrator; switching administrators requires a new Client and
 * namespace. Construction does not call the provider or infer permissions from a token.
 */
public final class AdminAuthentication {
    private final String cursorNamespace;
    private final AdminTokenProvider tokenProvider;

    private AdminAuthentication(String cursorNamespace, AdminTokenProvider tokenProvider) {
        if (blank(cursorNamespace) || tokenProvider == null) {
            throw new BusinessException("INVALID_ARGUMENT", "not_started");
        }
        this.cursorNamespace = cursorNamespace;
        this.tokenProvider = tokenProvider;
    }

    public static AdminAuthentication of(String cursorNamespace, AdminTokenProvider tokenProvider) {
        return new AdminAuthentication(cursorNamespace, tokenProvider);
    }

    public String getCursorNamespace() {
        return cursorNamespace;
    }

    public AdminTokenProvider getTokenProvider() {
        return tokenProvider;
    }

    private static boolean blank(String value) {
        if (value == null || value.isEmpty()) {
            return true;
        }
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (!Character.isWhitespace(c) && !Character.isSpaceChar(c)) {
                return false;
            }
        }
        return true;
    }

    @Override
    public String toString() {
        return "AdminAuthentication[redacted]";
    }
}
