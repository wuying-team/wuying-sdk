package com.aliyun.wuying.sdk;

import com.aliyun.wuying.sdk.internal.auth.IMCredentials;

import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.ClientEnvironment;
import com.aliyun.wuying.sdk.internal.business.BusinessService;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.manager.*;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.util.concurrent.CompletionStage;
import java.util.function.Consumer;

/**
 * Independent authentication lifetime. Construction performs no network I/O; ordinary login mode
 * opens local storage. Public administration uses the AK/SK facade; IM administration remains internal.
 */
public final class WuyingClient implements AutoCloseable {
    private final BusinessService service;
    private final AuthCodeCredential credential;
    private final Administration administration;

    public RuntimeManager buildRuntimeManager(CallContext ctx) {
        if(administration!=null){administration.check(ctx,true);return new RuntimeManager(null,administration.runtimeCommands(),()->administration.check(null,false));}
        service.requireUser(ctx);return new RuntimeManager(service);
    }

    public CompletionStage<DesktopOperationResponse> start(DesktopOperationRequest request, CallContext ctx) { return desktopOperation("start",request,ctx); }
    public CompletionStage<DesktopOperationResponse> stop(DesktopOperationRequest request, CallContext ctx) { return desktopOperation("stop",request,ctx); }
    public CompletionStage<DesktopOperationResponse> reboot(DesktopOperationRequest request, CallContext ctx) { return desktopOperation("reboot",request,ctx); }
    public CompletionStage<DesktopOperationResponse> reset(DesktopOperationRequest request, CallContext ctx) { return desktopOperation("reset",request,ctx); }
    public CompletionStage<DesktopOperationResponse> delete(DesktopOperationRequest request, CallContext ctx) { return desktopOperation("delete",request,ctx); }
    private CompletionStage<DesktopOperationResponse> desktopOperation(String operation, DesktopOperationRequest request, CallContext ctx) {
        if(administration!=null)return administration.operate(operation,request,ctx);
        final DesktopOperations.Call call;
        try { service.requireUser(ctx); call=DesktopOperations.prepare(operation,request,false); }
        catch(BusinessException error){return failed(error);}
        return DesktopOperations.outcome(service.submit(ctx,c->{
            com.fasterxml.jackson.databind.JsonNode reply=service.auth.resource(c,DesktopOperations.endpoint(service.config.getSalesEndpoint(),call.region),call.action,call.version,call.parameters);
            return DesktopOperations.receipt(Json.convert(reply,java.util.LinkedHashMap.class),operation,call.ids);
        }));
    }

    private BusinessService userService() {
        if (administration != null) {
            administration.check(null, false);
            throw new BusinessException("UNSUPPORTED", "not_started");
        }
        return service;
    }

    public CompletionStage<CreateDesktopsResponse> create(CallContext context) {
        return create(null, context);
    }
    public CompletionStage<CreateDesktopsResponse> create(CreateDesktopsRequest request, CallContext context) {
        return create(request, new DesktopCreateOptions(), context);
    }
    public CompletionStage<CreateDesktopsResponse> create(CreateDesktopsRequest request, DesktopCreateOptions options, CallContext context) {
        if (administration == null) return failed(new BusinessException("UNSUPPORTED", "not_started"));
        return administration.create(request, options, context);
    }
    public CompletionStage<WaitDesktopsResponse> wait(WaitDesktopsRequest request, CallContext context) {
        if (administration == null) return failed(new BusinessException("UNSUPPORTED", "not_started"));
        return administration.wait(request, context);
    }

    public CompletionStage<GetAuthCodeResponse> getAuthCode(GetAuthCodeParams request, CallContext context) {
        if (administration == null) return failed(new BusinessException("UNSUPPORTED", "not_started"));
        return administration.getAuthCode(request, context);
    }

    private static <T> CompletionStage<T> failed(BusinessException error) {
        java.util.concurrent.CompletableFuture<T> stage = new java.util.concurrent.CompletableFuture<>();
        stage.completeExceptionally(error); return stage;
    }

    public WuyingClient(ClientOptions options) {
        this(options, SdkConfig.builder().build());
    }

    public WuyingClient(ClientOptions options, SdkConfig config) {
        this(options, config, new ClientEnvironment());
    }

    WuyingClient(ClientOptions options, SdkConfig config, ClientEnvironment environment) {
        if (options == null || config == null) {
            throw new BusinessException("INVALID_ARGUMENT", "not_started");
        }
        if (options.isAccessKey()) {
            if (config.getAdminIm() != null) throw new BusinessException("INVALID_ARGUMENT", "not_started");
            administration = new Administration(options, config, environment);
            service = null; credential = null; return;
        }
        administration = null;
        service = new BusinessService(options, config, environment);
        credential = service.auth == null ? null : new AuthCodeCredential(service);
    }

    /** Local view of the existing ordinary authentication owner; this getter never performs I/O. */
    public AuthCodeCredential getAuthCodeCredential() {
        userService().check();
        return credential;
    }

    public AuthCodeCredential getAuthCodeCredential(CallContext context) {
        userService().requireUser(context);
        return credential;
    }

    /** Local identity disposal, matching Node logout; no remote logout API is invoked. */
    public CompletionStage<Void> logout(CallContext context) {
        java.util.concurrent.CompletableFuture<Void> result = new java.util.concurrent.CompletableFuture<>();
        try {
            if (context == null) throw new BusinessException("INVALID_ARGUMENT", "not_started");
            context.check(false);
            close();
            result.complete(null);
        } catch (BusinessException failure) { result.completeExceptionally(failure); }
        return result;
    }

    public AgentManager buildAgentManager(CallContext ctx) {
        userService().requireUser(ctx);
        return new AgentManager(service);
    }

    public ConversationManager buildConversationManager(CallContext ctx) {
        userService().life.check(ctx);
        return new ConversationManager(service);
    }

    public AttachmentManager buildAttachmentManager(CallContext ctx) {
        userService().requireUser(ctx);
        return new AttachmentManager(service);
    }
    public WorkspaceManager buildWorkspaceManager(CallContext ctx) {
        userService().requireUser(ctx);
        return new WorkspaceManager(service);
    }

    public SkillManager buildSkillManager(CallContext ctx) {
        userService().requireUser(ctx);
        return new SkillManager(service);
    }


    public CreditManager buildCreditManager(CallContext ctx) {
        userService().requireUser(ctx);
        return new CreditManager(service);
    }



    /** Explicit credential export. IMCredentials.toString() redacts its token. */
    CompletionStage<IMCredentials> getIMCredentials(CallContext ctx) {
        if (administration != null) return administration.unsupported(ctx);
        return service.submit(
                ctx,
                c -> {
                    com.aliyun.wuying.sdk.internal.auth.Authentication.Ticket ticket =
                            service.auth.ticket(c);
                    IMCredentials value = new IMCredentials();
                    value.imUserId = ticket.userId;
                    value.token = ticket.token;
                    value.imApiEndpoint = ticket.imApiEndpoint;
                    value.imWssEndpoint = ticket.imWssEndpoint;
                    value.expireSeconds = ticket.expireSeconds;
                    value.requestId = ticket.requestId;
                    return value;
                });
    }

    CompletionStage<Void> refreshLogin(CallContext ctx) {
        if (administration != null) return administration.unsupported(ctx);
        if (credential != null) return credential.refresh(ctx);
        // Preserve the administrator/closed/context failure-stage contract.
        return service.submit(ctx, c -> null);
    }

    public CompletionStage<Void> updateLoginCredentials(
            ClientOptions credentials, CallContext ctx) {
        if (administration != null) return administration.unsupported(ctx);
        return service.submit(
                ctx,
                c -> {
                    service.auth.updateLoginCredentials(c, credentials);
                    return null;
                });
    }

    Subscription subscribeStreamEvents(CallContext ctx, Consumer<StreamEvent> handler) {
        userService().requireUser(ctx);
        if (handler == null) {
            throw new BusinessException("INVALID_ARGUMENT", "not_started");
        }
        Subscription subscription =
                service.streams(
                        (group, packet) -> {
                            if (ctx.isCancelled() || ctx.remainingNanos() == 0) {
                                return;
                            }
                            handler.accept(streamEvent(packet));
                        });
        java.util.concurrent.atomic.AtomicBoolean closed =
                new java.util.concurrent.atomic.AtomicBoolean();
        java.util.concurrent.atomic.AtomicReference<AutoCloseable> registration =
                new java.util.concurrent.atomic.AtomicReference<>();
        java.util.concurrent.atomic.AtomicReference<java.util.concurrent.ScheduledFuture<?>>
                deadline = new java.util.concurrent.atomic.AtomicReference<>();
        Subscription managed =
                () -> {
                    if (closed.compareAndSet(false, true)) {
                        subscription.unsubscribe();
                        AutoCloseable cancel = registration.get();
                        if (cancel != null) {
                            try {
                                cancel.close();
                            } catch (Exception ignored) {
                            }
                        }
                        java.util.concurrent.ScheduledFuture<?> expiry = deadline.get();
                        if (expiry != null) {
                            expiry.cancel(false);
                        }
                    }
                };
        AutoCloseable cancel = ctx.onCancel(managed::unsubscribe);
        registration.set(cancel);
        if (closed.get()) {
            try {
                cancel.close();
            } catch (Exception ignored) {
            }
        }
        try {
            java.util.concurrent.ScheduledFuture<?> expiry =
                    service.timer.schedule(
                            managed::unsubscribe,
                            ctx.remainingNanos(),
                            java.util.concurrent.TimeUnit.NANOSECONDS);
            deadline.set(expiry);
            if (closed.get()) {
                expiry.cancel(false);
            }
        } catch (java.util.concurrent.RejectedExecutionException e) {
            managed.unsubscribe();
            throw new BusinessException("CLIENT_CLOSED", "not_started");
        }
        return managed;
    }

    @SuppressWarnings("unchecked")
    static StreamEvent streamEvent(com.fasterxml.jackson.databind.JsonNode source) {
        if (source.path("type").asText().equals("lifecycle"))
            return Json.convert(source, StreamEvent.class);
        ObjectNode body = source.deepCopy();
        com.fasterxml.jackson.databind.JsonNode metadata = source.path("stream");
        if (!body.has("streamId") && metadata.has("id")) body.set("streamId", metadata.get("id"));
        if (metadata.has("seq")) body.set("seq", metadata.get("seq"));
        if (!body.has("phase") && metadata.has("phase")) body.set("phase", metadata.get("phase"));
        if (!body.has("issuedAtMs") && metadata.has("issuedAtMs"))
            body.set("issuedAtMs", metadata.get("issuedAtMs"));
        StreamEvent event = new StreamEvent();
        event.type = "packet";
        event.packet = Json.convert(body, StreamDeliveryPacket.class);
        event.groupId = event.packet.groupId;
        event.senderUserId = event.packet.senderUserId;
        event.streamId = event.packet.streamId;
        event.messageId = event.packet.messageId;
        event.clientMessageId = event.packet.clientMessageId;
        if (source.path("data").isObject()) event.data = Json.convert(source.path("data"), java.util.Map.class);
        if (metadata.isObject()) event.stream = Json.convert(metadata, StreamMeta.class);
        return event;
    }

    @Override
    public void close() {
        if (administration != null) administration.close(); else service.close();
    }
}
