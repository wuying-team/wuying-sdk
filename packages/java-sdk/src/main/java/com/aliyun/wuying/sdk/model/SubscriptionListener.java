package com.aliyun.wuying.sdk.model;

public interface SubscriptionListener<T> {
    void onSnapshot(Snapshot<T> snapshot);
    void onError(BusinessException error);
}
