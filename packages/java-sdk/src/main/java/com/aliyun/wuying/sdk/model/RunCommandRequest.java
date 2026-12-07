package com.aliyun.wuying.sdk.model;

import java.util.List;

public final class RunCommandRequest {
    public String regionId, type, commandContent, contentEncoding, endUserId, commandRole;
    public List<String> desktopIds;

    /** Remote limit in seconds; null preserves the service default. */
    public Long timeoutSeconds;

    public Long pollIntervalMs;
}
