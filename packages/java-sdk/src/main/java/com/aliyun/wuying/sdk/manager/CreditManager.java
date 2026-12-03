package com.aliyun.wuying.sdk.manager;
import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.business.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.aliyun.wuying.sdk.model.*;
import java.util.*;
import java.util.concurrent.CompletionStage;
import static com.aliyun.wuying.sdk.internal.business.CloudService.*;
public final class CreditManager extends BaseManager {
    private final CloudService cloud;
    public CreditManager(BusinessService service) { super(service); cloud = new CloudService(service); }
        public CompletionStage<Page<CreditPackageAgent>> describeCreditPackageAgents(DescribeCreditPackageAgentsRequest request, CallContext ctx) { return describeCreditPackageAgents(request, null, ctx); }
    public CompletionStage<Page<CreditPackageAgent>> describeCreditPackageAgents(DescribeCreditPackageAgentsRequest request, ListOptions options, CallContext ctx) { try { final ListOptions frozenOptions=ListPagination.copy(options); final DescribeCreditPackageAgentsRequest frozenRequest=request==null?null:freeze(request); return readDescribeCreditPackageAgents(frozenRequest, ctx).thenApply(v -> { return lists.page("describeCreditPackageAgents", frozenRequest, frozenOptions,v); }); } catch(BusinessException e) { return failed(e); } }
    private CompletionStage<List<CreditPackageAgent>> readDescribeCreditPackageAgents(DescribeCreditPackageAgentsRequest request, CallContext ctx) {
        return packages(request, ctx, true);
    }
    CompletionStage<List<CreditPackageAgent>> legacyPackages(DescribeCreditPackageAgentsRequest request, CallContext ctx) {
        return packages(request == null ? new DescribeCreditPackageAgentsRequest() : request, ctx, false);
    }
    private CompletionStage<List<CreditPackageAgent>> packages(DescribeCreditPackageAgentsRequest request, CallContext ctx, boolean explicit) {
        return invoke(request, ctx, (c,r) -> {
        if (explicit && (r.agentType == null || r.agentType.trim().isEmpty() || r.agentIds == null
                || r.agentIds.isEmpty() || r.agentIds.stream().anyMatch(id -> id == null || id.trim().isEmpty()))) throw invalid();
        Map<String,String> p = params("AgentType", r.agentType); numbered(p, "AgentIds", r.agentIds); if (r.fillAgent) { p.put("FillAgent", "true"); } return convertList(cloud.sales(c, "AnonymousDescribeCreditPackageAgents", p), "Agents", CreditPackageAgent.class); }); }
    public CompletionStage<CreditUsageInfo> describeCreditUsageInfo(DescribeCreditUsageInfoRequest request, CallContext ctx) {
        return usage(request, ctx, true);
    }
    CompletionStage<CreditUsageInfo> legacyUsage(DescribeCreditUsageInfoRequest request, CallContext ctx) {
        return usage(request == null ? new DescribeCreditUsageInfoRequest() : request, ctx, false);
    }
    private CompletionStage<CreditUsageInfo> usage(DescribeCreditUsageInfoRequest request, CallContext ctx, boolean explicit) {
        return invoke(request, ctx, (c,r) -> {
        if (explicit && (!Arrays.asList("User", "Agent").contains(r.usageType)
                || "Agent".equals(r.usageType) && (r.agentIds == null || r.agentIds.isEmpty()
                        || r.agentIds.stream().anyMatch(id -> id == null || id.trim().isEmpty())))) throw invalid();
        Map<String,String> p = params("UsageType", r.usageType); if (!"User".equals(r.usageType)) { numbered(p, "InstanceIds", r.agentIds); if (r.fillAgent) { p.put("FillInstance", "true"); } } CreditUsageInfo result = Json.convert(payload(cloud.sales(c, "AnonymousDescribeCreditUsageInfo", p)), CreditUsageInfo.class); for (CreditUsageInfoItem item : result.usageInfoList) { if (item.usageInfo != null) { item.usageInfo.periodTotalCredit /= 100000.0; item.usageInfo.periodUsedCredit /= 100000.0; } } return result; }); }
}
