package com.aliyun.wuying.sdk;

import com.aliyun.wuying.sdk.config.ClientOptions;
import com.aliyun.wuying.sdk.config.SdkConfig;
import com.aliyun.wuying.sdk.internal.ClientEnvironment;

/** Test-only injection into the internal IM extension. Not packaged in the SDK. */
public final class InternalClientTestFactory {
    private InternalClientTestFactory() { }
    public static WuyingClient create(ClientOptions options, SdkConfig config, ClientEnvironment environment) {
        return new WuyingClient(options, config, environment);
    }
    /** Exercise retained internal synchronization without making it a customer API. */
    public static java.util.concurrent.CompletionStage<com.aliyun.wuying.sdk.model.GroupSyncState> synchronize(
            com.aliyun.wuying.sdk.manager.ConversationManager manager, com.aliyun.wuying.sdk.model.ConversationRef request, CallContext context) {
        try {
            java.lang.reflect.Method method = manager.getClass().getDeclaredMethod("syncConversation", com.aliyun.wuying.sdk.model.ConversationRef.class, CallContext.class);
            method.setAccessible(true);
            @SuppressWarnings("unchecked") java.util.concurrent.CompletionStage<com.aliyun.wuying.sdk.model.GroupSyncState> result = (java.util.concurrent.CompletionStage<com.aliyun.wuying.sdk.model.GroupSyncState>) method.invoke(manager, request, context);
            return result;
        } catch (ReflectiveOperationException failure) { throw new AssertionError(failure); }
    }
    public static java.util.concurrent.CompletionStage<com.aliyun.wuying.sdk.model.GroupSyncState> synchronizeGroup(
            com.aliyun.wuying.sdk.manager.ConversationManager manager, com.aliyun.wuying.sdk.model.GroupRef request, CallContext context) {
        return invoke(manager, "syncGroup", com.aliyun.wuying.sdk.model.GroupRef.class, request, context);
    }
    public static java.util.concurrent.CompletionStage<com.aliyun.wuying.sdk.model.Page<com.aliyun.wuying.sdk.model.Group>> directory(
            com.aliyun.wuying.sdk.manager.ConversationManager manager, com.aliyun.wuying.sdk.model.GroupDirectoryQuery request, CallContext context) {
        return invoke(manager, "listGroups", com.aliyun.wuying.sdk.model.GroupDirectoryQuery.class, request, context);
    }
    private static <T> java.util.concurrent.CompletionStage<T> invoke(Object target, String name, Class<?> type, Object request, CallContext context) {
        try {
            java.lang.reflect.Method method = target.getClass().getDeclaredMethod(name, type, CallContext.class);
            method.setAccessible(true);
            @SuppressWarnings("unchecked") java.util.concurrent.CompletionStage<T> result = (java.util.concurrent.CompletionStage<T>) method.invoke(target, request, context);
            return result;
        } catch (ReflectiveOperationException failure) { throw new AssertionError(failure); }
    }
}
