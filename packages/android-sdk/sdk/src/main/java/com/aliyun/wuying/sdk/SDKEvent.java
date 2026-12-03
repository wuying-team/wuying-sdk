package com.aliyun.wuying.sdk;

import org.json.JSONObject;
import java.util.Arrays;

public final class SDKEvent {
    public final String kind;
    public final Object data;
    public final SDKFailure error;
    public final boolean terminal;
    SDKEvent(String kind, Object data, SDKFailure error, boolean terminal) {
        this.kind = kind; this.data = data; this.error = error; this.terminal = terminal;
    }
    public static SDKEvent decode(String json) throws SDKFailure {
        try {
            JSONObject value = new JSONObject(json);
            Object kind = value.get("kind"), terminal = value.get("terminal");
            if (!(kind instanceof String) || !(terminal instanceof Boolean) ||
                !Arrays.asList("result", "snapshot", "accepted", "chunk", "completed", "error").contains(kind)) throw SDKFailure.protocol();
            SDKFailure error = null;
            if (value.has("error")) {
                JSONObject e = value.getJSONObject("error");
                if (!(e.get("code") instanceof String) || !(e.get("outcome") instanceof String) || !(e.get("retryable") instanceof Boolean)) throw SDKFailure.protocol();
                error = new SDKFailure(e.getString("code"), e.getString("outcome"), e.getBoolean("retryable"), e.has("traceId") ? e.getString("traceId") : null);
            }
            if (kind.equals("error") && (error == null || !((Boolean)terminal))) throw SDKFailure.protocol();
            Object data = value.opt("data");
            return new SDKEvent((String)kind, data == JSONObject.NULL ? null : data, error, (Boolean)terminal);
        } catch (SDKFailure e) { throw e; } catch (Exception e) { throw SDKFailure.protocol(); }
    }
}
