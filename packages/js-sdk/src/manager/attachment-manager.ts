import { ListPagination, splitListOptions, flattenPage } from '../internal/service/business/list-pagination';
import { imGroupRequest, imGroupResult } from '../internal/service/business/im-group-attachments';
import type * as M from '../model/business';
import { BusinessError, int64, record, text } from '../internal/service/business/common';
import { Service, ref, runtime, stateResult } from '../internal/service/business/service';
import { strings } from '../internal/service/business/manager-validation';
export class AttachmentManager implements M.AttachmentManager {
  private readonly listPagination = new ListPagination(() => this.service.paginationOwner?.());
  async listDraftAttachments(ctx: M.Context, request: (M.DraftRef) & M.ListOptions) { const [req, options] = splitListOptions(request); const value = await this.readListDraftAttachments(ctx, req);  const {items: values, ...metadata} = value.data; return {...metadata, ...this.listPagination.page(values, options, {method: 'listDraftAttachments', ...req}), projection: value.projection}; }
  constructor(private service: Service) {}
  attachCloudFile(ctx:M.Context,req:M.AttachCloudFileRequest):Promise<M.Attachment> {
    ref(req,['clientCommandId','file'],['clientCommandId']);
    const file=record(req.file);
    for(const key of Object.keys(file)) if(!['regionId','driveId','fileId','storageEnvironment'].includes(key)) throw new BusinessError('INVALID_ARGUMENT','Unexpected cloud file field');
    const wire={runtimeId:req.runtimeId,conversationId:req.conversationId,operationId:req.clientCommandId,
      regionId:file.regionId as string,driveId:file.driveId as string,fileId:file.fileId as string,
      ...(file.storageEnvironment===undefined?{}:{storageEnvironment:file.storageEnvironment as 'online'|'pre'})};
    imGroupRequest(wire);
    const {runtimeId,...coordinates}=wire;
    return this.service.imGroupAttachment(ctx,wire,'attach',{schemaVersion:1,...coordinates},value=>{
      const result=imGroupResult(value,wire);
      if(result.state!=='ready')throw new BusinessError('PROTOCOL_ERROR','Cloud file attachment was not confirmed','unknown');
      const {attachmentId,name,mime,size,kind}=result;
      return {attachmentId,name,mime,size,...(kind===undefined?{}:{kind})};
    });
  }

  stageDraftAttachment(ctx:M.Context,req:M.DraftRef & {file:Blob;name:string;uploadId:string}) {draft(req);text(req.uploadId,'uploadId');if(req.uploadId.length>128)throw new BusinessError('INVALID_ARGUMENT','uploadId exceeds 128 characters');if(!(req.file instanceof Blob)||!req.file.size||req.file.size>10485760||/[\\/\x00-\x1f]/.test(req.name))throw new BusinessError('INVALID_ARGUMENT','A 1..10 MiB Blob and file name are required');return this.service.command(ctx,req,'draft.stage',['draftId','file','name','uploadId'],['draftId','name','uploadId'],staged);}
  private readListDraftAttachments(ctx:M.Context,req:M.DraftRef) {runtime(req,['draftId'],['draftId']);draft(req);return this.service.remoteRead(ctx,req,'draft.list',{draftId:req.draftId},d=>draftSnapshot(d,req));}
  commitDraftAttachments(ctx:M.Context,req:M.DraftRef & {conversationId:string;attachmentIds:string[]}) {draft(req);strings(req.attachmentIds);if(!req.attachmentIds.length)throw new BusinessError('INVALID_ARGUMENT','Explicit attachment IDs are required');return this.service.command(ctx,req,'draft.commit',['draftId','conversationId','attachmentIds'],['draftId','conversationId'],d=>{if(!Array.isArray(d))throw new BusinessError('PROTOCOL_ERROR','Invalid committed attachments');return d.map(committed);});}
  discardDraftAttachments(ctx:M.Context,req:M.DraftRef & {attachmentIds:string[]}) {draft(req);strings(req.attachmentIds);if(!req.attachmentIds.length)throw new BusinessError('INVALID_ARGUMENT','Explicit attachment IDs are required');return this.service.command(ctx,req,'draft.discard',['draftId','attachmentIds'],['draftId'],d=>stateResult(d,['discarded'] as const));}
  getDraftAttachmentPreview(ctx:M.Context,req:M.DraftRef & {attachmentId:string}) {runtime(req,['draftId','attachmentId'],['draftId','attachmentId']);draft(req);return this.service.remoteRead(ctx,req,'draft.preview',{draftId:req.draftId,attachmentId:req.attachmentId},d=>{const r=record(d);if(r.attachmentId!==req.attachmentId)throw new BusinessError('PROTOCOL_ERROR','Preview identity mismatch');return {attachmentId:req.attachmentId,kind:text(r.kind,'kind'),...(typeof r.mime==='string'?{mime:r.mime}:{}),...(typeof r.title==='string'?{title:r.title}:{}),...(typeof r.text==='string'?{text:r.text}:{}),...(typeof r.dataUrl==='string'&&/^data:image\/(png|jpeg|gif|webp);base64,/.test(r.dataUrl)?{dataUrl:r.dataUrl}:{}),...(typeof r.unavailableReason==='string'?{unavailableReason:r.unavailableReason}:{})};});}
  stageAttachment(ctx: M.Context, req: M.ConversationRef & { file: Blob; name: string }) {
    if (!(req.file instanceof Blob)) throw new BusinessError('INVALID_ARGUMENT', 'file must be a Blob');
    if (!req.file.size || req.file.size > 10 * 1024 * 1024 || /[\\/\x00-\x1f]/.test(req.name)) throw new BusinessError('INVALID_ARGUMENT', 'Attachment requires a file name and 1..10 MiB');
    return this.service.command(ctx, req, 'attachment.stage', ['conversationId', 'file', 'name'], ['conversationId', 'name'], d => { const r = record(d); return { attachmentId: text(r.attachmentId, 'attachmentId'), name: text(r.name, 'name'), mime: text(r.mime, 'mime'), size: int64(r.size), expiresAt: r.expiresAt === undefined ? undefined : int64(r.expiresAt) }; });
  }
  discardAttachment(ctx: M.Context, req: M.ConversationRef & { attachmentId: string }) { return this.service.command(ctx, req, 'attachment.discard', ['conversationId', 'attachmentId'], ['conversationId', 'attachmentId'], d => stateResult(d, ['discarded'] as const)); }
  getAttachmentAccess(ctx: M.Context, req: M.ConversationRef & { attachmentId: string; purpose: 'preview' | 'download' }) {
    if (req.purpose !== 'preview' && req.purpose !== 'download') throw new BusinessError('INVALID_ARGUMENT', 'Invalid attachment purpose');
    return this.service.command(ctx, req, 'attachment.access', ['conversationId', 'attachmentId', 'purpose'], ['conversationId', 'attachmentId'], d => { const r = record(d); const url = new URL(text(r.url, 'url')); if (url.protocol !== 'https:') throw new BusinessError('PROTOCOL_ERROR', 'Attachment access requires HTTPS'); return { url: url.href, expiresAt: int64(r.expiresAt) }; });
  }
}


function draft(req:M.DraftRef){text(req.draftId,'draftId');if(req.draftId.length>512)throw new BusinessError('INVALID_ARGUMENT','Draft ID exceeds limit');}
function staged(value:unknown):M.StagedAttachment {const r=record(value);return {attachmentId:text(r.attachmentId,'attachmentId'),name:text(r.name,'name'),mime:text(r.mime,'mime'),size:int64(r.size),...(r.expiresAt===undefined?{}:{expiresAt:int64(r.expiresAt)})};}
function committed(value:unknown):M.CommittedAttachment {const r=record(value);return {attachmentId:text(r.id,'id'),kind:text(r.kind,'kind'),...(typeof r.name==='string'?{name:r.name}:{}),...(typeof r.mime==='string'?{mime:r.mime}:{}),...(r.size!=null?{size:int64(String(r.size))}:{})};}
function draftSnapshot(value:unknown,ref:M.DraftRef):M.DraftSnapshot {const r=record(value);if(r.draftId!==ref.draftId||!Array.isArray(r.items)||r.items.length>2048)throw new BusinessError('PROTOCOL_ERROR','Invalid durable draft snapshot');return {...ref,items:r.items.map((v:unknown)=>{const s=record(v),a=committed(s.attachment);if(s.draftId!==ref.draftId)throw new BusinessError('PROTOCOL_ERROR','Draft scope mismatch');return {...ref,...a,name:text(a.name,'name'),mime:typeof a.mime==='string'?a.mime:'application/octet-stream',size:int64(a.size),createdAt:int64(String(s.createdAt))};}),remoteUpload:r.remoteUploadSupported===true?{supported:true}:{supported:false,reasonCode:'REMOTE_UPLOAD_NOT_CONFIGURED'}};}