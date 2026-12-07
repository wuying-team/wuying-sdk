package com.aliyun.wuying.sdk.model;

public final class CommandDesktopResult {
    public String desktopId, status, output, exitCode, errorCode, errorInfo;
    public boolean terminal, success, outputTruncated, errorInfoTruncated;
    public long dropped;
}
