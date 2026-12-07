package com.aliyun.wuying.sdk.model;

/** A stable SDK error. Its text never contains a request, credential or remote body. */
public final class BusinessException extends RuntimeException {
    private static final long serialVersionUID = 1L;
    private final String code;
    private final String outcome;
    private final boolean retryable;
    private final String traceId;
    private final Integer httpStatus;
    private final String remoteCode, requestId;
    private final java.util.List<String> taskIds;

    public BusinessException(String code, String outcome) {
        this(code, outcome, false, null);
    }

    public BusinessException(String code, String outcome, boolean retryable, String traceId) {
        this(code, outcome, retryable, traceId, null, null, null);
    }

    public BusinessException(String code, String outcome, boolean retryable, String traceId,
            Integer httpStatus, String remoteCode, String requestId) {
        this(code, outcome, retryable, traceId, httpStatus, remoteCode, requestId, java.util.Collections.emptyList());
    }

    /** Accepted original task identities are immutable recovery metadata, never a replay permission. */
    public BusinessException(String code, String outcome, boolean retryable, String traceId,
            Integer httpStatus, String remoteCode, String requestId, java.util.List<String> taskIds) {
        super("wuying: " + code + " (outcome=" + outcome + ")");
        this.code = code;
        this.outcome = outcome;
        this.retryable = retryable || code.equals("TIMEOUT") || code.equals("NETWORK_ERROR")
                || code.equals("RATE_LIMIT_ERROR") || code.equals("SERVER_ERROR");
        this.traceId = traceId;
        this.httpStatus = httpStatus;
        this.remoteCode = remoteCode;
        this.requestId = requestId;
        this.taskIds = java.util.Collections.unmodifiableList(new java.util.ArrayList<>(taskIds == null ? java.util.Collections.emptyList() : taskIds));
    }

    public String getCode() { return code; }
    public String getOutcome() { return outcome; }
    public boolean isRetryable() { return retryable; }
    public String getTraceId() { return traceId; }
    public Integer getHttpStatus() { return httpStatus; }
    /** Explicit remote metadata; never included in exception text. */
    public String getRemoteCode() { return remoteCode; }
    public String getRequestId() { return requestId; }
    public java.util.List<String> getTaskIds() { return taskIds; }
    public Integer getStatusCode() { return httpStatus; }
    public String getBusinessCode() { return remoteCode; }
    public ErrorCode getKind() {
        if (code.equals("TIMEOUT")) return ErrorCode.Timeout;
        if (code.equals("NETWORK_ERROR") || code.equals("OUTCOME_UNKNOWN")) return ErrorCode.NetworkError;
        if (code.equals("UNAUTHENTICATED") || code.equals("AUTH_ERROR")) return ErrorCode.AuthError;
        if (code.equals("FORBIDDEN") || code.equals("PERMISSION_ERROR") || code.equals("PERMISSION_DENIED"))
            return ErrorCode.PermissionError;
        if (httpStatus != null) {
            if (httpStatus >= 500) return ErrorCode.ServerError;
            if (httpStatus == 429) return ErrorCode.RateLimitError;
            return ErrorCode.APIError;
        }
        if (code.equals("SERVER_ERROR")) return ErrorCode.ServerError;
        if (code.equals("RATE_LIMIT_ERROR")) return ErrorCode.RateLimitError;
        return ErrorCode.BusinessError;
    }
}
