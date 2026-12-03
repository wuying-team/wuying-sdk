package com.aliyun.wuying.sdk.internal.business;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.admin.*;
import com.aliyun.wuying.sdk.model.BusinessException;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;

/** Binds explicit administrator subscriptions to the root Client and caller's scope. */
public final class AdminSubscriptions {
    private final BusinessService service;
    public AdminSubscriptions(BusinessService service) { this.service = service; }

    public CompletionStage<GroupSubscription> subscribe(String target, String group,
            DurableMessageHandler handler, GroupSubscriptionListener listener, CallContext context) {
        AtomicReference<Binding> installed = new AtomicReference<>();
        AtomicReference<GroupSubscription> opened = new AtomicReference<>();
        AtomicBoolean failed = new AtomicBoolean();
        CompletionStage<GroupSubscription> result = service.adminCall(context, false, (c, client) -> {
            if (handler == null || listener == null) throw new BusinessException("INVALID_ARGUMENT", "not_started");
            AtomicBoolean stopped = new AtomicBoolean();
            GroupSubscription handle = client.subscribeGroup(c, target, group, message -> {
                if (failed.get()) throw new BusinessException("CANCELLED", "not_started");
                service.life.check(context);
                handler.onDurableMessage(message);
            }, new GroupSubscriptionListener() {
                public void onStarted(GroupSubscription subscription) {
                    opened.set(subscription);
                    if (failed.get()) { subscription.close(); return; }
                    listener.onStarted(subscription);
                }
                public void onMessageCommitted(GroupSubscription subscription, DurableMessage message) {
                    listener.onMessageCommitted(subscription, message);
                }
                public void onResumed(GroupSubscription subscription) { listener.onResumed(subscription); }
                public void onPaused(GroupSubscription subscription, SubscriptionPause pause) {
                    listener.onPaused(subscription, pause);
                }
                public void onStopped(GroupSubscription subscription, SubscriptionStopReason reason, String detail) {
                    stopped.set(true);
                    Binding binding = installed.get();
                    if (binding != null) binding.detach();
                    listener.onStopped(subscription, reason, detail);
                }
            });
            Binding binding = new Binding(handle);
            installed.set(binding);
            try {
                binding.attach(context);
                if (stopped.get()) binding.detach();
                if (failed.get()) binding.close();
                service.life.check(context);
                return handle;
            } catch (RuntimeException failure) {
                binding.close();
                throw failure;
            }
        });
        result.whenComplete((handle, error) -> {
            if (error != null) {
                failed.set(true);
                GroupSubscription subscription = opened.get();
                if (subscription != null) subscription.close();
                Binding binding = installed.get();
                if (binding != null) binding.close();
            }
        });
        return result;
    }

    private final class Binding implements AutoCloseable {
        private final GroupSubscription handle;
        private final AtomicBoolean detached = new AtomicBoolean();
        private volatile AutoCloseable cancellation, lifetime;
        private volatile ScheduledFuture<?> deadline;
        Binding(GroupSubscription handle) { this.handle = handle; }
        void attach(CallContext context) {
            lifetime = service.life.register(this);
            cancellation = context.onCancel(this::close);
            deadline = service.timer.schedule(this::close, context.remainingNanos(), TimeUnit.NANOSECONDS);
            if (detached.get()) release();
        }
        void detach() { detached.set(true); release(); }
        private void release() {
            ScheduledFuture<?> timer = deadline;
            if (timer != null) timer.cancel(false);
            release(cancellation);
            release(lifetime);
        }
        private void release(AutoCloseable registration) {
            if (registration != null) try { registration.close(); } catch (Exception ignored) { }
        }
        public void close() { handle.close(); detach(); }
    }
}
