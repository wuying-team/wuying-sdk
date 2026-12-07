package com.aliyun.wuying.sdk.model;

/** Opaque packet delivered live or by stream_history; numeric wire precision is preserved. */
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown = true)
public final class StreamDeliveryPacket {
    public String groupId, senderUserId, streamId, seq, phase;
    public Long issuedAtMs;
    public String messageId, clientMessageId;
    public Object data;
    public boolean replayed;
}
