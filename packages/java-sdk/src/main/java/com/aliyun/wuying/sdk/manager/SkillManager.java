package com.aliyun.wuying.sdk.manager;
import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.business.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import com.fasterxml.jackson.databind.JsonNode;
import java.util.*;
import java.util.concurrent.*;
import static com.aliyun.wuying.sdk.internal.business.CloudService.*;
public final class SkillManager extends BaseManager {
    private final CloudService cloud;
    public SkillManager(BusinessService service) { super(service); cloud = new CloudService(service); }
        public CompletionStage<Page<SkillCategory>> listCategories(CallContext ctx) { return listCategories(null, ctx); }
    public CompletionStage<Page<SkillCategory>> listCategories(ListOptions options, CallContext ctx) { try { final ListOptions frozenOptions=ListPagination.copy(options); return readListCategories(ctx).thenApply(v -> { return lists.page("listCategories", null, frozenOptions,v); }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<List<SkillCategory>> readListCategories(CallContext ctx) { return service.submit(ctx, c -> convertList(cloud.skill(c, "ListCategories", params()), "Categories", SkillCategory.class)); }
        public CompletionStage<Page<InstalledSkill>> listInstalledSkills(ListInstalledSkillsRequest request, CallContext ctx) { return listInstalledSkills(request, null, ctx); }
    public CompletionStage<Page<InstalledSkill>> listInstalledSkills(ListInstalledSkillsRequest request, ListOptions options, CallContext ctx) { try { final ListOptions frozenOptions=ListPagination.copy(options); final ListInstalledSkillsRequest frozenRequest=request==null?null:freeze(request); return readListInstalledSkills(frozenRequest, ctx).thenApply(v -> { return lists.page("listInstalledSkills", frozenRequest, frozenOptions,v); }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<List<InstalledSkill>> readListInstalledSkills(ListInstalledSkillsRequest request, CallContext ctx) { return invoke(request, ctx, (c,r) -> convertList(cloud.skill(c, "ListInstalledSkills", withSubAgentProvider(params("DesktopId", identity(r.runtimeId, r.desktopId), "CategoryId", r.categoryId, "SkillName", r.skillName), r.subAgentProvider)), "InstalledSkills", InstalledSkill.class)); }
        public CompletionStage<Page<AgentAuthedSkill>> listAgentAuthedSkills(ListAgentAuthedSkillsRequest request, CallContext ctx) { return listAgentAuthedSkills(request, null, ctx); }
    public CompletionStage<Page<AgentAuthedSkill>> listAgentAuthedSkills(ListAgentAuthedSkillsRequest request, ListOptions options, CallContext ctx) { try { final ListOptions frozenOptions=ListPagination.copy(options); final ListAgentAuthedSkillsRequest frozenRequest=request==null?null:freeze(request); return readListAgentAuthedSkills(frozenRequest, ctx).thenApply(v -> { if(v.skills.size()<v.totalCount)throw new BusinessException("UNSUPPORTED","not_started");return lists.page("listAgentAuthedSkills", frozenRequest, frozenOptions,v.skills); }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<ListAgentAuthedSkillsResult> readListAgentAuthedSkills(ListAgentAuthedSkillsRequest request, CallContext ctx) { return invoke(request, ctx, (c,r) -> { if (empty(r.runtimeId)) { throw invalid(); } return Json.convert(cloud.skill(c, "ListAgentAuthedSkills", withSubAgentProvider(params("IdentityId", r.runtimeId, "AgentPlatform", r.agentPlatform, "AgentProvider", r.agentProvider), r.subAgentProvider)), ListAgentAuthedSkillsResult.class); }); }
    public CompletionStage<List<OperationTask>> setSkillEnabled(SetSkillEnabledRequest request, CallContext ctx) { return invokeTasks(request, ctx, (c,r) -> {
        Map<String,String> p = withSubAgentProvider(params("DesktopId", identity(r.runtimeId, r.desktopId), "Enabled", String.valueOf(r.enabled)), r.subAgentProvider); required(r.skillNames); numbered(p, "SkillNames", r.skillNames);
        JsonNode raw = payload(cloud.skill(c, "SetSkillEnabled", p)); List<String> ids = new ArrayList<>(); for (JsonNode id : taskGroup(raw, "TaskIds")) { ids.add(taskId(id)); } return ids;
    }); }
    public CompletionStage<List<OperationTask>> entInstallSkills(EntInstallSkillsRequest request, CallContext ctx) { return invokeTasks(request, ctx, (c,r) -> { Map<String,String> p = withSubAgentProvider(params("IdentityId", identity(r.runtimeId, ""), "AgentProvider", r.agentProvider, "AgentPlatform", r.agentPlatform), r.subAgentProvider); required(r.skillIds); numbered(p, "SkillIds", r.skillIds); return taskIds(cloud.skill(c, "EntInstallSkills", p)); }); }
    public CompletionStage<List<OperationTask>> entUninstallSkills(EntUninstallSkillsRequest request, CallContext ctx) { return invokeTasks(request, ctx, (c,r) -> { Map<String,String> p = withSubAgentProvider(params("IdentityId", identity(r.runtimeId, ""), "AgentProvider", r.agentProvider, "AgentPlatform", r.agentPlatform), r.subAgentProvider); if (r.skillInfos == null || r.skillInfos.isEmpty() || r.skillInfos.size() > 1000) { throw invalid(); } for (int i = 0; i < r.skillInfos.size(); i++) { UninstallSkillInfo info = r.skillInfos.get(i); if (info == null || empty(info.skillId)) { throw invalid(); } p.put("SkillInfos." + (i+1) + ".SkillId", info.skillId); if (!empty(info.skillName)) { p.put("SkillInfos." + (i+1) + ".SkillName", info.skillName); } } return taskIds(cloud.skill(c, "EntUninstallSkills", p)); }); }
    private static Map<String,String> withSubAgentProvider(Map<String,String> params, String provider) {
        if (provider != null) {
            if (!provider.matches("[A-Za-z-]{1,64}")) { throw invalid(); }
            params.put("SubAgentProvider", provider);
        }
        return params;
    }
    // This parser is called only after the original skill mutation has returned.
    // Keep CloudService's missing/null/empty envelope semantics, but never label
    // a malformed post-write container as if the mutation had not started.
    private static JsonNode taskGroup(JsonNode raw, String key) {
        try { return list(raw, key); }
        catch (BusinessException failure) {
            if (!"PROTOCOL_ERROR".equals(failure.getCode())) throw failure;
            throw new BusinessException("PROTOCOL_ERROR", "unknown");
        }
    }
    private static String taskId(JsonNode id) {
        if (!id.isTextual() || id.textValue().trim().isEmpty())
            throw new BusinessException("PROTOCOL_ERROR", "unknown");
        return id.textValue();
    }
    private static List<String> taskIds(JsonNode raw) { List<String> ids = new ArrayList<>(); for (JsonNode task : taskGroup(raw, "OperationTasks")) { ids.add(taskId(field(task, "TaskId"))); } return ids; }
    private <R> CompletionStage<List<OperationTask>> invokeTasks(R request, CallContext ctx,
            java.util.function.BiFunction<CallContext,R,List<String>> submit) {
        java.util.concurrent.atomic.AtomicReference<List<String>> accepted =
                new java.util.concurrent.atomic.AtomicReference<>(Collections.emptyList());
        CompletionStage<List<OperationTask>> operation = invoke(request, ctx, (c,r) -> {
            List<String> ids = submit.apply(c,r);
            if (ids == null || ids.size() > 1000 || new HashSet<>(ids).size() != ids.size()
                    || ids.stream().anyMatch(id -> id == null || id.trim().isEmpty()))
                throw new BusinessException("PROTOCOL_ERROR", "unknown");
            List<String> original = Collections.unmodifiableList(new ArrayList<>(ids));
            accepted.set(original);
            return waitTasks(c, original);
        });
        // Decorate the original public completion, including its existing owner
        // deadline/cancellation/close paths. No new timer or execution owner.
        return operation.handle((value,error) -> {
            if (error == null) return value;
            Throwable cause = error;
            while ((cause instanceof CompletionException || cause instanceof ExecutionException) && cause.getCause() != null)
                cause = cause.getCause();
            List<String> ids = accepted.get();
            if (ids.isEmpty()) {
                if (cause instanceof RuntimeException) throw (RuntimeException) cause;
                throw new CompletionException(cause);
            }
            BusinessException failure = cause instanceof BusinessException ? (BusinessException) cause
                    : new BusinessException("PROTOCOL_ERROR", "unknown");
            throw new BusinessException(failure.getCode(), "unknown", failure.isRetryable(), failure.getTraceId() != null ? failure.getTraceId() : ctx == null ? null : ctx.getTraceId(),
                    failure.getHttpStatus(), failure.getRemoteCode(), failure.getRequestId(), ids);
        });
    }
    private List<OperationTask> waitTasks(CallContext ctx, List<String> ids) {
        Map<String,OperationTask> done = new HashMap<>(); long start = System.nanoTime();
        while (done.size() < ids.size()) {
            service.life.check(ctx); if (System.nanoTime() - start >= TimeUnit.SECONDS.toNanos(60)) { throw new BusinessException("TIMEOUT", "unknown"); }
            for (int i = 0; i < ids.size(); i += 100) {
                List<String> batch = ids.subList(i, Math.min(ids.size(), i+100));
                for (OperationTask task : readOriginalTasks(ctx, batch)) { if (task == null || !batch.contains(task.taskId) || task.operationStatus == null || task.operationStatus.trim().isEmpty()) { throw new BusinessException("PROTOCOL_ERROR", "unknown"); } if (task.operationStatus.equalsIgnoreCase("success") || task.operationStatus.equalsIgnoreCase("failed")) { done.put(task.taskId, task); } }
            }
            if (done.size() < ids.size()) { long wake = System.nanoTime() + TimeUnit.SECONDS.toNanos(2); while (System.nanoTime() < wake) { service.life.check(ctx); java.util.concurrent.locks.LockSupport.parkNanos(Math.min(TimeUnit.MILLISECONDS.toNanos(50), wake - System.nanoTime())); if (Thread.currentThread().isInterrupted()) { throw Values.error("CANCELLED"); } } }
        }
        List<OperationTask> result = new ArrayList<>(); for (String id : ids) { result.add(done.get(id)); } return result;
    }
    private List<OperationTask> readOriginalTasks(CallContext ctx, List<String> ids) {
        Map<String,String> batch = params(); numbered(batch, "TaskIds", ids);
        try { return convertList(cloud.skill(ctx, "BatchGetOperationTask", batch), "OperationTasks", OperationTask.class); }
        catch (BusinessException failure) {
            // Match the existing Node deployed-metadata compatibility exactly.
            // This changes only reads for already accepted, nonempty original IDs.
            if (!Integer.valueOf(400).equals(failure.getHttpStatus()) || !"Missing.TaskIds".equals(failure.getRemoteCode())
                    || ids.isEmpty() || ids.size() > 100 || ids.stream().anyMatch(id -> id == null || id.trim().isEmpty())) throw failure;
            List<OperationTask> tasks = new ArrayList<>();
            for (String id : ids) {
                JsonNode value = field(payload(cloud.skill(ctx, "GetOperationTask", params("TaskId", id))), "OperationTask");
                if (!value.isObject()) throw new BusinessException("PROTOCOL_ERROR", "unknown");
                OperationTask task = com.aliyun.wuying.sdk.internal.protocol.Json.convert(value, OperationTask.class);
                if (!id.equals(task.taskId)) throw new BusinessException("PROTOCOL_ERROR", "unknown");
                tasks.add(task);
            }
            return tasks;
        }
    }
    private static String identity(String runtime, String desktop) { String id = Values.fallback(runtime, desktop); if (empty(id)) { throw invalid(); } return id; }
    private static void required(List<String> values) { if (values == null || values.isEmpty()) { throw invalid(); } }
}
