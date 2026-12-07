package com.aliyun.wuying.sdk.manager;
import com.aliyun.wuying.sdk.model.Runtime;

import static com.aliyun.wuying.sdk.internal.business.CloudService.*;
import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.business.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;

import java.util.*;
import java.util.concurrent.CompletionStage;
import java.util.function.BiFunction;
import com.aliyun.wuying.sdk.internal.RuntimeCommands;

public final class RuntimeManager extends BaseManager {
    private final CloudService cloud;

    private final RuntimeCommands commands;
    private final Runnable check;
    public RuntimeManager(BusinessService service) { this(service, null, service::check); }
    public RuntimeManager(BusinessService service, RuntimeCommands commands, Runnable check) {
        super(service); this.commands = commands; this.check = check;
        cloud = service == null ? null : new CloudService(service);
    }
    private void requireUser() {
        check.run();
        if (service == null) throw new BusinessException("UNSUPPORTED", "not_started");
    }
    @Override protected <R, T> CompletionStage<T> invoke(R request, CallContext context, BiFunction<CallContext, R, T> fn) {
        try { requireUser(); return super.invoke(request, context, fn); }
        catch (BusinessException e) { return failed(e); }
    }

        public CompletionStage<Page<CreditPackageAgent>> describeCreditPackageAgents(DescribeCreditPackageAgentsRequest request, CallContext ctx) { return describeCreditPackageAgents(request, null, ctx); }
    public CompletionStage<Page<CreditPackageAgent>> describeCreditPackageAgents(DescribeCreditPackageAgentsRequest request, ListOptions options, CallContext ctx) { try { final ListOptions frozenOptions=ListPagination.copy(options); final DescribeCreditPackageAgentsRequest frozenRequest=request==null?null:freeze(request); return readDescribeCreditPackageAgents(frozenRequest, ctx).thenApply(v -> { return lists.page("describeCreditPackageAgents", frozenRequest, frozenOptions,v); }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<List<CreditPackageAgent>> readDescribeCreditPackageAgents(DescribeCreditPackageAgentsRequest request, CallContext ctx) {
        try { requireUser(); return new CreditManager(service).legacyPackages(request, ctx); } catch (BusinessException e) { return failed(e); }
    }

    public CompletionStage<CreditUsageInfo> describeCreditUsageInfo(
            DescribeCreditUsageInfoRequest request, CallContext ctx) {
        try { requireUser(); return new CreditManager(service).legacyUsage(request, ctx); } catch (BusinessException e) { return failed(e); }
    }

    private JsonNode desktop(CallContext ctx, String region, String action, Map<String, String> p) {
        p.put("RegionId", region);
        return cloud.call(
                ctx, regional(service.config.getSalesEndpoint(), region), action, "2020-10-02", p);
    }

    public CompletionStage<Void> approveFotaUpdate(
            ApproveFotaUpdateRequest request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    if (empty(r.resourceId) || empty(r.appVersion)) {
                        throw invalid();
                    }
                    desktop(
                            c,
                            fallback(r.regionId, "cn-shanghai"),
                            "ApproveFotaUpdate",
                            params(
                                    "DesktopId",
                                    r.resourceId,
                                    "AppVersion",
                                    r.appVersion,
                                    "clientUuid",
                                    r.uuid,
                                    "TargetStatus",
                                    r.targetStatus));
                    return null;
                });
    }

    public CompletionStage<GenerateSceneUrlResponse> generateSceneUrl(GenerateSceneUrlRequest request, CallContext ctx) {
        return invoke(request, ctx, (c, r) -> {
            if (empty(r.desktopId)) throw invalid();
            String region = fallback(r.regionId, "cn-shanghai");
            List<SceneFeatureInfo> features = new ArrayList<>();
            if (!empty(r.scene)) {
                // Compatibility for the older Java explicit-scene extension.
                SceneFeatureInfo feature = new SceneFeatureInfo();
                feature.featureId = r.scene; feature.featureName = ""; feature.icon = "";
                features.add(feature);
            } else {
                try {
                    JsonNode raw = desktop(c, region, "DescribeUserResourceFeatures", params(
                            "ClientType", "SDK", "FeatureTypeList.1", "PortService",
                            "Resources.1.ResourceType", "Desktop", "Resources.1.ResourceId", r.desktopId));
                    for (JsonNode resource : list(raw, "Data")) {
                        for (JsonNode group : field(resource, "ResourceFeatures")) {
                            for (JsonNode feature : field(group, "FeatureList")) {
                                String id = field(feature, "FeatureId").asText("");
                                if (id.isEmpty()) continue;
                                SceneFeatureInfo value = new SceneFeatureInfo();
                                value.featureId = id;
                                value.featureName = field(feature, "FeatureName").asText("");
                                value.icon = field(feature, "Icon").asText("");
                                features.add(value);
                            }
                        }
                    }
                } catch (BusinessException failure) {
                    checkCancellation(failure);
                }
            }
            if (features.isEmpty()) {
                SceneFeatureInfo feature = new SceneFeatureInfo();
                feature.featureId = ""; feature.featureName = ""; feature.icon = "";
                features.add(feature);
            }
            GenerateSceneUrlResponse result = new GenerateSceneUrlResponse();
            result.items = new ArrayList<>();
            for (SceneFeatureInfo feature : features) {
                service.life.check(c);
                try {
                    JsonNode raw = desktop(c, region, "GenerateSceneUrl", params(
                            "DesktopId", r.desktopId, "Scene", feature.featureId,
                            "ClientOS", fallback(r.clientOs, clientOS()),
                            "ClientType", fallback(r.clientType, "Web"), "Uuid", r.uuid));
                    JsonNode body = payload(raw);
                    String url = field(body, "Url").asText("");
                    if (url.isEmpty()) continue;
                    GenerateSceneUrlItem item = new GenerateSceneUrlItem();
                    item.requestId = field(body, "RequestId").asText(field(raw, "RequestId").asText(""));
                    item.url = url; item.feature = feature;
                    result.items.add(item);
                    if (result.items.size() == 1) {
                        result.url = item.url;
                        result.requestId = item.requestId;
                        result.expireTime = field(body, "ExpireTime").asText("");
                    }
                } catch (BusinessException failure) {
                    checkCancellation(failure);
                    // Each feature is independent; failed features do not erase successful URLs.
                }
            }
            return result;
        });
    }

    private static void checkCancellation(BusinessException failure) {
        if (Arrays.asList("CANCELLED", "TIMEOUT", "CLIENT_CLOSED").contains(failure.getCode())) throw failure;
    }

    private static String clientOS() {
        String os = System.getProperty("os.name", "").toLowerCase(Locale.ROOT);
        return os.contains("mac") ? "MacOS" : os.contains("win") ? "Windows" : os.contains("linux") ? "Linux" : "";
    }

        public CompletionStage<Page<Runtime>> listRuntimes(CallContext ctx) { return listRuntimes(null, ctx); }
    public CompletionStage<Page<Runtime>> listRuntimes(ListOptions options, CallContext ctx) { try { final ListOptions frozenOptions=ListPagination.copy(options); return readListRuntimes(ctx).thenApply(v -> { return lists.page("listRuntimes", null, frozenOptions,v); }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<List<Runtime>> readListRuntimes(CallContext ctx) {
        try { requireUser(); return service.submit(ctx, service::runtimes).thenApply(snapshot -> snapshot.data); } catch (BusinessException e) { return failed(e); }
    }

    public Subscription subscribeRuntimes(
            com.aliyun.wuying.sdk.model.SubscriptionListener<List<Runtime>> observer, CallContext ctx) {
        requireUser();
        return service.observe(ctx, service::runtimes, observer);
    }

    public CompletionStage<Snapshot<HostCapabilities>> getHostCapabilities(
            RuntimeRef request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    if (empty(r.runtimeId)) throw invalid();
                    JsonNode no =
                            object(
                                    "supported",
                                    false,
                                    "reasonCode",
                                    "REMOTE_HOST_CAPABILITY_NOT_NEGOTIATED");
                    return BusinessService.snapshot(
                            Json.convert(
                                    object(
                                            "runtimeId",
                                            r.runtimeId,
                                            "workspaceQuery",
                                            no,
                                            "workspaceCreate",
                                            no,
                                            "workspaceSearch",
                                            no,
                                            "voice",
                                            no,
                                            "plugins",
                                            no,
                                            "clipboard",
                                            no),
                                    HostCapabilities.class),
                            service.agents(c, r.runtimeId).projection);
                });
    }
    public CompletionStage<RuntimeCommandSubscription> runCommand(
            RunCommandRequest request, RuntimeCommandListener observer, CallContext ctx) {
        try {
            check.run();
            return commands == null
                    ? failed(new BusinessException("UNSUPPORTED", "not_started"))
                    : commands.run(request, observer, ctx);
        } catch (BusinessException e) {
            return failed(e);
        }
    }

    public CompletionStage<RuntimeCommandSubscription> subscribeCommand(
            SubscribeCommandRequest request, RuntimeCommandListener observer, CallContext ctx) {
        try {
            check.run();
            return commands == null
                    ? failed(new BusinessException("UNSUPPORTED", "not_started"))
                    : commands.observe(request, observer, ctx);
        } catch (BusinessException e) {
            return failed(e);
        }
    }
}
