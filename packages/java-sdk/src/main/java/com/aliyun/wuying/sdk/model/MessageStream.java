package com.aliyun.wuying.sdk.model;

import com.aliyun.wuying.sdk.CallContext;

import java.util.Optional;
import java.util.concurrent.CompletionStage;

/** next returns Optional.empty after a terminal Turn; close only stops local observation. */
public interface MessageStream extends AutoCloseable {
    CompletionStage<MessageAccepted> accepted();
    CompletionStage<Optional<StreamChunk>> next(CallContext context);
    CompletionStage<Turn> result();
    CompletionStage<StateResult> cancel(CallContext context);
    @Override void close();
}
