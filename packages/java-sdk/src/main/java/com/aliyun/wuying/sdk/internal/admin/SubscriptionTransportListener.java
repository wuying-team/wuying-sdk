package com.aliyun.wuying.sdk.internal.admin;

/**
 * Transport callbacks for one logical group subscription. Implementations must not block on
 * business handlers; the SDK only enqueues these events.
 */
public interface SubscriptionTransportListener {

    void onAck(SubscriptionAck ack);

    void onMessage(DurableMessage message);

    /** Optional pull watermark used to recover a last durable message after lost Push. */
    default void onPersistedWatermark(long persistedSeq) {
    }

    /** Transient connection loss; SDK restores only explicitly requested subscriptions. */
    void onDisconnected(Throwable cause);

    /** Terminal server condition such as revocation, group closure or unsupported group type. */
    void onTerminated(SubscriptionTermination termination);
}
