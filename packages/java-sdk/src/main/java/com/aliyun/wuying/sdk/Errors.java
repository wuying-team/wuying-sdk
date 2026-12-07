package com.aliyun.wuying.sdk;
import com.aliyun.wuying.sdk.model.BusinessException;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ExecutionException;
/** Error helper corresponding to Node isRetryable without exposing raw remote response bodies. */
public final class Errors {
    private Errors() { }
    public static boolean isRetryable(Throwable failure) {
        while ((failure instanceof CompletionException || failure instanceof ExecutionException)
                && failure.getCause() != null) failure = failure.getCause();
        return failure instanceof BusinessException && ((BusinessException) failure).isRetryable();
    }
}
