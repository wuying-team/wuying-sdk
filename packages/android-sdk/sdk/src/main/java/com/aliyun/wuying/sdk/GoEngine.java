package com.aliyun.wuying.sdk;

import com.aliyun.wuying.mobile.Failure;
import com.aliyun.wuying.mobile.InitResult;
import com.aliyun.wuying.mobile.Mobile;
import com.aliyun.wuying.mobile.Operation;
import org.json.JSONObject;

public final class GoEngine implements MobileEngine {
    private final com.aliyun.wuying.mobile.Client client;
    // Call off the Android UI thread; configuration includes an absolute app-private dataPath.
    public GoEngine(JSONObject configuration) throws SDKFailure {
        InitResult result = Mobile.newClient(configuration.toString());
        if (result.getError() != null) throw convert(result.getError());
        if (result.getClient() == null) throw new SDKFailure("SDK_ERROR", "not_started", false, null);
        client = result.getClient();
    }
    private static SDKFailure convert(Failure e) { return new SDKFailure(e.getCode(), e.getOutcome(), e.getRetryable(), e.getTraceID()); }
    @Override public LocalOperation start(String method, String envelope, byte[] data, long timeoutMillis, Events events) throws SDKFailure {
        Operation operation = client.startWithData(method, envelope, data, timeoutMillis, events::onEvent);
        if (operation.startError() != null) throw convert(operation.startError());
        return operation::cancel;
    }
    @Override public void close() throws SDKFailure { Failure e = client.close(); if (e != null) throw convert(e); }
}
