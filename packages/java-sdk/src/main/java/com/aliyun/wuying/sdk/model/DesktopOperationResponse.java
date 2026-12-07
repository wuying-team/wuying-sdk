package com.aliyun.wuying.sdk.model;

import java.util.List;

/** Request acceptance, not resource completion; reset has one result per requested desktop. */
public final class DesktopOperationResponse {
    public String requestId;
    public List<DesktopOperationItem> results;
}
