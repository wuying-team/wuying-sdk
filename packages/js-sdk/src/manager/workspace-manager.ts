import { ListPagination, splitListOptions, flattenPage } from '../internal/service/business/list-pagination';
import { imGroupRequest, imGroupResult } from '../internal/service/business/im-group-attachments';
import type * as M from '../model/business';
import { BusinessError, int64, record, text } from '../internal/service/business/common';
import { Service, ref, runtime, stateResult } from '../internal/service/business/service';
import { strings } from '../internal/service/business/manager-validation';
export class WorkspaceManager implements M.WorkspaceManager {
  private readonly listPagination = new ListPagination(() => this.service.paginationOwner?.());
  async listWorkspaces(ctx: M.Context, request: (M.RuntimeRef & {parentWorkspaceId?:string}) & M.ListOptions) { const [req, options] = splitListOptions(request); const value = await this.readListWorkspaces(ctx, req); if (value.data.truncated) throw new BusinessError('UNSUPPORTED', 'Upstream workspace list is truncated without continuation'); const {entries: values, ...metadata} = value.data; return {...metadata, ...this.listPagination.page(values, options, {method: 'listWorkspaces', ...req}), projection: value.projection}; }
  constructor(private service: Service) {}
  private readListWorkspaces(ctx:M.Context,req:M.RuntimeRef & {parentWorkspaceId?:string}) { runtime(req,['parentWorkspaceId']);return this.service.remoteRead(ctx,req,'workspaces',{parentRef:req.parentWorkspaceId},value=>{const r=record(value);if(!Array.isArray(r.entries))throw new BusinessError('PROTOCOL_ERROR','Invalid workspace page');return {current:workspace(r.current),...(typeof r.parentRef==='string'?{parentWorkspaceId:r.parentRef}:{}),entries:r.entries.map(workspace),truncated:r.truncated===true};}); }
  createWorkspace(ctx:M.Context,req:M.RuntimeRef & {name:string}) {return this.service.command(ctx,req,'workspace.create',['name'],['name'],workspace);}
}


function workspace(value:unknown):M.Workspace {const r=record(value);return {workspaceId:text(r.workspaceRef,'workspaceRef'),name:typeof r.name==='string'?r.name:'',displayPath:typeof r.displayPath==='string'?r.displayPath:''};}