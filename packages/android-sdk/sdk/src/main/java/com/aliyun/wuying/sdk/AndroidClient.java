package com.aliyun.wuying.sdk;

import android.os.Handler;
import android.os.Looper;
import org.json.JSONObject;

public final class AndroidClient {
    private AndroidClient() {}
    /** Initialize on an application worker; callbacks are delivered on the main Looper. */
    public static Client connect(JSONObject configuration) throws SDKFailure {
        Handler main = new Handler(Looper.getMainLooper());
        return new Client(new GoEngine(configuration), runnable -> {
            if (!main.post(runnable)) throw new java.util.concurrent.RejectedExecutionException("Main looper unavailable");
        });
    }
}
