package com.aliyun.wuying.sdk.model;

/** Releases local observation only, never the remote command. */
public interface RuntimeCommandSubscription extends Subscription {
    RuntimeCommandReceipt getReceipt();
}
