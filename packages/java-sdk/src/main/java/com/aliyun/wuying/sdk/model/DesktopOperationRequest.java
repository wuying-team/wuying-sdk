package com.aliyun.wuying.sdk.model;

import java.util.List;

/** Explicit desktop IDs and operation-specific options; no credentials supplied by callers. */
public final class DesktopOperationRequest {
    public String regionId;
    public List<String> desktopIds;
    public String clientToken; // User mode only, ASCII 1..64; null generates one UUID per call.
    public String stoppedMode; // Administrator stop only.
    public Boolean osUpdate; // Stop/reboot only; null preserves omission.
    public String imageId; // Reset: required for users; null preserves administrator service defaults.
    public String operateType; // Reset only, explicit "replace" replaces the data disk.
}
