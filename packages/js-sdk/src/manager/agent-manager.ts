import { ListPagination, splitListOptions, flattenPage } from '../internal/service/business/list-pagination';
import type * as M from '../model/business';
import type { CloudResources } from '../internal/service/cloud-resources';
import { modelCatalog } from '../internal/service/business/model-catalog';
import { BusinessError } from '../internal/service/business/common';
import { Service, runtime } from '../internal/service/business/service';

export class AgentManager implements M.AgentManager {
  private readonly listPagination = new ListPagination(() => this.service.paginationOwner?.());
  async listAgents(ctx: M.Context, request: (M.RuntimeRef) & M.ListOptions) { const [req, options] = splitListOptions(request); return this.listPagination.snapshot(await this.readListAgents(ctx, req), options, {method: 'listAgents', ...req}); }
  async listAgentModels(ctx: M.Context, request: (M.AgentRef) & M.ListOptions) { const [req, options] = splitListOptions(request); return this.listPagination.snapshot(await this.readListAgentModels(ctx, req), options, {method: 'listAgentModels', ...req}); }
  async listExperts(ctx: M.Context, request: (M.RuntimeRef & {primaryAgentId:string}) & M.ListOptions) { const [req, options] = splitListOptions(request); return this.listPagination.snapshot(await this.readListExperts(ctx, req), options, {method: 'listExperts', ...req}); }
  constructor(private service: Service, private cloud?: CloudResources) {}
  private resources() { if (!this.cloud) throw new BusinessError('UNSUPPORTED', 'Cloud resources unavailable'); return this.cloud; }
  describeWyDrives(...args: Parameters<CloudResources['describeWyDrives']>) { return this.resources().describeWyDrives(...args); }
  describeWyDriveFiles(...args: Parameters<CloudResources['describeWyDriveFiles']>) { return this.resources().describeWyDriveFiles(...args); }
  getDownloadUrl(...args: Parameters<CloudResources['getDownloadUrl']>) { return this.resources().getDownloadUrl(...args); }
  deleteWyDriveFile(...args: Parameters<CloudResources['deleteWyDriveFile']>) { return this.resources().deleteWyDriveFile(...args); }
  listAgentKnowledgeSpaces(...args: Parameters<CloudResources['listAgentKnowledgeSpaces']>) { return this.resources().listAgentKnowledgeSpaces(...args); }
  listKnowledgeFiles(...args: Parameters<CloudResources['listKnowledgeFiles']>) { return this.resources().listKnowledgeFiles(...args); }
  downloadKnowledgeFiles(...args: Parameters<CloudResources['downloadKnowledgeFiles']>) { return this.resources().downloadKnowledgeFiles(...args); }


  private readListAgents(ctx: M.Context, req: M.RuntimeRef) { runtime(req); return this.service.catalogQuery(ctx, req, v => v.agents); }
  subscribeAgents(ctx: M.Context, req: M.RuntimeRef, observer: M.SubscriptionListener<M.Agent[]>) { runtime(req); return this.service.catalogObserve(ctx, req, v => v.agents, observer); }
  private readListAgentModels(ctx: M.Context, req: M.AgentRef) { runtime(req, ['agentId'], ['agentId']); return this.service.catalogQuery(ctx, req, v => { if (!v.modelCatalogReady) throw new BusinessError('SYNC_NOT_READY', 'Runtime model catalog is not synchronized'); return v.models.filter(m => m.agentId === req.agentId); },true); }
  private readListExperts(ctx:M.Context,req:M.RuntimeRef & {primaryAgentId:string}) { runtime(req,['primaryAgentId'],['primaryAgentId']);return this.service.remoteRead(ctx,req,'experts',{primaryAgentId:req.primaryAgentId},d=>{if(!Array.isArray(d))throw new BusinessError('PROTOCOL_ERROR','Invalid expert directory');return d as M.Expert[];}); }
  /** Additive scoped directory API; legacy listExperts/projection semantics are unchanged. */
  getExpertDirectory(ctx: M.Context, req: M.RuntimeRef & {primaryAgentId: string}) {
    runtime(req, ['primaryAgentId'], ['primaryAgentId']);
    const ref = {runtimeId: req.runtimeId, primaryAgentId: req.primaryAgentId};
    return this.service.remoteRead(ctx, ref, 'expertDirectory', {primaryAgentId: ref.primaryAgentId}, value => {
      const d = value as M.ExpertDirectory;
      if (!d || d.runtimeId !== ref.runtimeId || d.primaryAgentId !== ref.primaryAgentId || !Array.isArray(d.experts) || typeof d.complete !== 'boolean')
        throw new BusinessError('PROTOCOL_ERROR', 'Invalid expert directory');
      return d;
    });
  }

  getAgentModelCatalog(ctx: M.Context, req: M.AgentRef & {consistency?:'cache'|'refresh'}) {
    runtime(req, ['agentId','consistency'], ['agentId']); if(req.consistency&& !['cache','refresh'].includes(req.consistency))throw new BusinessError('INVALID_ARGUMENT','Invalid consistency');
    if(req.consistency==='refresh')return this.service.remoteRead(ctx,req,'modelCatalog',{agentId:req.agentId},d=>modelCatalog(d));
    return this.service.catalogQuery(ctx, req, (v): M.AgentModelCatalog => {
      if (!v.modelCatalogReady) throw new BusinessError('SYNC_NOT_READY', 'Runtime model catalog is not synchronized');
      const models = v.models.filter(m => m.agentId === req.agentId), defaults = models.filter(m => m.isDefault === true);
      return { models, ...(defaults.length === 1 ? { defaultModelId: defaults[0].modelId } : {}) };
    },true);
  }

}
