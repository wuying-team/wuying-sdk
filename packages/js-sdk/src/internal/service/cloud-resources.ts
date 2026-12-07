import { ListPagination, splitListOptions, cloudListOwner } from './business/list-pagination';
import type { ListOptions } from '../../model/business';
import type { ServiceContainer } from '../container/container';
import type { ExecutionContext } from '../../model/credential';
import { isUserLoginAuth } from '../../model/credential';
import type * as W from '../../model/wydrive';
import type * as K from '../../model/knowledge';
import * as drive from '../integrate/cloudapi/wydrive-api';
import * as knowledge from '../integrate/cloudapi/knowledge-api';
import { randomUUID } from '../integrate/cloudapi/crypto-compat';
import { BusinessError, text } from './business/common';

/** Independent authenticated HTTP resources. Never initializes the IM transport. */
export class CloudResources {
  private readonly lists = new ListPagination(() => cloudListOwner(this.container));

  async describeWyDrives(ctx: ExecutionContext, request: W.DescribeWyDrivesRequest & ListOptions = {}) {
    const [req, options] = splitListOptions(request), value = await this.readDescribeWyDrives(ctx, req);
    const {drives, ...metadata} = value;
    return {...metadata, ...this.lists.page(drives, options, {method:'describeWyDrives', ...req})};
  }
  async describeWyDriveFiles(ctx: ExecutionContext, request: Omit<W.DescribeWyDriveFilesRequest, 'pageNumber' | 'pageSize'> & ListOptions) {
    const [req, options] = splitListOptions(request);
    if ('pageNumber' in req || 'pageSize' in req) throw new BusinessError('INVALID_ARGUMENT', 'Use limit and cursor');
    return this.lists.numbered(options, {method:'describeWyDriveFiles', ...req}, async (pageNumber, pageSize) => {
      const value = await this.readDescribeWyDriveFiles(ctx, {...req, pageNumber, pageSize});
      return {items: value.files, totalCount: value.totalCount};
    });
  }
  async listAgentKnowledgeSpaces(ctx: ExecutionContext, request: K.ListAgentKnowledgeSpacesRequest & ListOptions) {
    const [req, options] = splitListOptions(request);
    return this.lists.page(await this.readListAgentKnowledgeSpaces(ctx, req), options, {method:'listAgentKnowledgeSpaces', ...req});
  }
  async listKnowledgeFiles(ctx: ExecutionContext, request: Omit<K.ListKnowledgeFilesRequest, 'pageNumber' | 'pageSize'> & ListOptions) {
    const [req, options] = splitListOptions(request);
    if ('pageNumber' in req || 'pageSize' in req) throw new BusinessError('INVALID_ARGUMENT', 'Use limit and cursor');
    return this.lists.numbered(options, {method:'listKnowledgeFiles', ...req}, async (pageNumber, pageSize) => {
      const value = await this.readListKnowledgeFiles(ctx, {...req, pageNumber, pageSize});
      return {items: value.files, totalCount: value.totalCount};
    });
  }

  constructor(private container: ServiceContainer, private checkOpen: () => void) {}
  private async auth(ctx: ExecutionContext) {
    this.checkOpen();
    if (ctx.signal?.aborted) throw new BusinessError('CANCELLED', 'Cancelled');
    const cred = this.container.credential();
    if (!isUserLoginAuth(cred.type())) throw new BusinessError('UNAUTHENTICATED', 'User login required');
    await cred.waitForReady?.(ctx);
    this.checkOpen();
    if (ctx.signal?.aborted) throw new BusinessError('CANCELLED', 'Cancelled');
    const loginToken = cred.getLoginToken?.() || '', sessionId = cred.getSessionId?.() || '';
    if (!loginToken || !sessionId) throw new BusinessError('UNAUTHENTICATED', 'Incomplete login');
    return {loginToken, sessionId, clientId: this.container.config().clientId()};
  }
  private pagination(req: {pageNumber?: number; pageSize?: number}) {
    for (const value of [req.pageNumber, req.pageSize]) if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) throw new BusinessError('INVALID_ARGUMENT', 'Invalid pagination');
  }
  private file(req: W.GetDownloadUrlRequest) {
    text(req.regionId, 'regionId'); text(req.wyDriveId, 'wyDriveId');
    if (!req.fileId && !req.filePath) throw new BusinessError('INVALID_ARGUMENT', 'File identity required');
  }
  private async readDescribeWyDrives(ctx: ExecutionContext, req: W.DescribeWyDrivesRequest = {}) {
    const auth = await this.auth(ctx);
    return drive.describeWyDrives(this.container.salesClient(), ctx, {...req, productType: req.productType || 'AIAgentProducts', ...auth});
  }
  private async readDescribeWyDriveFiles(ctx: ExecutionContext, req: W.DescribeWyDriveFilesRequest & {pageNumber?:number;pageSize?:number}) {
    text(req.regionId, 'regionId'); text(req.wyDriveId, 'wyDriveId'); this.pagination(req);
    // New conversations are not legacy JVS sessions.
    if (req.jvsSessionId) throw new BusinessError('UNSUPPORTED', 'Legacy session filter is not supported');
    const auth = await this.auth(ctx);
    return drive.describeWyDriveFiles(this.container.salesClientForRegion(req.regionId), ctx, {...req, productType: req.productType || 'AIAgentProducts', ...auth});
  }
  async getDownloadUrl(ctx: ExecutionContext, req: W.GetDownloadUrlRequest) {
    this.file(req); const auth = await this.auth(ctx);
    return drive.getDownloadUrl(this.container.salesClientForRegion(req.regionId), ctx, {...req, productType: req.productType || 'AIAgentProducts', ...auth});
  }
  async deleteWyDriveFile(ctx: ExecutionContext, req: W.DeleteWyDriveFileRequest) {
    this.file(req); const auth = await this.auth(ctx);
    // No automatic write retries.
    return drive.deleteWyDriveFile(this.container.salesClientForRegion(req.regionId), ctx, {...req, productType: req.productType || 'AIAgentProducts', ...auth});
  }
  private async readListAgentKnowledgeSpaces(ctx: ExecutionContext, req: K.ListAgentKnowledgeSpacesRequest) {
    text(req.agentId, 'agentId'); text(req.agentType, 'agentType');
    const auth = await this.auth(ctx);
    return (await knowledge.listAgentKnowledgeSpaces(this.container.skillMgmtClient(), ctx, {...req, ...auth})).knowledgeSpaces;
  }
  private async readListKnowledgeFiles(ctx: ExecutionContext, req: K.ListKnowledgeFilesRequest & {pageNumber?:number;pageSize?:number}) {
    text(req.knowledgeSpaceId, 'knowledgeSpaceId'); this.pagination(req);
    const auth = await this.auth(ctx);
    return knowledge.listKnowledgeFiles(this.container.skillMgmtClient(), ctx, {...req, ...auth});
  }
  async downloadKnowledgeFiles(ctx: ExecutionContext, req: K.DownloadKnowledgeFilesRequest): Promise<K.DownloadKnowledgeFileResult[]> {
    text(req.knowledgeSpaceId, 'knowledgeSpaceId');
    if (!Array.isArray(req.files) || !req.files.length) throw new BusinessError('INVALID_ARGUMENT', 'Files required');
    req.files.forEach(f => text(f.fileId, 'fileId'));
    const uuid = req.uuid || await randomUUID(), results: K.DownloadKnowledgeFileResult[] = [];
    // One file per task prevents positional association with reordered server tasks.
    for (const [index, file] of req.files.entries()) {
      const auth = await this.auth(ctx);
      const common = {knowledgeSpaceId: req.knowledgeSpaceId, uuid: uuid + '-' + index, ...auth};
      const {tasks} = await knowledge.initKnowledgeFileDownloadTasks(this.container.skillMgmtClient(), ctx, {...common, files: [file]});
      if (tasks.length !== 1 || !tasks[0].taskId) throw new BusinessError('PROTOCOL_ERROR', 'Ambiguous download task');
      const refreshedAuth = await this.auth(ctx);
      const {taskResults} = await knowledge.startKnowledgeFileDownloadTasks(this.container.skillMgmtClient(), ctx, {...common, ...refreshedAuth, taskIds: [tasks[0].taskId]});
      const matches = taskResults.filter(t => t.taskId === tasks[0].taskId);
      if (matches.length !== 1 || !matches[0].url) throw new BusinessError('PROTOCOL_ERROR', 'Missing download URL');
      results.push({taskId: tasks[0].taskId, fileId: file.fileId, fileName: tasks[0].fileName || file.fileName || '', url: matches[0].url});
    }
    return results;
  }
}
