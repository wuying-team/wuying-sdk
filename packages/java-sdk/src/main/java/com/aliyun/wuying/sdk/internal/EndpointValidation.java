package com.aliyun.wuying.sdk.internal;

import java.net.URI;
import com.aliyun.wuying.sdk.model.BusinessException;

/** One endpoint validation owner shared by configuration and internal POP transport. */
public final class EndpointValidation {
    private EndpointValidation() { }
    public static URI endpoint(String text) {
        if (text == null) {
            throw new BusinessException("INVALID_ARGUMENT", "not_started");
        }
        try {
            URI u = URI.create(text);
            if (!"https".equals(u.getScheme())
                    || u.getHost() == null
                    || u.getUserInfo() != null
                    || u.getQuery() != null
                    || u.getFragment() != null || u.getPort() > 65535) {
                throw new BusinessException("INVALID_ARGUMENT", "not_started");
            }
            return u;
        } catch (IllegalArgumentException e) {
            throw new BusinessException("INVALID_ARGUMENT", "not_started");
        }
    }
}
