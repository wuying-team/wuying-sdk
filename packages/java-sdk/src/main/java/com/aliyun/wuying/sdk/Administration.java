package com.aliyun.wuying.sdk;

import com.aliyun.wuying.sdk.internal.cloudapi.CloudClient;
import com.aliyun.wuying.sdk.internal.cloudapi.CloudClientOptions;

import com.aliyun.wuying.sdk.config.*;
import com.aliyun.wuying.sdk.internal.Lifetime;
import com.aliyun.wuying.sdk.internal.ClientEnvironment;
import com.aliyun.wuying.sdk.model.*;
import java.net.URI;
import java.util.*;
import java.util.concurrent.*;

/** Signed control-plane lifetime only; no ordinary authentication, IM transport or database. */
final class Administration implements AutoCloseable {
    private final Lifetime life = new Lifetime();
    private final CloudClient auth, desktops;
    private final URI desktopEndpoint;
    private final ScheduledThreadPoolExecutor waitTimer = resourceTimer();
    private final DesktopEvents events = new DesktopEvents();
    private final com.aliyun.wuying.sdk.internal.RuntimeCommands commands;
    com.aliyun.wuying.sdk.internal.RuntimeCommands runtimeCommands() { life.check(); return commands; }

    // Client-scoped event center; only verified resource adapters may publish.
    private static final class DesktopEvent {
        final String region, id, status;
        DesktopEvent(String r, String i, String s) { region=r; id=i; status=s; }
    }
    private static final class DesktopEvents {
        private final List<java.util.function.Consumer<List<DesktopEvent>>> listeners = new ArrayList<>();
        synchronized AutoCloseable subscribe(java.util.function.Consumer<List<DesktopEvent>> handler) {
            if (listeners.size() >= 128) throw new BusinessException("CONFLICT", "not_started");
            listeners.add(handler); return () -> { synchronized(this) { listeners.remove(handler); } };
        }
        void emit(List<DesktopEvent> value) {
            List<java.util.function.Consumer<List<DesktopEvent>>> snapshot;
            synchronized(this) { snapshot=new ArrayList<>(listeners); }
            for (java.util.function.Consumer<List<DesktopEvent>> handler:snapshot) handler.accept(value);
        }
    }

    Administration(ClientOptions options, SdkConfig config, ClientEnvironment environment) {
        Lifetime authLife=new Lifetime(), desktopLife=new Lifetime();
        auth = new CloudClient(cloudOptions(options, config, config.getAppStreamEndpoint()), authLife, environment.http(config,authLife));
        desktops = new CloudClient(cloudOptions(options, config, config.getSalesEndpoint()), desktopLife, environment.http(config,desktopLife));
        desktopEndpoint = config.getSalesEndpoint();
        commands = new com.aliyun.wuying.sdk.internal.RuntimeCommands(life,(ctx,region,action,params) ->
            outcome(desktops.doRPCAt(DesktopOperations.endpoint(desktopEndpoint,region),action,"2020-09-30",params,ctx)));
    }
    private static CloudClientOptions cloudOptions(ClientOptions o, SdkConfig config, URI endpoint) {
        return CloudClientOptions.builder().endpoint(endpoint).accessKey(o.getAccessKeyId(), o.getAccessKeySecret())
                .timeout(config.getTimeout()).build();
    }
    void check(CallContext ctx, boolean requireContext) { if (requireContext) life.check(ctx); else life.check(); }
    CompletionStage<DesktopOperationResponse> operate(String operation,DesktopOperationRequest request,CallContext ctx){
        final DesktopOperations.Call call;
        try{life.check(ctx);call=DesktopOperations.prepare(operation,request,true);}
        catch(BusinessException error){return failed(error);}
        return outcome(desktops.doRPCAt(DesktopOperations.endpoint(desktopEndpoint,call.region),call.action,call.version,call.parameters,ctx))
                .thenApply(reply->DesktopOperations.receipt(reply,operation,call.ids));
    }
    <T> CompletionStage<T> unsupported(CallContext ctx) {
        try { life.check(ctx); return failed(new BusinessException("UNSUPPORTED", "not_started")); }
        catch (BusinessException error) { return failed(error); }
    }
    private static <T> CompletionStage<T> failed(BusinessException error) {
        CompletableFuture<T> stage = new CompletableFuture<>(); stage.completeExceptionally(error); return stage;
    }
    private static <T> CompletionStage<T> outcome(CompletionStage<T> stage) {
        return stage.handle((value,error)->{
            if(error==null)return value;
            Throwable cause=error;
            while(cause instanceof CompletionException&&cause.getCause()!=null)cause=cause.getCause();
            if(cause instanceof BusinessException) {
                BusinessException failure=(BusinessException)cause;Integer status=failure.getHttpStatus();
                if(status!=null&&(status>=500||status==408||status>=300&&status<400))
                    throw new BusinessException("OUTCOME_UNKNOWN","unknown",false,failure.getTraceId(),status,failure.getRemoteCode(),failure.getRequestId());
                throw failure;
            }
            throw new BusinessException("OUTCOME_UNKNOWN","unknown");
        });
    }
    private static void require(boolean value) { if (!value) throw new BusinessException("INVALID_ARGUMENT", "not_started"); }
    private static boolean present(String value) { return value != null && !value.trim().isEmpty(); }
    private static void put(Map<String,String> p, String k, Object v) { if (v != null) p.put(k, v.toString()); }

    private URI desktopEndpoint(String region) {
        return desktopEndpoint.getHost().matches("ecd\\.[a-z0-9-]+\\.aliyuncs\\.com")
                ? URI.create(desktopEndpoint.toString().replaceFirst("ecd\\.[a-z0-9-]+\\.aliyuncs\\.com", "ecd."+region+".aliyuncs.com")) : desktopEndpoint;
    }
    CompletionStage<CreateDesktopsResponse> create(CreateDesktopsRequest request, DesktopCreateOptions options, CallContext ctx) {
        final boolean waiting; final long interval;
        try {
            life.check(ctx); require(options!=null);
            waiting=options.wait; interval=options.pollIntervalMillis;
            require(interval>=10&&interval<=60000);
        } catch(BusinessException e) { return failed(e); }
        return DefaultDesktopCreate.resolve(request,(region,parameters)->
            outcome(desktops.doRPCAt(desktopEndpoint(region),"DescribeBundles","2020-09-30",parameters,ctx)))
            .thenCompose(resolved->createDesktops(resolved,ctx).thenCompose(result -> {
                if (!waiting) return CompletableFuture.completedFuture(result);
                if (result.desktopIds.isEmpty()) return failed(new BusinessException("BUSINESS_REJECTED","confirmed"));
                WaitDesktopsRequest r=new WaitDesktopsRequest();r.regionId=resolved.regionId;r.desktopIds=result.desktopIds;r.pollIntervalMillis=interval;
                return wait(r,ctx).thenApply(ready -> {result.ready=true;return result;});
            }));
    }
    private static ScheduledThreadPoolExecutor resourceTimer() {
        ScheduledThreadPoolExecutor timer=new ScheduledThreadPoolExecutor(1,work->{Thread t=new Thread(work,"wuying-resource-events");t.setDaemon(true);return t;});
        timer.setRemoveOnCancelPolicy(true); return timer;
    }
    CompletionStage<WaitDesktopsResponse> wait(WaitDesktopsRequest r, CallContext ctx) {
        try {
            life.check(ctx); require(r!=null&&present(r.regionId)&&r.regionId.matches("[a-z0-9-]+")&&r.desktopIds!=null);
            List<String> ids=new ArrayList<>(r.desktopIds);
            require(!ids.isEmpty()&&ids.size()<=300&&new HashSet<>(ids).size()==ids.size()&&r.pollIntervalMillis>=10&&r.pollIntervalMillis<=60000);
            for(String id:ids)require(present(id));
            return new DesktopWait(ctx.child(java.time.Duration.ofMinutes(10)),ids,r.regionId,r.pollIntervalMillis).start();
        } catch(BusinessException error){return failed(error);}
    }
    private final class DesktopWait {
        final CallContext call;
        final List<String> ids;
        final String region;
        final long interval;
        final CompletableFuture<WaitDesktopsResponse> result=new CompletableFuture<>();
        final Map<String,String> states=new HashMap<>();
        AutoCloseable subscription,cancellation,registration;
        ScheduledFuture<?> deadline;
        volatile ScheduledFuture<?> next;
        DesktopWait(CallContext c,List<String> i,String r,long ms){call=c;ids=i;region=r;interval=ms;}
        CompletionStage<WaitDesktopsResponse> start() {
            try {
                subscription=events.subscribe(this::onEvents);
                cancellation=call.onCancel(()->result.completeExceptionally(stopped()));
                registration=life.register(()->{result.completeExceptionally(new BusinessException("CLIENT_CLOSED","unknown"));call.cancel();});
                deadline=waitTimer.schedule(()->{result.completeExceptionally(new BusinessException("TIMEOUT","unknown"));call.cancel();},call.remainingNanos(),TimeUnit.NANOSECONDS);
                result.whenComplete((value,error)->cleanup());
                if(!result.isDone())waitTimer.execute(()->poll(0));
            } catch(BusinessException e){result.completeExceptionally(e);cleanup();}
            catch(RejectedExecutionException e){result.completeExceptionally(new BusinessException("CLIENT_CLOSED","unknown"));cleanup();}
            return result;
        }
        private BusinessException stopped(){return new BusinessException(life.isClosed()?"CLIENT_CLOSED":call.remainingNanos()==0?"TIMEOUT":"CANCELLED","unknown");}
        private void release(AutoCloseable value){if(value!=null)try{value.close();}catch(Exception ignored){}}
        private void cleanup(){
            if(deadline!=null)deadline.cancel(false);ScheduledFuture<?> pending=next;if(pending!=null)pending.cancel(false);
            release(subscription);release(cancellation);release(registration);call.close();
        }
        private synchronized void onEvents(List<DesktopEvent> batch){
            if(result.isDone())return;
            boolean failed=false;
            for(DesktopEvent e:batch){
                if(!region.equals(e.region)||!ids.contains(e.id))continue;
                failed|=Arrays.asList("Error","Deleted","Expired").contains(e.status);
                if(!"Running".equals(states.get(e.id))&&!"Stopped".equals(states.get(e.id)))states.put(e.id,e.status);
            }
            if(failed){result.completeExceptionally(new BusinessException("BUSINESS_REJECTED","confirmed"));return;}
            for(String id:ids)if(!"Running".equals(states.get(id))&&!"Stopped".equals(states.get(id)))return;
            WaitDesktopsResponse value=new WaitDesktopsResponse();value.desktopIds=Collections.unmodifiableList(ids);value.ready=true;result.complete(value);
        }
        private void fail(Throwable error){
            Throwable cause=error;while(cause instanceof CompletionException&&cause.getCause()!=null)cause=cause.getCause();
            result.completeExceptionally(cause instanceof BusinessException?cause:new BusinessException("OUTCOME_UNKNOWN","unknown"));
        }
        private void poll(int start){
            if(result.isDone())return;
            final List<String> batch=ids.subList(start,Math.min(start+100,ids.size()));
            Map<String,String> p=new LinkedHashMap<>();p.put("RegionId",region);p.put("MaxResults","100");
            for(int i=0;i<batch.size();i++)p.put("DesktopId."+(i+1),batch.get(i));
            outcome(desktops.doRPCAt(desktopEndpoint(region),"DescribeDesktops","2020-09-30",p,call)).whenComplete((reply,error)->{
                if(result.isDone())return;
                if(error!=null){fail(error);return;}
                try {
                    Object rows=reply.get("Desktops");if(!(rows instanceof List))throw new BusinessException("PROTOCOL_ERROR","unknown");
                    Set<String> seen=new HashSet<>();List<DesktopEvent> updates=new ArrayList<>();
                    for(Object row:(List<?>)rows){
                        if(!(row instanceof Map))throw new BusinessException("PROTOCOL_ERROR","unknown");
                        Object id=((Map<?,?>)row).get("DesktopId"),status=((Map<?,?>)row).get("DesktopStatus");
                        if(!(id instanceof String)||!batch.contains(id)||!seen.add((String)id)||!(status instanceof String)||!present((String)status))throw new BusinessException("PROTOCOL_ERROR","unknown");
                        updates.add(new DesktopEvent(region,(String)id,(String)status));
                    }
                    if(result.isDone())return;
                    events.emit(updates);
                    if(result.isDone())return;
                    if(start+batch.size()<ids.size())poll(start+batch.size());
                    else {
                        ScheduledFuture<?> pending=waitTimer.schedule(()->poll(0),interval,TimeUnit.MILLISECONDS);next=pending;
                        if(result.isDone())pending.cancel(false);
                    }
                }catch(BusinessException e){fail(e);}catch(RejectedExecutionException e){fail(new BusinessException("CLIENT_CLOSED","unknown"));}
            });
        }
    }

    CompletionStage<CreateDesktopsResponse> createDesktops(CreateDesktopsRequest r, CallContext ctx) {
        final Map<String,String> p = new LinkedHashMap<>();
        final URI endpoint;
        try {
            life.check(ctx);
            require(r != null && present(r.regionId) && r.regionId.matches("[a-z0-9-]+") && present(r.officeSiteId) && present(r.bundleId));
            require(r.amount == null || r.amount >= 1 && r.amount <= 300);
            require(r.period == null || r.period >= 1);
            require(r.chargeType == null || Arrays.asList("PrePaid", "PostPaid").contains(r.chargeType));
            require(r.periodUnit == null || Arrays.asList("Month", "Year").contains(r.periodUnit));
            require(r.userAssignMode == null || Arrays.asList("ALL", "PER_USER").contains(r.userAssignMode));
            require(!"PrePaid".equals(r.chargeType) || r.period != null);
            put(p,"RegionId",r.regionId); put(p,"OfficeSiteId",r.officeSiteId); put(p,"BundleId",r.bundleId);
            put(p,"PolicyGroupId",r.policyGroupId); put(p,"DesktopName",r.desktopName); put(p,"Amount",r.amount);
            put(p,"ChargeType",r.chargeType); put(p,"Period",r.period); put(p,"PeriodUnit",r.periodUnit);
            put(p,"UserAssignMode",r.userAssignMode); put(p,"AutoPay",r.autoPay); put(p,"AutoRenew",r.autoRenew);
            if (r.endUserIds != null) {
                List<String> users = new ArrayList<>(r.endUserIds); require(users.size() <= 100);
                for (int i=0;i<users.size();i++) { require(present(users.get(i))); put(p,"EndUserId."+(i+1),users.get(i)); }
            }
            endpoint = desktopEndpoint(r.regionId);
        } catch (BusinessException e) { return failed(e); }
        return outcome(desktops.doRPCAt(endpoint,"CreateDesktops","2020-09-30",p,ctx)).thenApply(reply -> {
            Object ids = reply.get("DesktopId");
            if (ids == null && reply.get("OrderId") instanceof String && present((String)reply.get("OrderId"))) ids = Collections.emptyList();
            if (!(ids instanceof List)) throw new BusinessException("PROTOCOL_ERROR", "unknown");
            List<String> values = new ArrayList<>();
            for (Object id : (List<?>)ids) {
                if (!(id instanceof String) || !present((String)id)) throw new BusinessException("PROTOCOL_ERROR", "unknown");
                values.add((String)id);
            }
            CreateDesktopsResponse result = new CreateDesktopsResponse(); result.desktopIds = Collections.unmodifiableList(values);
            Object order = reply.get("OrderId");
            if (order != null && !(order instanceof String)) throw new BusinessException("PROTOCOL_ERROR", "unknown");
            result.orderId = order == null ? "" : (String)order;
            if (values.isEmpty() && !present(result.orderId)) throw new BusinessException("PROTOCOL_ERROR", "unknown");
            Object request = reply.get("RequestId"); result.requestId = request instanceof String ? (String)request : "";
            return result;
        });
    }

    CompletionStage<GetAuthCodeResponse> getAuthCode(GetAuthCodeParams r, CallContext ctx) {
        final GetAuthCodeParams snapshot = new GetAuthCodeParams();
        try {
            life.check(ctx); require(r != null && (present(r.endUserId) || present(r.externalUserId)));
            snapshot.endUserId=r.endUserId; snapshot.externalUserId=r.externalUserId; snapshot.policy=r.policy;
            snapshot.autoCreateUser=r.autoCreateUser; snapshot.tokenType=r.tokenType == null ? "LoginToken" : r.tokenType;
        } catch (BusinessException error) { return failed(error); }
        return outcome(auth.getAuthCode(snapshot,ctx));
    }
    @Override public void close() { life.close(); commands.close(); waitTimer.shutdownNow(); auth.close(); desktops.close(); }
}
