package com.aliyun.wuying.sdk.model;

/** Authenticated metadata for one sender's opaque stream; closed is a remote watermark. */
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown = true)
public final class StreamState {
    public String groupId, senderUserId, streamId, status, minSeq, maxSeq;
    public Long updatedAtMs, expiresAtMs;
}
