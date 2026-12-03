package com.aliyun.wuying.sdk.model;

import java.util.Map;

/** Independent of durable business projection and SendMessageStream completion. */
@com.fasterxml.jackson.annotation.JsonIgnoreProperties(ignoreUnknown=true)
public final class StreamEvent {
    public String type, status, groupId, senderUserId, messageId, clientMessageId, streamId;
    /** Present only for type=packet, matching Node's discriminated event shape. */
    public StreamDeliveryPacket packet;
    /** Legacy flattened fields remain as local compatibility mirrors of packet fields. */
    public Map<String,Object> data;
    public StreamMeta stream;
}
