package com.aliyun.wuying.sdk.model;

import java.util.List;

/** An acceptance/order result, not proof of readiness or payment. */
public final class CreateDesktopsResponse {
    public List<String> desktopIds;
    public String orderId, requestId;
    public boolean ready;
}
