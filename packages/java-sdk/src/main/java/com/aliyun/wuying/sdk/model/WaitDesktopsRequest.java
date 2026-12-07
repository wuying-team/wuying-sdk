package com.aliyun.wuying.sdk.model;

import java.util.List;

public final class WaitDesktopsRequest {
    public String regionId;
    public List<String> desktopIds;
    public long pollIntervalMillis = 2000;
}
