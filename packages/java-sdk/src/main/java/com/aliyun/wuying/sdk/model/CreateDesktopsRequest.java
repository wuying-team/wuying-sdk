package com.aliyun.wuying.sdk.model;

import java.util.List;

/** ECD CreateDesktops; null resource fields select the default 4c8g Windows Server 2025 system template. */
public final class CreateDesktopsRequest {
    public String regionId, officeSiteId, bundleId, policyGroupId, desktopName;
    public List<String> endUserIds;
    public Integer amount, period;
    public String userAssignMode, chargeType, periodUnit;
    public Boolean autoPay, autoRenew;
}
