package com.aliyun.wuying.sdk.manager;

import static com.aliyun.wuying.sdk.internal.business.CloudService.*;
import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.business.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;

import java.util.*;
import java.util.List;
import java.util.concurrent.CompletionStage;

public final class AgentManager extends BaseManager {
    public AgentManager(BusinessService service) {
        super(service);
    }



        public CompletionStage<Page<Agent>> listAgents(RuntimeRef request, CallContext ctx) { return listAgents(request, null, ctx); }
    public CompletionStage<Page<Agent>> listAgents(RuntimeRef request, ListOptions options, CallContext ctx) { try { final ListOptions frozenOptions=ListPagination.copy(options); final RuntimeRef frozenRequest=request==null?null:freeze(request); return readListAgents(frozenRequest, ctx).thenApply(v -> { return lists.snapshot("listAgents", frozenRequest, frozenOptions,v); }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<Snapshot<List<Agent>>> readListAgents(RuntimeRef request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    if (empty(r.runtimeId)) {
                        throw invalid();
                    }
                    return service.agents(c, r.runtimeId);
                });
    }

        public CompletionStage<Page<Model>> listAgentModels(AgentRef request, CallContext ctx) { return listAgentModels(request, null, ctx); }
    public CompletionStage<Page<Model>> listAgentModels(AgentRef request, ListOptions options, CallContext ctx) { try { final ListOptions frozenOptions=ListPagination.copy(options); final AgentRef frozenRequest=request==null?null:freeze(request); return readListAgentModels(frozenRequest, ctx).thenApply(v -> { return lists.snapshot("listAgentModels", frozenRequest, frozenOptions,v); }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<Snapshot<List<Model>>> readListAgentModels(AgentRef request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    if (empty(r.runtimeId) || empty(r.agentId)) {
                        throw invalid();
                    }
                    return service.models(c, r);
                });
    }



    public Subscription subscribeAgents(
            RuntimeRef request,
            com.aliyun.wuying.sdk.model.SubscriptionListener<List<Agent>> observer,
            CallContext ctx) {
        RuntimeRef r = freeze(request);
        if (empty(r.runtimeId)) {
            throw invalid();
        }
        return service.observe(ctx, c -> service.agents(c, r.runtimeId), observer);
    }

    private CloudService cloud() {
        return new CloudService(service);
    }

        public CompletionStage<WyDrivePage> describeWyDrives(DescribeWyDrivesRequest request, CallContext ctx) { return describeWyDrives(request, null, ctx); }
    public CompletionStage<WyDrivePage> describeWyDrives(DescribeWyDrivesRequest request, ListOptions options, CallContext ctx) { try { final ListOptions frozenOptions=ListPagination.copy(options); final DescribeWyDrivesRequest frozenRequest=request==null?null:freeze(request); return readDescribeWyDrives(frozenRequest, ctx).thenApply(v -> { WyDrivePage result=ListPagination.metadata(lists.page("describeWyDrives", frozenRequest, frozenOptions,v.drives),new WyDrivePage());result.requestId=v.requestId;result.totalSize=v.totalSize;result.usedSize=v.usedSize;result.capacityNotEnough=v.capacityNotEnough;return result; }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<DescribeWyDrivesResult> readDescribeWyDrives(DescribeWyDrivesRequest request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    JsonNode raw =
                            cloud().resource(c, "drive", "", "DescribeWyDrives", "2025-07-30", r);
                    DescribeWyDrivesResult result =
                            Json.convert(payload(raw), DescribeWyDrivesResult.class);
                    result.drives = convertList(raw, "WyDrives", WyDrive.class);
                    result.requestId = field(raw, "RequestId").asText("");
                    return result;
                });
    }

        public CompletionStage<Page<WyDriveFile>> describeWyDriveFiles(DescribeWyDriveFilesRequest request, CallContext ctx) { return describeWyDriveFiles(request, null, ctx); }
    public CompletionStage<Page<WyDriveFile>> describeWyDriveFiles(DescribeWyDriveFilesRequest request, ListOptions options, CallContext ctx) { try { final ListOptions frozenOptions=ListPagination.copy(options); final DescribeWyDriveFilesRequest frozenRequest=request==null?null:freeze(request); return lists.numbered("describeWyDriveFiles", frozenRequest, frozenOptions, (page,size) -> { WyDriveFilesPageRequest wire=Json.convert(Json.tree(frozenRequest),WyDriveFilesPageRequest.class);wire.pageNumber=page;wire.pageSize=size;return readDescribeWyDriveFiles(wire,ctx).thenApply(v -> new ListPagination.Numbered<>(v.files,v.totalCount)); }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<DescribeWyDriveFilesResult> readDescribeWyDriveFiles(WyDriveFilesPageRequest request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    if (empty(r.regionId)
                            || empty(r.wyDriveId)
                            || r.pageSize < 0
                            || r.pageNumber < 0) {
                        throw invalid();
                    }
                    JsonNode raw =
                            cloud().resource(
                                            c,
                                            "drive",
                                            r.regionId,
                                            "DescribeWyDriveFiles",
                                            "2020-10-02",
                                            r);
                    DescribeWyDriveFilesResult result =
                            Json.convert(payload(raw), DescribeWyDriveFilesResult.class);
                    result.files = convertList(raw, "WyDriveFiles", WyDriveFile.class);
                    if (result.files.isEmpty()) {
                        result.files = convertList(raw, "Files", WyDriveFile.class);
                    }
                    result.requestId = field(raw, "RequestId").asText("");
                    return result;
                });
    }

    public CompletionStage<DownloadUrlInfo> getDownloadURL(
            GetDownloadUrlRequest request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    if (empty(r.regionId)
                            || empty(r.wyDriveId)
                            || empty(r.fileId) && empty(r.filePath)) {
                        throw invalid();
                    }
                    return Json.convert(
                            payload(
                                    cloud().resource(
                                                    c,
                                                    "drive",
                                                    r.regionId,
                                                    "GetDownloadUrl",
                                                    "2020-10-02",
                                                    r)),
                            DownloadUrlInfo.class);
                });
    }

    public CompletionStage<Void> deleteWyDriveFile(
            DeleteWyDriveFileRequest request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    if (empty(r.regionId)
                            || empty(r.wyDriveId)
                            || empty(r.fileId) && empty(r.filePath)) {
                        throw invalid();
                    }
                    cloud().resource(c, "drive", r.regionId, "DeleteWyDriveFile", "2020-10-02", r);
                    return null;
                });
    }

        public CompletionStage<Page<KnowledgeSpace>> listAgentKnowledgeSpaces(ListAgentKnowledgeSpacesRequest request, CallContext ctx) { return listAgentKnowledgeSpaces(request, null, ctx); }
    public CompletionStage<Page<KnowledgeSpace>> listAgentKnowledgeSpaces(ListAgentKnowledgeSpacesRequest request, ListOptions options, CallContext ctx) { try { final ListOptions frozenOptions=ListPagination.copy(options); final ListAgentKnowledgeSpacesRequest frozenRequest=request==null?null:freeze(request); return readListAgentKnowledgeSpaces(frozenRequest, ctx).thenApply(v -> { return lists.page("listAgentKnowledgeSpaces", frozenRequest, frozenOptions,v); }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<List<KnowledgeSpace>> readListAgentKnowledgeSpaces(ListAgentKnowledgeSpacesRequest request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    if (empty(r.agentId) || empty(r.agentType)) {
                        throw invalid();
                    }
                    return convertRequiredList(
                            cloud().resource(
                                            c,
                                            "knowledge",
                                            "",
                                            "AnonymousListAgentKnowledgeSpaces",
                                            "2020-10-02",
                                            r),
                            "KnowledgeSpaces",
                            KnowledgeSpace.class);
                });
    }

        public CompletionStage<Page<KnowledgeFile>> listKnowledgeFiles(ListKnowledgeFilesRequest request, CallContext ctx) { return listKnowledgeFiles(request, null, ctx); }
    public CompletionStage<Page<KnowledgeFile>> listKnowledgeFiles(ListKnowledgeFilesRequest request, ListOptions options, CallContext ctx) { try { final ListOptions frozenOptions=ListPagination.copy(options); final ListKnowledgeFilesRequest frozenRequest=request==null?null:freeze(request); return lists.numbered("listKnowledgeFiles", frozenRequest, frozenOptions, (page,size) -> { KnowledgeFilesPageRequest wire=Json.convert(Json.tree(frozenRequest),KnowledgeFilesPageRequest.class);wire.pageNumber=page;wire.pageSize=size;return readListKnowledgeFiles(wire,ctx).thenApply(v -> new ListPagination.Numbered<>(v.files,v.totalCount)); }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<ListKnowledgeFilesResult> readListKnowledgeFiles(KnowledgeFilesPageRequest request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    if (empty(r.knowledgeSpaceId) || r.pageSize < 0 || r.pageNumber < 0) {
                        throw invalid();
                    }
                    JsonNode raw =
                            cloud().resource(
                                            c,
                                            "knowledge",
                                            "",
                                            "AnonymousListKnowledgeFiles",
                                            "2020-10-02",
                                            r);
                    ListKnowledgeFilesResult result = payload(raw).isObject()
                            ? Json.convert(payload(raw), ListKnowledgeFilesResult.class) : new ListKnowledgeFilesResult();
                    result.files = convertRequiredList(raw, "Files", KnowledgeFile.class);
                    result.requestId = field(raw, "RequestId").asText("");
                    return result;
                });
    }

    public CompletionStage<List<DownloadKnowledgeFileResult>> downloadKnowledgeFiles(
            DownloadKnowledgeFilesRequest request, CallContext ctx) {
        java.util.concurrent.atomic.AtomicReference<List<String>> accepted =
                new java.util.concurrent.atomic.AtomicReference<>(Collections.emptyList());
        CompletionStage<List<DownloadKnowledgeFileResult>> operation = invoke(
                request,
                ctx,
                (c, r) -> {
                    if (empty(r.knowledgeSpaceId)
                            || r.files == null
                            || r.files.isEmpty()
                            || r.files.size() > 1000) {
                        throw invalid();
                    }
                    for (DownloadFileRef f : r.files) {
                        if (f == null || empty(f.fileId)) {
                            throw invalid();
                        }
                    }
                    List<DownloadKnowledgeFileResult> result = new ArrayList<>();
                    String id = empty(r.uuid) ? UUID.randomUUID().toString() : r.uuid;
                    for (int index = 0; index < r.files.size(); index++) {
                        DownloadFileRef f = r.files.get(index);
                        String key = id + "-" + index;
                        JsonNode raw =
                                cloud().resource(
                                                c,
                                                "knowledge",
                                                "",
                                                "AnonymousInitKnowledgeFileDownloadTasks",
                                                "2020-10-02",
                                                params(
                                                        "knowledgeSpaceId",
                                                        r.knowledgeSpaceId,
                                                        "uuid",
                                                        key,
                                                        "files.1.FileId",
                                                        f.fileId,
                                                        "files.1.FileName",
                                                        f.fileName,
                                                        "files.1.FilePath",
                                                        f.filePath));
                        JsonNode tasks;
                        try { tasks = requiredList(raw, "Tasks"); }
                        catch (BusinessException malformed) { throw new BusinessException("PROTOCOL_ERROR", "unknown", false, c.getTraceId()); }
                        if (tasks.size() != 1 || !field(tasks.get(0), "TaskId").isTextual() || field(tasks.get(0), "TaskId").asText("").trim().isEmpty()) {
                            throw new BusinessException("PROTOCOL_ERROR", "unknown");
                        }
                        String task = field(tasks.get(0), "TaskId").asText("");
                        List<String> known = new ArrayList<>(accepted.get());
                        known.add(task);
                        accepted.set(Collections.unmodifiableList(known));
                        service.life.check(c);
                        raw =
                                cloud().resource(
                                                c,
                                                "knowledge",
                                                "",
                                                "AnonymousStartKnowledgeFileDownloadTasks",
                                                "2020-10-02",
                                                params(
                                                        "knowledgeSpaceId",
                                                        r.knowledgeSpaceId,
                                                        "uuid",
                                                        key,
                                                        "taskIds.1",
                                                        task));
                        List<JsonNode> matches = new ArrayList<>();
                        for (JsonNode item : requiredList(raw, "TaskResults")) {
                            if (field(item, "TaskId").asText("").equals(task)) {
                                matches.add(item);
                            }
                        }
                        if (matches.size() != 1) {
                            throw new BusinessException("PROTOCOL_ERROR", "unknown");
                        }
                        String url = field(matches.get(0), "Url").asText("");
                        try {
                            java.net.URI u = java.net.URI.create(url);
                            if (!"https".equals(u.getScheme())
                                    || u.getHost() == null
                                    || u.getUserInfo() != null) {
                                throw invalid();
                            }
                        } catch (RuntimeException e) {
                            throw new BusinessException("PROTOCOL_ERROR", "unknown");
                        }
                        DownloadKnowledgeFileResult out = new DownloadKnowledgeFileResult();
                        out.taskId = task;
                        out.fileId = f.fileId;
                        out.fileName = fallback(field(tasks.get(0), "FileName").asText(""), f.fileName);
                        out.url = url;
                        result.add(out);
                    }
                    return result;
                });
        // Preserve only identities decoded before the original completion owner fires.
        // As in SkillManager.invokeTasks, no timer, retry or second state owner is introduced.
        return operation.handle((value, error) -> {
            if (error == null) return value;
            Throwable cause = error;
            while ((cause instanceof java.util.concurrent.CompletionException || cause instanceof java.util.concurrent.ExecutionException)
                    && cause.getCause() != null) cause = cause.getCause();
            List<String> ids = accepted.get();
            if (ids.isEmpty()) {
                if (cause instanceof RuntimeException) throw (RuntimeException) cause;
                throw new java.util.concurrent.CompletionException(cause);
            }
            BusinessException failure = cause instanceof BusinessException ? (BusinessException) cause
                    : new BusinessException("PROTOCOL_ERROR", "unknown");
            throw new BusinessException(failure.getCode(), "unknown", failure.isRetryable(),
                    failure.getTraceId() != null ? failure.getTraceId() : ctx == null ? null : ctx.getTraceId(),
                    failure.getHttpStatus(), failure.getRemoteCode(), failure.getRequestId(), ids);
        });
    }

    public CompletionStage<DownloadUrlInfo> getDownloadUrl(
            GetDownloadUrlRequest request, CallContext ctx) {
        return getDownloadURL(request, ctx);
    }

    public CompletionStage<Snapshot<ExpertDirectory>> getExpertDirectory(
            ExpertQuery request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    if (empty(r.runtimeId) || empty(r.primaryAgentId)) throw invalid();
                    return service.remote(
                            c,
                            r.runtimeId,
                            "expertDirectory",
                            object("primaryAgentId", r.primaryAgentId),
                            ExpertDirectory.class);
                });
    }

        public CompletionStage<Page<Expert>> listExperts(ExpertQuery request, CallContext ctx) { return listExperts(request, null, ctx); }
    public CompletionStage<Page<Expert>> listExperts(ExpertQuery request, ListOptions options, CallContext ctx) { try { final ListOptions frozenOptions=ListPagination.copy(options); final ExpertQuery frozenRequest=request==null?null:freeze(request); return readListExperts(frozenRequest, ctx).thenApply(v -> { return lists.snapshot("listExperts", frozenRequest, frozenOptions,v); }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<Snapshot<List<Expert>>> readListExperts(ExpertQuery request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    if (empty(r.runtimeId) || empty(r.primaryAgentId)) throw invalid();
                    BusinessService.Target target = service.runtime(c, r.runtimeId);
                    JsonNode value =
                            service.queries.read(
                                    c,
                                    r.runtimeId,
                                    "experts",
                                    object("primaryAgentId", r.primaryAgentId));
                    if (!service.current(target)) throw error("FORBIDDEN");
                    List<Expert> rows = new ArrayList<>();
                    for (JsonNode item : value) rows.add(Json.convert(item, Expert.class));
                    return BusinessService.snapshot(
                            rows,
                            BusinessService.projection(
                                    "ready", "partial", target.installation, hash(value)));
                });
    }

    public CompletionStage<Snapshot<AgentModelCatalog>> getAgentModelCatalog(
            ModelCatalogQuery request, CallContext ctx) {
        return invoke(
                request,
                ctx,
                (c, r) -> {
                    if (empty(r.runtimeId)
                            || empty(r.agentId)
                            || !empty(r.consistency)
                                    && !Arrays.asList("cache", "refresh").contains(r.consistency))
                        throw invalid();
                    AgentModelCatalog result;
                    Projection projection;
                    if ("refresh".equals(r.consistency)) {
                        Snapshot<AgentModelCatalog> fresh =
                                service.remote(
                                        c,
                                        r.runtimeId,
                                        "modelCatalog",
                                        object("agentId", r.agentId),
                                        AgentModelCatalog.class);
                        result = fresh.data;
                        projection = fresh.projection;
                    } else {
                        Snapshot<List<Model>> cached = service.models(c, r);
                        result = new AgentModelCatalog();
                        result.models = cached.data;
                        projection = cached.projection;
                    }
                    if (empty(result.defaultModelId)) {
                        List<Model> defaults = new ArrayList<>();
                        for (Model model : result.models)
                            if (Json.tree(model).path("isDefault").asBoolean()) defaults.add(model);
                        if (defaults.size() == 1) result.defaultModelId = defaults.get(0).modelId;
                    }
                    return BusinessService.snapshot(result, projection);
                });
    }

}
