import { ListPagination, splitListOptions, flattenPage, cloudListOwner } from '../internal/service/business/list-pagination';
import type * as M from '../model/business';
import type { CreditPackageAgent } from '../model/credit';
import type { ExecutionContext } from '../model/credential';
import type { ServiceContainer } from '../internal/container/container';
import type { DescribeCreditUsageInfoRequest } from '../model/credit';

export interface CreditPackageQuery { agentType: string; agentIds: string[]; fillAgent?: boolean }
/** Independent HTTP queries. Does not construct a legacy Agent/IM manager. */
export class CreditManager {
  private readonly listPagination = new ListPagination(() => cloudListOwner(this.container));
  async describeCreditPackageAgents(ctx: M.Context, request: (CreditPackageQuery) & M.ListOptions) { const [req, options] = splitListOptions(request); return this.listPagination.page(await this.readDescribeCreditPackageAgents(ctx, req), options, {method: 'describeCreditPackageAgents', ...req}); }
  constructor(private readonly container: ServiceContainer) {}
  private readDescribeCreditPackageAgents(ctx: ExecutionContext, req: CreditPackageQuery) {
    if (!req.agentType?.trim() || !req.agentIds?.length || req.agentIds.some(id => !id.trim())) throw new Error('Explicit billing agentType and agentIds are required');
    return this.container.creditService().describeCreditPackageAgents(ctx, req.agentType, req.agentIds, req.fillAgent ?? true);
  }
  describeCreditUsageInfo(ctx: ExecutionContext, req: DescribeCreditUsageInfoRequest) {
    if (!['User', 'Agent'].includes(req.usageType || '') || (req.usageType === 'Agent' && (!req.agentIds?.length || req.agentIds.some(id => !id.trim())))) throw new Error('Invalid credit usage scope');
    return this.container.creditService().describeCreditUsageInfo(ctx, req);
  }
}
