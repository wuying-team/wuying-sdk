package com.aliyun.wuying.sdk.model;

/** Node SDK error categories; BusinessException.getCode retains the Java business error contract. */
public enum ErrorCode {
    NetworkError("NETWORK_ERROR"), Timeout("TIMEOUT"), AuthError("AUTH_ERROR"),
    PermissionError("PERMISSION_ERROR"), BusinessError("BUSINESS_ERROR"),
    RateLimitError("RATE_LIMIT_ERROR"), ServerError("SERVER_ERROR"), APIError("API_ERROR"),
    ErrCodeNotInitialized("NOT_INITIALIZED"), ErrCodeInvalidParameter("INVALID_PARAMETER"),
    ErrCodeIMNotReady("IM_NOT_READY"), ErrCodePermissionDenied("PERMISSION_DENIED"),
    ErrCodeSessionNotFound("SESSION_NOT_FOUND"), ErrCodeIMInitFailed("IM_INIT_FAILED");
    private final String value;
    ErrorCode(String value) { this.value = value; }
    public String getValue() { return value; }
    @Override public String toString() { return value; }
}
