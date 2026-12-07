package com.aliyun.wuying.sdk;

public interface MobileEngine {
    interface LocalOperation { void cancel(); }
    interface Events { void onEvent(String json); }
    LocalOperation start(String method, String envelope, byte[] data, long timeoutMillis, Events events) throws SDKFailure;
    void close() throws SDKFailure;
}
