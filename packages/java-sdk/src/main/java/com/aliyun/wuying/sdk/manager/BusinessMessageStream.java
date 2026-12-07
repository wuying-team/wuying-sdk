package com.aliyun.wuying.sdk.manager;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.business.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;

/** A bounded local projection subscription. A local close never cancels a remote Turn. */
final class BusinessMessageStream implements MessageStream {
    private final ConversationManager manager;
    private final BusinessService service;
    private final CallContext life;
    private final CompletableFuture<MessageAccepted> acceptance = new CompletableFuture<>();
    private final CompletableFuture<Turn> completion = new CompletableFuture<>();
    private final ArrayDeque<StreamChunk> chunks = new ArrayDeque<>();
    private final Map<String,String> versions = new HashMap<>();
    private CompletableFuture<Optional<StreamChunk>> waiting;
    private Subscription subscription;
    private AutoCloseable clientRegistration, cancelRegistration;
    private ScheduledFuture<?> deadline;
    private BusinessException failure;
    private boolean finished;
    BusinessMessageStream(ConversationManager manager, BusinessService service, SendRequest request, CallContext context) {
        this.manager = manager; this.service = service; life = context.child(Duration.ofMinutes(10));
        try {
            clientRegistration = service.life.register(() -> finish(null, Values.error("CLIENT_CLOSED")));
            cancelRegistration = life.onCancel(() -> finish(null, new BusinessException("CANCELLED", acceptance.isDone() ? "unknown" : "not_started")));
            deadline = service.timer.schedule(() -> finish(null, new BusinessException("TIMEOUT", "unknown")), life.remainingNanos(), TimeUnit.NANOSECONDS);
            if (finished) { cleanup(); return; }
            manager.sendMessage(request, life).whenComplete((accepted,error) -> {
                if (error != null) { finish(null, BusinessService.unwrap(error)); return; }
                acceptance.complete(accepted);
                synchronized (this) { if (finished) { return; } }
                try {
                    Subscription created = service.observe(life, c -> {
                        Projector.View view = service.view(c, request.runtimeId); Selected selected = new Selected();
                        for (Message message : view.messages) { if (request.conversationId.equals(message.conversationId) && accepted.turnId.equals(message.turnId)) { selected.messages.add(message); } }
                        for (Turn turn : view.turns) { if (request.conversationId.equals(turn.conversationId) && accepted.turnId.equals(turn.turnId)) { selected.turn = turn; break; } }
                        return BusinessService.snapshot(selected, view.projection);
                    }, new com.aliyun.wuying.sdk.model.SubscriptionListener<Selected>() {
                        public void onSnapshot(Snapshot<Selected> snapshot) { update(snapshot.data); }
                        public void onError(BusinessException error) { finish(null, error); }
                    });
                    synchronized (this) { subscription = created; if (finished) { created.unsubscribe(); } }
                } catch (BusinessException e) { finish(null, e); }
            });
        } catch (RuntimeException e) { finish(null, BusinessService.unwrap(e)); }
    }
    private static final class Selected { public final List<Message> messages = new ArrayList<>(); public Turn turn; }
    private synchronized void update(Selected selected) {
        if (finished) { return; }
        for (Message message : selected.messages) {
            String version = Values.hash(Json.tree(message)); if (version.equals(versions.get(message.messageId))) { continue; }
            if (versions.size() >= 4096 && !versions.containsKey(message.messageId)) { finish(null, Values.error("OVERLOADED")); return; }
            versions.put(message.messageId, version); StreamChunk chunk = new StreamChunk(); chunk.kind = "message"; chunk.message = message;
            if (!emit(chunk)) { return; }
        }
        Turn turn = selected.turn; if (turn == null) { return; }
        String version = Values.hash(Json.tree(turn)); if (!version.equals(versions.put("turn", version))) { StreamChunk chunk = new StreamChunk(); chunk.kind = "turn"; chunk.turn = turn; if (!emit(chunk)) { return; } }
        switch (turn.state) {
            case "completed": case "cancelled": case "interrupted": finish(turn, null); break;
            case "failed": finish(turn, new BusinessException("BUSINESS_REJECTED", "confirmed")); break;
            default: break;
        }
    }
    private boolean emit(StreamChunk chunk) {
        if (waiting != null) { CompletableFuture<Optional<StreamChunk>> receiver = waiting; waiting = null; if (receiver.complete(Optional.of(chunk))) { return true; } }
        if (chunks.size() == 128) { finish(null, new BusinessException("BUSINESS_REJECTED", "unknown")); return false; }
        chunks.addLast(chunk); return true;
    }
    private synchronized void finish(Turn turn, BusinessException error) {
        if (finished) { return; } finished = true; failure = error;
        if (!acceptance.isDone()) { acceptance.completeExceptionally(error == null ? Values.error("CANCELLED") : error); }
        if (error == null) { completion.complete(turn); } else { completion.completeExceptionally(error); }
        if (waiting != null) { terminal(waiting); waiting = null; } cleanup(); life.close();
    }
    private void cleanup() {
        if (subscription != null) { subscription.unsubscribe(); } if (deadline != null) { deadline.cancel(false); }
        closeRegistration(clientRegistration); closeRegistration(cancelRegistration);
    }
    private static void closeRegistration(AutoCloseable registration) { if (registration != null) { try { registration.close(); } catch (Exception ignored) { } } }
    private void terminal(CompletableFuture<Optional<StreamChunk>> receiver) { if (failure != null) { receiver.completeExceptionally(failure); } else { receiver.complete(Optional.empty()); } }
    @Override public CompletionStage<MessageAccepted> accepted() { return acceptance.thenApply(a -> Json.convert(Json.tree(a), MessageAccepted.class)); }
    @Override public CompletionStage<Turn> result() { return completion.thenApply(t -> Json.convert(Json.tree(t), Turn.class)); }
    @Override public synchronized CompletionStage<Optional<StreamChunk>> next(CallContext context) {
        CompletableFuture<Optional<StreamChunk>> result = new CompletableFuture<>();
        try { service.life.check(context); } catch (BusinessException e) { result.completeExceptionally(e); return result; }
        if (waiting != null && waiting.isDone()) { waiting = null; }
        if (waiting != null) { result.completeExceptionally(Values.error("CONFLICT")); return result; }
        if (!chunks.isEmpty()) { result.complete(Optional.of(chunks.removeFirst())); return result; }
        if (finished) { terminal(result); return result; } waiting = result;
        final AutoCloseable cancellation = context.onCancel(() -> result.completeExceptionally(new BusinessException("CANCELLED", "unknown")));
        final ScheduledFuture<?> timeout;
        try { timeout = service.timer.schedule(() -> result.completeExceptionally(new BusinessException("TIMEOUT", "unknown")), context.remainingNanos(), TimeUnit.NANOSECONDS); }
        catch (RejectedExecutionException e) { result.completeExceptionally(Values.error("CLIENT_CLOSED")); closeRegistration(cancellation); waiting = null; return result; }
        result.whenComplete((v,e) -> { timeout.cancel(false); closeRegistration(cancellation); synchronized (this) { if (waiting == result) { waiting = null; } } }); return result;
    }
    @Override public CompletionStage<StateResult> cancel(CallContext context) { return service.submit(context,c -> { MessageAccepted a = com.aliyun.wuying.sdk.internal.Await.get(c,acceptance,true); TurnRef ref = new TurnRef(); ref.runtimeId = a.runtimeId; ref.conversationId = a.conversationId; ref.turnId = a.turnId; return manager.cancel(c,ref); }); }

    @Override public void close() { finish(null, new BusinessException("CANCELLED", "unknown")); }
}
