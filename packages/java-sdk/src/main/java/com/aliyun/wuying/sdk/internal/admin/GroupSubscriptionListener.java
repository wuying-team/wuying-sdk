package com.aliyun.wuying.sdk.internal.admin;

/**
 * Optional group-local lifecycle callbacks. Callback exceptions are isolated from message delivery.
 */
public interface GroupSubscriptionListener {

    default void onStarted(GroupSubscription subscription) {
    }

    default void onMessageCommitted(GroupSubscription subscription, DurableMessage message) {
    }

    default void onPaused(GroupSubscription subscription, SubscriptionPause pause) {
    }

    default void onResumed(GroupSubscription subscription) {
    }

    default void onStopped(
            GroupSubscription subscription,
            SubscriptionStopReason reason,
            String detail) {
    }

    static GroupSubscriptionListener noop() {
        return new GroupSubscriptionListener() {
        };
    }
}
