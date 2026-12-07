package com.aliyun.wuying.sdk.model;

import java.util.List;

public final class SubscribeCommandRequest {
    public String regionId, invokeId;
    public List<String> desktopIds;
    public Long pollIntervalMs;
}
