package com.aliyun.wuying.sdk;

/** A structured failure; outcome=unknown must never trigger an automatic write retry. */
public final class SDKFailure extends Exception {
    public final String code, outcome, traceId;
    public final boolean retryable;
    public SDKFailure(String code, String outcome, boolean retryable, String traceId) {
        super(code + " (outcome=" + outcome + ")");
        this.code = code; this.outcome = outcome; this.retryable = retryable; this.traceId = traceId;
    }
    static SDKFailure protocol() { return new SDKFailure("PROTOCOL_ERROR", "unknown", false, null); }
}
