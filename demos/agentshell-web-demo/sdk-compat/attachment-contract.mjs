/** Additive attachment metadata and owner preview/delete APIs over the same SDK relay. */
export const transforms = [
  { file: 'src/index.ts', changes: [
    { before: "export { Client } from './client';", after: "export { Client } from './client';\nexport type { AttachmentSource, OwnerAttachmentRecord } from './model/business';" },
  ] },
  {
    file: 'src/model/business.ts', changes: [
      { before: 'export interface Message extends ConversationRef {', after: `export interface Message extends ConversationRef {
  /** Read-only ordered canonical user input from the exact non-redacted owner Item span.
   * Separate from summary blocks; omission means canonical input is unavailable. */
  readonly inputBlocks?: readonly Block[];` },
      { before: 'export interface StagedAttachment { attachmentId: string; name: string; mime: string; size: Int64; expiresAt?: Int64 }',
        after: "export type AttachmentSource = 'picker'|'drag'|'paste'|'mention'|'selection'|'external_url';\nexport interface OwnerAttachmentRecord { id:string;conversationId:string;turnId:string|null;kind:string;source:AttachmentSource;originalName:string|null;mime:string|null;size:number|null;sha256:string|null;localPath:string|null;workspacePath:string|null;textCachePath:string|null;previewText:string|null;metadata:unknown;retention:string;status:string;createdAt:number;updatedAt:number }\nexport interface StagedAttachment { attachmentId: string; name: string; mime: string; size: Int64; expiresAt?: Int64; draftId?:string; kind?:string; source?:AttachmentSource; status?:string; previewText?:string|null; createdAt?:Int64 }" },
      { before: 'export interface ResourceManager {', after: `export interface ResourceManager {
  getAttachmentPreview(ctx:Context,req:RuntimeRef & {attachmentId:string;conversationId?:string}):Promise<Snapshot<import('./web-workspace').AttachmentPreview>>;
  uploadAttachmentBytes(ctx:Context,req:ConversationRef & {fileName:string;mime?:string;bytesBase64:string;source:AttachmentSource}):Promise<OwnerAttachmentRecord>;
  stageDraftCloudAttachment(ctx:Context,req:W.DraftRef & {conversationId?:string;uploadId:string;fileName:string;size:number;mime?:string;sourceOssUrl:string;sourceOrigin:string;sourceFileId:string;sourceWyDriveId?:string;source?:AttachmentSource}):Promise<StagedAttachment>;
  deleteAttachment(ctx:Context,req:RuntimeRef & {attachmentId:string;conversationId?:string}):Promise<{state:'deleted'}>;` },
      { before: 'stageDraftAttachment(ctx:Context,req:W.DraftRef & {file:Blob;name:string;uploadId:string})', after: 'stageDraftAttachment(ctx:Context,req:W.DraftRef & {file:Blob;name:string;uploadId:string;source?:AttachmentSource})' },
      { before: 'stageAttachment(ctx: Context, req: ConversationRef & { file: Blob; name: string })', after: 'stageAttachment(ctx: Context, req: ConversationRef & { file: Blob; name: string; source?:AttachmentSource })' },
    ],
  },
  { file: 'src/internal/service/business/native-projection.ts', changes: [
    { before: '    const runtimeAgents = stored.find', after: `    // Canonical user inputs belong to their actual product bubble span, never
    // to a matching message/turn ID elsewhere or to resolved execution paths.
    const userInputBlocks = (m: Record<string, any>, wire: Record<string, any>): M.Block[] | undefined => {
      if (wire.Source !== 'store' || m.member_id !== '__user__' || !m.turn_id || !m.source_conversation_id || !m.start_item_id || !m.end_item_id) return;
      const summary = typeof m.summary_output_json === 'string' ? JSON.parse(m.summary_output_json || '{}') : m.summary_output_json;
      if (summary?.contentRedacted === true) return;
      const root = (entry: Entry) => String(entry.p.root_conversation_id || entry.wire.RootConversationID || entry.p.conversation_id);
      const source = (itemsByTurn.get(identity(m.source_conversation_id, m.turn_id)) ?? [])
        .filter(x => x.wire.Source === 'store' && root(x) === m.conversation_id);
      const start = source.find(x => x.p.msg_id === m.start_item_id);
      const end = source.find(x => x.p.msg_id === m.end_item_id);
      if (!start || !end) return;
      const first = BigInt(decimal(start.p.position)), last = BigInt(decimal(end.p.position));
      if (first > last) return;
      const input = source
        .filter(x => x.p.kind === 'user_message'
          && BigInt(decimal(x.p.position)) >= first && BigInt(decimal(x.p.position)) <= last)
        .sort((a, b) => BigInt(decimal(a.p.position)) < BigInt(decimal(b.p.position)) ? -1 : BigInt(decimal(a.p.position)) > BigInt(decimal(b.p.position)) ? 1 : 0);
      if (!input.length) return;
      const out: M.Block[] = [];
      for (let index = 0; index < input.length; index++) {
        if (index && decimal(input[index - 1].p.position) === decimal(input[index].p.position)) return;
        const body = typeof input[index].p.data_json === 'string' ? JSON.parse(input[index].p.data_json || '{}') : input[index].p.data_json;
        if (!body || typeof body !== 'object' || Array.isArray(body) || body.contentRedacted === true || !Array.isArray(body.inputParts)) return;
        for (const part of body.inputParts) {
          if (!part || typeof part !== 'object' || Array.isArray(part)) return;
          if (part.type === 'text' && typeof part.text === 'string') out.push({kind: 'text', text: part.text});
          else if (part.type === 'attachment' && typeof part.attachmentId === 'string' && part.attachmentId && typeof part.name === 'string' && part.name) {
            out.push(...blocks({inputParts: [part]}));
          } else return;
        }
      }
      return out;
    };
    const runtimeAgents = stored.find` },
    { before: "        view.messages.push({ runtimeId, conversationId: String(p.conversation_id), messageId: String(p.id), turnId: p.turn_id || undefined, sender:",
      after: "        const inputBlocks = userInputBlocks(p, wire);\n        view.messages.push({ ...(inputBlocks === undefined ? {} : {inputBlocks}), runtimeId, conversationId: String(p.conversation_id), messageId: String(p.id), turnId: p.turn_id || undefined, sender:" },
  ] },
  { file: 'src/model/web-workspace.ts', changes: [
    { before: 'export interface AttachmentPreview {', after: 'export interface AttachmentPreview {\n    /** Owner path metadata only; never browser-local filesystem authority. */\n    localPath?: string;' },
  ] },
  { file: 'src/manager/resource-manager.ts', changes: [
    { before: '  constructor(private service: Service) {}', after: `  constructor(private service: Service) {}
  getAttachmentPreview(ctx:M.Context,req:M.RuntimeRef & {attachmentId:string;conversationId?:string}) {
    runtime(req,['attachmentId','conversationId'],['attachmentId']);text(req.attachmentId,'attachmentId');
    if(req.conversationId!==undefined)text(req.conversationId,'conversationId');
    return this.service.remoteRead(ctx,{...req},'nativeAttachmentPreview',{attachmentId:req.attachmentId,...(req.conversationId===undefined?{}:{conversationId:req.conversationId})},value=>{
      const r=record(value);if(r.attachmentId!==req.attachmentId)throw new BusinessError('PROTOCOL_ERROR','Attachment preview identity mismatch');
      if(r.readProjection!=null)throw new BusinessError('SYNC_NOT_READY','Attachment preview owner returned a read projection');
      if(new TextEncoder().encode(JSON.stringify(r)).length>15_000_000)throw new BusinessError('UNSUPPORTED','Attachment preview exceeds the display budget');
      const out:M.AttachmentPreview={attachmentId:req.attachmentId,kind:text(r.kind,'kind')};
      for(const key of ['mime','title','text','dataUrl','localPath','unavailableReason'] as const){
        if(r[key]===undefined||r[key]===null)continue;
        if(typeof r[key]!=='string')throw new BusinessError('PROTOCOL_ERROR','Invalid attachment preview field');
        if(key==='dataUrl'&&!/^data:image\\/(png|jpeg|gif|webp);base64,/.test(r[key] as string))throw new BusinessError('UNSUPPORTED','Unsupported image preview');
        out[key]=r[key] as string;
      }return out;
    });
  }
  uploadAttachmentBytes(ctx:M.Context,req:M.ConversationRef & {fileName:string;mime?:string;bytesBase64:string;source:M.AttachmentSource}) {
    ref(req,['fileName','mime','bytesBase64','source'],['fileName','bytesBase64','source']);
    if(/[\\\\/\\x00-\\x1f]/.test(req.fileName)||!req.fileName.trim()||!['picker','drag','paste','mention','selection','external_url'].includes(req.source)||typeof req.bytesBase64!=='string'||!req.bytesBase64||req.bytesBase64.length>13981016||req.bytesBase64.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(req.bytesBase64)||req.bytesBase64.length/4*3-(req.bytesBase64.endsWith('==')?2:req.bytesBase64.endsWith('=')?1:0)>10485760)throw new BusinessError('INVALID_ARGUMENT','Invalid attachment bytes');
    return this.service.command(ctx,req,'ownerAttachmentUploadBytes',['conversationId','fileName','mime','bytesBase64','source'],['conversationId','fileName','bytesBase64','source'],d=>{
      const r=record(d);if(r.conversationId!==req.conversationId)throw new BusinessError('PROTOCOL_ERROR','Attachment owner mismatch','unknown');
      const nullable=(v:unknown):string|null=>v===undefined||v===null?null:typeof v==='string'?v:(()=>{throw new BusinessError('PROTOCOL_ERROR','Invalid attachment text','unknown');})();
      const time=(v:unknown)=>{if(typeof v!=='number'||!Number.isSafeInteger(v)||v<0)throw new BusinessError('PROTOCOL_ERROR','Invalid attachment time','unknown');return v;};
      if(r.size!==null&&r.size!==undefined&&(typeof r.size!=='number'||!Number.isSafeInteger(r.size)||r.size<0))throw new BusinessError('PROTOCOL_ERROR','Invalid attachment size','unknown');
      if(!['picker','drag','paste','mention','selection','external_url'].includes(String(r.source)))throw new BusinessError('PROTOCOL_ERROR','Invalid attachment source','unknown');
      return {id:text(r.id,'id'),conversationId:req.conversationId,turnId:nullable(r.turnId),kind:text(r.kind,'kind'),source:r.source as M.AttachmentSource,originalName:nullable(r.originalName),mime:nullable(r.mime),size:r.size==null?null:r.size as number,sha256:nullable(r.sha256),localPath:nullable(r.localPath),workspacePath:nullable(r.workspacePath),textCachePath:nullable(r.textCachePath),previewText:nullable(r.previewText),metadata:r.metadata??null,retention:text(r.retention,'retention'),status:text(r.status,'status'),createdAt:time(r.createdAt),updatedAt:time(r.updatedAt)};
    });
  }
  stageDraftCloudAttachment(ctx:M.Context,req:M.DraftRef & {conversationId?:string;uploadId:string;fileName:string;size:number;mime?:string;sourceOssUrl:string;sourceOrigin:string;sourceFileId:string;sourceWyDriveId?:string;source?:M.AttachmentSource}) {
    draft(req);text(req.uploadId,'uploadId');const url=new URL(req.sourceOssUrl);
    if(url.protocol!=='https:'||url.username||url.password||url.hash||!Number.isSafeInteger(req.size)||req.size<1||req.size>10485760||/[\\\\/\\x00-\\x1f]/.test(req.fileName)||!req.fileName.trim())throw new BusinessError('INVALID_ARGUMENT','Invalid cloud attachment');
    return this.service.command(ctx,req,'ownerDraftCloudStage',['draftId','conversationId','uploadId','fileName','size','mime','sourceOssUrl','sourceOrigin','sourceFileId','sourceWyDriveId','source'],['draftId','uploadId','fileName','sourceOssUrl','sourceOrigin','sourceFileId'],staged);
  }
  deleteAttachment(ctx:M.Context,req:M.RuntimeRef & {attachmentId:string;conversationId?:string}) {
    runtime(req,['attachmentId','conversationId'],['attachmentId']);text(req.attachmentId,'attachmentId');
    if(req.conversationId!==undefined)text(req.conversationId,'conversationId');
    return this.service.command(ctx,req,'nativeAttachmentDelete',['attachmentId','conversationId'],['attachmentId'],d=>stateResult(d,['deleted'] as const));
  }` },
    { before: 'stageDraftAttachment(ctx:M.Context,req:M.DraftRef & {file:Blob;name:string;uploadId:string})', after: 'stageDraftAttachment(ctx:M.Context,req:M.DraftRef & {file:Blob;name:string;uploadId:string;source?:M.AttachmentSource})' },
    { before: "['draftId','file','name','uploadId'],['draftId','name','uploadId'],staged", after: "['draftId','file','name','uploadId','source'],['draftId','name','uploadId'],staged" },
    { before: 'stageAttachment(ctx: M.Context, req: M.ConversationRef & { file: Blob; name: string })', after: 'stageAttachment(ctx: M.Context, req: M.ConversationRef & { file: Blob; name: string;source?:M.AttachmentSource })' },
    { before: "['conversationId', 'file', 'name'], ['conversationId', 'name'], d =>", after: "['conversationId', 'file', 'name','source'], ['conversationId', 'name'], d =>" },
    { before: 'expiresAt: r.expiresAt === undefined ? undefined : int64(r.expiresAt) };', after: 'expiresAt: r.expiresAt === undefined ? undefined : int64(r.expiresAt), ...stageMetadata(r) };' },
    { before: "...(r.expiresAt===undefined?{}:{expiresAt:int64(r.expiresAt)})};}", after: "...(r.expiresAt===undefined?{}:{expiresAt:int64(r.expiresAt)}),...stageMetadata(r)};}" },
    { before: 'function workspace(value:unknown)', after: `function stageMetadata(r:Record<string,unknown>):Partial<M.StagedAttachment>{
  const out:Partial<M.StagedAttachment>={};
  for(const key of ['draftId','kind','status'] as const)if(r[key]!==undefined)out[key]=text(r[key],key);
  if(r.source!==undefined){if(!['picker','drag','paste','mention','selection','external_url'].includes(String(r.source)))throw new BusinessError('PROTOCOL_ERROR','Invalid attachment source');out.source=r.source as M.AttachmentSource;}
  if(r.previewText!==undefined){if(r.previewText!==null&&typeof r.previewText!=='string')throw new BusinessError('PROTOCOL_ERROR','Invalid attachment preview text');out.previewText=r.previewText as string|null;}
  if(r.createdAt!==undefined)out.createdAt=int64(r.createdAt);
  return out;
}
function workspace(value:unknown)` },
  ] },
  { file: 'src/internal/service/business/attachments.ts', changes: [
    { before: 'ownerDraftId?:string): Promise<StagedAttachment>', after: "ownerDraftId?:string,source:StagedAttachment['source']='picker'): Promise<StagedAttachment>" },
    { before: '    ports.check();\n    if (!(file instanceof Blob)', after: "    ports.check();\n    if(!['picker','drag','paste','mention','selection','external_url'].includes(String(source)))throw new BusinessError('INVALID_ARGUMENT','Invalid attachment source');\n    if (!(file instanceof Blob)" },
    { before: "sha256, source: 'picker', idempotencyKey: key", after: 'sha256, source, idempotencyKey: key' },
    { before: "return { attachmentId, name, mime:String(ref.mime), size: String(file.size), ...(staged.expiresAt ? { expiresAt: decimal(staged.expiresAt) } : {}) };", after: `return { attachmentId, name, mime:String(ref.mime), size: String(file.size), ...(staged.expiresAt===undefined||staged.expiresAt===null?{}:{ expiresAt: decimal(staged.expiresAt) }),
      draftId,kind:String(ref.kind),...(staged.source===undefined?{}:{source:staged.source as StagedAttachment['source']}),status:String(staged.status),
      ...(staged.createdAt===undefined?{}:{createdAt:decimal(staged.createdAt)}),...(staged.previewText===undefined?{}:{previewText:staged.previewText as string|null}) };` },
  ] },
  { file: 'src/internal/service/business/ports.ts', changes: [
    { before: 'export type ReadKind = ', after: "export type ReadKind = 'nativeAttachmentPreview' | " },
    { before: 'export type CommandKind = ', after: "export type CommandKind = 'ownerDraftCloudStage' | 'ownerAttachmentUploadBytes' | 'nativeAttachmentDelete' | " },
  ] },
  { file: 'src/internal/service/business/service.ts', changes: [
    { before: 'const projection:M.Projection=kind===', after: "const projection:M.Projection=kind==='nativeAttachmentPreview'||kind===" },
  ] },
  { file: 'src/internal/integrate/gateway/production-integration.ts', changes: [
    { before: "ports,String(p.draftId));", after: "ports,String(p.draftId),p.source as import('../../../model/business').AttachmentSource|undefined);" },
    { before: 'String(p.name), req.key, ports);', after: "String(p.name), req.key, ports,undefined,p.source as import('../../../model/business').AttachmentSource|undefined);" },
    { before: "    if(req.kind==='draft.commit'){", after: `    if(req.kind==='ownerDraftCloudStage'){const r=object(result),s=object(r.staged),a=object(s.attachment);if(s.draftId!==req.params.draftId||s.status!=='ready'||object(r.transfer).state!=='ready'||a.name!==req.params.fileName||Number(a.size)!==req.params.size||s.source!==(req.params.source??'picker'))throw new BusinessError('PROTOCOL_ERROR','Cloud attachment was not ready','unknown');return {state:'succeeded',result:{attachmentId:a.id,name:a.name,mime:a.mime,size:String(a.size),draftId:s.draftId,kind:a.kind,source:s.source,status:s.status,previewText:s.previewText,createdAt:s.createdAt===undefined?undefined:String(s.createdAt),expiresAt:s.expiresAt===undefined?undefined:String(s.expiresAt)}};}
    if(req.kind==='ownerAttachmentUploadBytes'){const r=object(result);if(r.conversationId!==req.params.conversationId)throw new BusinessError('PROTOCOL_ERROR','Attachment upload owner mismatch','unknown');this.attachments.committed(req.scope,String(r.conversationId),[{id:r.id,kind:r.kind,name:r.originalName,mime:r.mime,size:r.size}]);return {state:'succeeded',result};}
    if(req.kind==='nativeAttachmentDelete'){const r=object(result);if(r.ok!==true)throw new BusinessError('PROTOCOL_ERROR','Attachment deletion was not confirmed','unknown');return {state:'succeeded',result:{state:'deleted'}};}
    if(req.kind==='draft.commit'){` },
    { before: "    if(kind==='draft.list'||kind==='draft.preview') {", after: `    if(kind==='nativeAttachmentPreview') {
      const capability=object(await rpc('initialize',{protocol:'agui'}));
      if(!Array.isArray(capability.methods))throw new BusinessError('PROTOCOL_ERROR','Invalid Gateway capabilities');
      if(!capability.methods.includes('gateway.getAttachment'))throw new BusinessError('UNSUPPORTED','Attachment preview is not advertised');
      return rpc('gateway.getAttachment',params);
    }
    if(kind==='draft.list'||kind==='draft.preview') {` },
    { before: "      case 'draft.commit':", after: `      case 'ownerDraftCloudStage': {
        const capability=object(await this.rpc(t,'initialize',{protocol:'agui'}));this.target(req.scope);
        if(!Array.isArray(capability.methods))return {state:'failed',code:'PROTOCOL_ERROR',failureEffect:'none'};
        if(!capability.methods.includes('gateway.stageAttachmentFromCloudFile'))return {state:'failed',code:'UNSUPPORTED',failureEffect:'none'};
        method='gateway.stageAttachmentFromCloudFile';params={draftId:p.draftId,...(p.conversationId===undefined?{}:{conversationId:p.conversationId}),fileName:p.fileName,size:p.size,mime:p.mime,sourceOssUrl:p.sourceOssUrl,sourceOrigin:p.sourceOrigin,sourceFileId:p.sourceFileId,sourceWyDriveId:p.sourceWyDriveId,source:p.source??'picker',idempotencyKey:sha256Hex(new TextEncoder().encode(canonical([req.scope.tenantId,req.scope.userId,req.scope.runtimeId,req.scope.installationId,p.draftId,p.uploadId])))};break;
      }
      case 'ownerAttachmentUploadBytes':
      case 'nativeAttachmentDelete': {
        const capability=object(await this.rpc(t,'initialize',{protocol:'agui'}));this.target(req.scope);
        if(!Array.isArray(capability.methods))return {state:'failed',code:'PROTOCOL_ERROR',failureEffect:'none'};
        method=req.kind==='ownerAttachmentUploadBytes'?'gateway.uploadAttachment':'gateway.deleteAttachment';
        if(!capability.methods.includes(method))return {state:'failed',code:'UNSUPPORTED',failureEffect:'none'};
        params=req.kind==='ownerAttachmentUploadBytes'?{conversationId:p.conversationId,fileName:p.fileName,mime:p.mime,bytesBase64:p.bytesBase64,source:p.source}:{attachmentId:p.attachmentId,...(p.conversationId===undefined?{}:{conversationId:p.conversationId})};break;
      }
      case 'draft.commit':` },
  ] },
];
