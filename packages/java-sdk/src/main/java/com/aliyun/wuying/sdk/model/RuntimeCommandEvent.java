package com.aliyun.wuying.sdk.model;

import java.util.List;

public final class RuntimeCommandEvent {
    public String kind;
    public RuntimeCommandReceipt receipt;
    public CommandDesktopResult result;
    public List<CommandDesktopResult> results;
    public boolean allSucceeded;
}
