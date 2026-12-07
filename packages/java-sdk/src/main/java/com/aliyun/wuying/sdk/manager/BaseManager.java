package com.aliyun.wuying.sdk.manager;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;

import java.util.concurrent.*;
import java.util.function.BiFunction;

abstract class BaseManager {
    protected final BusinessService service;
    protected final ListPagination lists = new ListPagination();

    BaseManager(BusinessService service) {
        this.service = service;
    }

    @SuppressWarnings("unchecked")
    protected static <R> R freeze(R request) {
        if (request == null) {
            throw invalid();
        }
        return (R) Json.convert(Json.tree(request), request.getClass());
    }

    protected <R, T> CompletionStage<T> invoke(
            R request, CallContext context, BiFunction<CallContext, R, T> fn) {
        try {
            service.check();
            R frozen = freeze(request);
            return service.submit(context, c -> fn.apply(c, frozen));
        } catch (BusinessException e) {
            return failed(e);
        }
    }

    protected <R extends RuntimeRef, T> CompletionStage<T> mutation(
            R request,
            MutationOptions options,
            CallContext context,
            String kind,
            String method,
            Class<T> type,
            BiFunction<CallContext, R, T> fn) {
        try {
            R frozen = freeze(request);
            MutationOptions opts = options == null ? null : freeze(options);
            return service.submit(
                    context,
                    c ->
                            Json.convert(
                                    service.operations.execute(
                                            c,
                                            operationRef(frozen),
                                            kind,
                                            Json.tree(frozen),
                                            opts,
                                            id ->
                                                    service.withWireId(
                                                            method,
                                                            id,
                                                            () -> Json.tree(fn.apply(c, frozen)))),
                                    type));
        } catch (BusinessException e) {
            return failed(e);
        }
    }

    private static ConversationRef operationRef(RuntimeRef request) {
        ConversationRef ref = new ConversationRef();
        ref.runtimeId = request.runtimeId;
        if (request instanceof ConversationRef)
            ref.conversationId = ((ConversationRef) request).conversationId;
        return ref;
    }

    protected static <T> CompletionStage<T> failed(BusinessException error) {
        CompletableFuture<T> f = new CompletableFuture<>();
        f.completeExceptionally(error);
        return f;
    }

    protected static boolean empty(String value) {
        return value == null || value.isEmpty();
    }

    protected static void ref(ConversationRef value) {
        if (value == null || empty(value.runtimeId) || empty(value.conversationId)) {
            throw invalid();
        }
    }

    protected static BusinessException invalid() {
        return new BusinessException("INVALID_ARGUMENT", "not_started");
    }
}
