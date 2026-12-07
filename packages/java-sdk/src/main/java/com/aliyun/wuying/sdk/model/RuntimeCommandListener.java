package com.aliyun.wuying.sdk.model;

public interface RuntimeCommandListener {
    void onEvent(RuntimeCommandEvent event);

    void onError(BusinessException error);
}
