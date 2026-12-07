package com.aliyun.wuying.sdk.internal.admin;

import java.util.Objects;
import java.util.Optional;

/**
 * Handle for one explicitly requested logical group subscription.
 *
 * <p>Closing this handle stops the subscription and its background delivery. It never deletes the
 * caller's cursor or delivered messages.
 */
public final class GroupSubscription implements AutoCloseable {

    private final SubscriptionRunner runner;
    private final String targetUserId;
    private final String groupId;

    GroupSubscription(SubscriptionRunner runner, String targetUserId, String groupId) {
        this.runner = Objects.requireNonNull(runner, "runner");
        this.targetUserId = targetUserId;
        this.groupId = groupId;
    }

    public String targetUserId() {
        return targetUserId;
    }

    public String groupId() {
        return groupId;
    }

    public GroupSubscriptionState state() {
        return runner.state();
    }

    public long lastCommittedSeq() {
        return runner.lastCommittedSeq();
    }

    public Optional<SubscriptionPause> pause() {
        return runner.pause();
    }

    public Optional<SubscriptionStopReason> stopReason() {
        return runner.stopReason();
    }

    public String stopDetail() {
        return runner.stopDetail();
    }

    /** Retries a paused group after the caller has resolved the local failure. */
    public void resume() {
        runner.resume();
    }

    @Override
    public void close() {
        runner.requestStop(SubscriptionStopReason.UNSUBSCRIBED, "closed by caller");
    }
}
