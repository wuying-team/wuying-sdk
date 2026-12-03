// Additive, reviewable workspace/resource methods over the same SDK owner.
const types = String.raw`
export interface WorkspaceFileEntry { name:string; relativePath:string; kind:'file'|'directory'|'symlink'; size?:number; modifiedAt?:number; children?:WorkspaceFileEntry[] }
export interface WorkspaceTree { workspace:string; relativePath:string; entries:WorkspaceFileEntry[]; truncated:boolean }
export interface WorkspaceSearch { workspace:string; query:string; entries:WorkspaceFileEntry[]; truncated:boolean }
export interface WorkspacePreview { workspace:string; relativePath:string; kind:'text'|'image'|'pdf'|'binary'; content?:string|null; dataUrl?:string|null; mimeType?:string|null; size:number; modifiedAt?:number; truncated:boolean }
export type WorkspaceFilesOperation='tree'|'preview'|'search'|'download';
export interface WorkspaceFilesRequest extends ConversationRef { operation:WorkspaceFilesOperation; parameters?:Record<string,string|number|boolean> }
export type WorkspaceFilesResult={operation:'tree';payload:WorkspaceTree}|{operation:'search';payload:WorkspaceSearch}|{operation:'preview';payload:WorkspacePreview}|{operation:'download';bytes:Uint8Array;size:number;mimeType:string;fileName?:string};
export interface SaveConversationArtifactRequest extends ConversationRef { id:string; kind:string; data:unknown; turnId?:string; status?:string; title?:string; messageId?:string; createdAt?:number }
export interface SavedConversationArtifact extends ConversationRef { id:string; updatedAt:number }
export interface RemotePreviewPolicy { sourceRead:boolean;sourceRange:boolean;derivedView:boolean;derivedExport:boolean;nativeOpen:boolean;clipboard:boolean }
export interface RemotePreviewDescriptor { previewSessionId:string;kind:'range-asset'|'web-session'|'page-set'|'bounded-content';mimeType:string;sourceVersion:string;size:number;expiresAt:number;entryPath?:string;policy:RemotePreviewPolicy }
export interface RemotePreviewRequest extends ConversationRef { operation:'create'|'read'|'touch'|'release';relativePath?:string;attachmentId?:string;previewSessionId?:string;resourcePath?:string;range?:{begin:number;end:number} }
export interface RemotePreviewResource { bytes:Uint8Array;status:number;mimeType:string;headers:Record<string,string>;sourceVersion?:string;sourceVersionEvidence?:'response-header'|'owner-manifest' }
export type RemotePreviewResult={operation:'create';descriptor:RemotePreviewDescriptor}|{operation:'read';resource:RemotePreviewResource}|{operation:'touch';alive:boolean;descriptor?:RemotePreviewDescriptor}|{operation:'release';released:true};
`;

const validation = String.raw`
function remotePreviewRequest(req:M.RemotePreviewRequest) {
  ref(req,['operation','relativePath','attachmentId','previewSessionId','resourcePath','range'],['operation']);
  const clean=(s:unknown,max=8192):s is string=>typeof s==='string'&&!!s.trim()&&s.length<=max&&!/[\x00-\x1f\x7f]/.test(s);
  if(!['create','read','touch','release'].includes(req.operation))throw new BusinessError('INVALID_ARGUMENT','Invalid preview operation');
  if(req.operation==='create') {
    if((req.relativePath!==undefined)===(req.attachmentId!==undefined)||req.relativePath!==undefined&&(!clean(req.relativePath)||req.relativePath.split(/[\\/]/).includes('..'))||req.attachmentId!==undefined&&!clean(req.attachmentId,256)||req.previewSessionId!==undefined||req.resourcePath!==undefined||req.range!==undefined)throw new BusinessError('INVALID_ARGUMENT','Invalid preview source');
  } else {
    if(typeof req.previewSessionId!=='string'||!/^[a-f0-9]{32}$/i.test(req.previewSessionId)||req.relativePath!==undefined||req.attachmentId!==undefined)throw new BusinessError('INVALID_ARGUMENT','Invalid owner preview session');
    if(req.operation==='read') {
      const p=req.resourcePath;
      if(typeof p!=='string'||p.length>8192||!(p==='asset'||p.startsWith('resources/'))||/[\\\x00-\x1f\x7f#]/.test(p)||p.includes('//'))throw new BusinessError('INVALID_ARGUMENT','Invalid preview resource path');
      try{const raw=p.split('?')[0];for(const segment of raw.split('/')){const decoded=decodeURIComponent(segment);if(decoded==='..'||decoded==='.'||/[\\/\x00-\x1f\x7f]/.test(decoded))throw Error();}const u=new URL(p,'https://preview.invalid/');if(u.origin!=='https://preview.invalid'||!u.pathname.startsWith('/resources/')&&u.pathname!=='/asset'||u.searchParams.has('sessionId')||u.searchParams.size>128)throw Error();}catch{throw new BusinessError('INVALID_ARGUMENT','Invalid preview resource path');}
      if(req.range!==undefined){const r=record(req.range);if(Object.keys(r).some(k=>k!=='begin'&&k!=='end')||typeof r.begin!=='number'||typeof r.end!=='number'||!Number.isSafeInteger(r.begin)||!Number.isSafeInteger(r.end)||r.begin<0||r.end<=r.begin||r.end-r.begin>1048576||r.end>1073741824)throw new BusinessError('INVALID_ARGUMENT','Invalid preview resource range');}
      if(p==='asset'&&req.range===undefined)throw new BusinessError('INVALID_ARGUMENT','Range preview reads require an explicit range');
    } else if(req.resourcePath!==undefined||req.range!==undefined)throw new BusinessError('INVALID_ARGUMENT','Unexpected preview operation fields');
  }
  return {...req,...(req.range?{range:{...req.range}}:{})};
}
function remotePreviewResult(value:unknown, req:M.RemotePreviewRequest):M.RemotePreviewResult {
  const r=record(value),bad=():never=>{throw new BusinessError('PROTOCOL_ERROR','Invalid remote preview response');};
  if(req.operation==='create') {
    if(typeof r.previewSessionId!=='string'||!/^[a-f0-9]{32}$/i.test(r.previewSessionId)||!['range-asset','web-session','page-set','bounded-content'].includes(String(r.kind))||typeof r.mimeType!=='string'||r.mimeType.length>256||!/^[-a-z0-9!#$&^_.+]+\/[-a-z0-9!#$&^_.+]+$/i.test(r.mimeType)||typeof r.sourceVersion!=='string'||!r.sourceVersion||r.sourceVersion.length>512||/[\x00-\x1f\x7f]/.test(r.sourceVersion)||typeof r.size!=='number'||!Number.isSafeInteger(r.size)||r.size<1||r.size>1073741824||typeof r.expiresAt!=='number'||!Number.isSafeInteger(r.expiresAt)||r.expiresAt<=Date.now())return bad();
    if(r.entryPath!==undefined&&(typeof r.entryPath!=='string'||r.entryPath.length>8192||/[\\\x00-\x20\x7f?#%]/.test(r.entryPath)||r.entryPath.startsWith('/')&&r.entryPath!=='/'||r.entryPath.includes('://')||r.entryPath.split('/').some(s=>s==='..'||s==='.')))return bad();
    if(r.kind==='web-session'&&!r.entryPath)return bad();
    const policy=record(r.policy);const keys=['sourceRead','sourceRange','derivedView','derivedExport','nativeOpen','clipboard'] as const;
    if(keys.some(k=>typeof policy[k]!=='boolean'))return bad();
    return {operation:'create',descriptor:{previewSessionId:r.previewSessionId,kind:r.kind as M.RemotePreviewDescriptor['kind'],mimeType:r.mimeType,sourceVersion:r.sourceVersion,size:r.size,expiresAt:r.expiresAt,...(r.entryPath?{entryPath:r.entryPath as string}:{}),policy:Object.fromEntries(keys.map(k=>[k,policy[k]])) as unknown as M.RemotePreviewPolicy}};
  }
  if(req.operation==='read') {
    const h=record(r.headers);
    if(!(r.bytes instanceof Uint8Array)||r.bytes.length>67108864||![200,206].includes(Number(r.status))||typeof r.mimeType!=='string'||r.mimeType.length>256||/[\x00-\x1f\x7f]/.test(r.mimeType)||Object.values(h).some(v=>typeof v!=='string'||v.length>16384||/[\r\n\x00]/.test(v)))return bad();
    let sourceVersion:string|undefined,sourceVersionEvidence:M.RemotePreviewResource['sourceVersionEvidence'];
    if(req.resourcePath==='asset'){
      const range=typeof h['content-range']==='string'?/^bytes (\d+)-(\d+)\/(\d+)$/.exec(h['content-range']):null;
      if(r.status!==206||r.bytes.length!==req.range!.end-req.range!.begin||!range||Number(range[1])!==req.range!.begin||Number(range[2])!==req.range!.end-1||Number(range[3])<req.range!.end||Number(range[3])>1073741824)return bad();
      if(typeof h['x-preview-source-version']==='string'){sourceVersion=h['x-preview-source-version'];sourceVersionEvidence='response-header';}
      else if(r.sourceVersionEvidence==='owner-manifest'&&r.ownerPreviewSessionId===req.previewSessionId&&r.ownerSourceSize===Number(range[3])&&typeof r.sourceVersion==='string'){sourceVersion=r.sourceVersion;sourceVersionEvidence='owner-manifest';}
      if(!sourceVersion||sourceVersion.length>512||/[\x00-\x1f\x7f]/.test(sourceVersion))return bad();
    }
    const allowed=['content-type','content-range','accept-ranges','etag','last-modified','content-security-policy','x-preview-source-version','x-content-type-options','referrer-policy'];
    return {operation:'read',resource:{bytes:r.bytes,status:r.status as number,mimeType:r.mimeType,headers:Object.fromEntries(Object.entries(h).filter(([k])=>allowed.includes(k))) as Record<string,string>,...(sourceVersion?{sourceVersion,sourceVersionEvidence}:{})}};
  }
  if(req.operation==='touch'){if(typeof r.alive!=='boolean')return bad();if(!r.alive)return {operation:'touch',alive:false};const fresh=remotePreviewResult(r.descriptor,{...req,operation:'create'});if(fresh.operation!=='create'||fresh.descriptor.previewSessionId!==req.previewSessionId)return bad();return {operation:'touch',alive:true,descriptor:fresh.descriptor};}
  if(r.released!==true)return bad();return {operation:'release',released:true};
}
function workspaceRequest(req:M.WorkspaceFilesRequest) {
  ref(req,['operation','parameters'],['operation']);
  if(!['tree','preview','search','download'].includes(req.operation))throw new BusinessError('INVALID_ARGUMENT','Invalid workspace file operation');
  const allowed=req.operation==='tree'?['path','maxDepth','maxEntries','includeHidden']:req.operation==='preview'?['path','maxTextBytes','maxMediaBytes']:req.operation==='search'?['query','maxResults','includeHidden']:['path'];
  const p=req.parameters??{};
  if(!p||typeof p!=='object'||Array.isArray(p))throw new BusinessError('INVALID_ARGUMENT','Invalid workspace file parameters');
  for(const [key,value] of Object.entries(p)) {
    if(!allowed.includes(key))throw new BusinessError('INVALID_ARGUMENT','Unknown workspace file parameter');
    if(key==='includeHidden'){if(typeof value!=='boolean')throw new BusinessError('INVALID_ARGUMENT','Invalid hidden-file setting');continue;}
    if(key==='path'||key==='query'){
      if(typeof value!=='string'||value.length>8192||/[\x00-\x1f\x7f]/.test(value))throw new BusinessError('INVALID_ARGUMENT','Invalid workspace resource path');
      if(key==='path'&&(value.split(/[\\/]/).includes('..')||(req.operation==='tree'&&(/^[\\/]/.test(value)||/^[A-Za-z]:/.test(value)))))throw new BusinessError('INVALID_ARGUMENT','Workspace path is outside its scope');
      continue;
    }
    const max=key==='maxDepth'?8:key==='maxEntries'?5000:key==='maxResults'?500:key==='maxTextBytes'?1048576:7340032;
    if(typeof value!=='number'||!Number.isSafeInteger(value)||value<1||value>max)throw new BusinessError('INVALID_ARGUMENT','Workspace file limit is outside its budget');
  }
  if((req.operation==='preview'||req.operation==='download')&&(typeof p.path!=='string'||!p.path.trim()))throw new BusinessError('INVALID_ARGUMENT','A workspace resource path is required');
  return {...req,parameters:{...p}};
}
function workspaceResult(value:unknown, req:M.WorkspaceFilesRequest):M.WorkspaceFilesResult {
  const r=record(value),bad=():never=>{throw new BusinessError('PROTOCOL_ERROR','Invalid workspace resource response');};
  if(req.operation==='download') {
    if(!(r.bytes instanceof Uint8Array)||r.bytes.length>67108864||r.size!==r.bytes.length||typeof r.mimeType!=='string'||r.mimeType.length>256)return bad();
    return {operation:'download',bytes:r.bytes,size:r.bytes.length,mimeType:r.mimeType,...(typeof r.fileName==='string'?{fileName:r.fileName}:{})};
  }
  if(typeof r.workspace!=='string'||r.workspace.length>8192||typeof r.truncated!=='boolean')return bad();
  const num=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
  const str=(v:unknown):v is string=>typeof v==='string'&&v.length<=8192;
  let entries=0;
  const entry=(v:unknown,depth=0):M.WorkspaceFileEntry=>{const e=record(v);if(++entries>5000||depth>8||!str(e.name)||!str(e.relativePath)||!['file','directory','symlink'].includes(String(e.kind))||(e.size!==undefined&&!num(e.size))||(e.modifiedAt!==undefined&&!num(e.modifiedAt)))return bad();
    if(e.children!==undefined&&(!Array.isArray(e.children)||e.kind!=='directory'))return bad();
    return {name:e.name,relativePath:e.relativePath,kind:e.kind as M.WorkspaceFileEntry['kind'],...(e.size===undefined?{}:{size:e.size as number}),...(e.modifiedAt===undefined?{}:{modifiedAt:e.modifiedAt as number}),...(e.children===undefined?{}:{children:(e.children as unknown[]).map(c=>entry(c,depth+1))})};};
  if(req.operation==='tree'||req.operation==='search') {
    if(!Array.isArray(r.entries))return bad();
    const mapped=r.entries.map(v=>entry(v));
    if(req.operation==='tree'){if(!str(r.relativePath))return bad();return {operation:'tree',payload:{workspace:r.workspace,relativePath:r.relativePath,entries:mapped,truncated:r.truncated}};}
    if(!str(r.query))return bad();return {operation:'search',payload:{workspace:r.workspace,query:r.query,entries:mapped,truncated:r.truncated}};
  }
  if(!str(r.relativePath)||!['text','image','pdf','binary'].includes(String(r.kind))||!num(r.size)||(r.modifiedAt!==undefined&&!num(r.modifiedAt)))return bad();
  if(r.content!==undefined&&r.content!==null&&(typeof r.content!=='string'||new TextEncoder().encode(r.content).length>1048576))return bad();
  if(r.dataUrl!==undefined&&r.dataUrl!==null&&(typeof r.dataUrl!=='string'||r.dataUrl.length>10000000||!/^data:(?:image\/[a-z0-9.+-]+|application\/pdf);base64,[A-Za-z0-9+/=]*$/i.test(r.dataUrl)))return bad();
  if(r.mimeType!==undefined&&r.mimeType!==null&&(typeof r.mimeType!=='string'||r.mimeType.length>256))return bad();
  return {operation:'preview',payload:{workspace:r.workspace,relativePath:r.relativePath,kind:r.kind as M.WorkspacePreview['kind'],size:r.size as number,truncated:r.truncated,
    ...(r.content===undefined?{}:{content:r.content as string|null}),...(r.dataUrl===undefined?{}:{dataUrl:r.dataUrl as string|null}),...(r.mimeType===undefined?{}:{mimeType:r.mimeType as string|null}),...(r.modifiedAt===undefined?{}:{modifiedAt:r.modifiedAt as number})}};
}
`;

const auth = String.raw`
  /** Scoped file-resource transport. A scene key never leaves this credential owner. */
  async gatewayWorkspaceResource(resource:{desktopId:string;regionId:string;status?:string}, request:{runtimeId:string;conversationId:string;operation:string;parameters?:Record<string,string|number|boolean>;previewSessionId?:string;relativePath?:string;attachmentId?:string;resourcePath?:string;range?:{begin:number;end:number}}, signal?:AbortSignal):Promise<unknown> {
    if(this.gatewayResourceReads>=8)throw new BusinessError('CONFLICT','Gateway resource read budget is full');
    if(!resource||!valid(resource.desktopId)||!valid(resource.regionId)||!/^[a-z0-9-]{1,64}$/.test(resource.regionId)||(resource.status!==undefined&&resource.status!=='Running'))throw new BusinessError('RUNTIME_OFFLINE','The authorized resource is not running');
    this.gatewayResourceReads++;
    const controller=new AbortController(),abort=()=>controller.abort(),deadline=Date.now()+45000;
    signal?.addEventListener('abort',abort,{once:true});this.life.controller.signal.addEventListener('abort',abort,{once:true});
    if(signal?.aborted||this.life.closed)abort();
    const timer=setTimeout(abort,45000);
    const remaining=()=>{const ms=deadline-Date.now();if(ms<1||controller.signal.aborted)throw new BusinessError('CANCELLED','Gateway resource read ended');return ms;};
    try {
      await this.getIMCredentials(controller.signal,remaining());this.life.check();
      const revision=this.loginRevision,owner=this.owner,loginToken=this.credential.getLoginToken(),sessionId=this.credential.getSessionId();
      const check=()=>{this.life.check();remaining();if(this.invalidOwner||this.loginRevision!==revision||this.owner!==owner||this.credential.getLoginToken()!==loginToken||this.credential.getSessionId()!==sessionId)throw new BusinessError('FORBIDDEN','Gateway resource authorization changed');};
      const endpoint=this.gatewayResourceConfig.salesEndpoint().replace(/ecd\.[^.\/]+\.aliyuncs\.com/,'ecd.'+resource.regionId+'.aliyuncs.com');
      const endpointURL=new URL(endpoint);
      if(endpointURL.protocol!=='https:'||endpointURL.username||endpointURL.password||endpointURL.search||endpointURL.hash||!/^ecd\.[a-z0-9-]+\.aliyuncs\.com$/.test(endpointURL.hostname))throw new BusinessError('UNSUPPORTED','Gateway resource ticket endpoint is not supported');
      const api=new AnonymousClient({endpoint:endpointURL.href,version:'2020-10-02',timeout:remaining(),logger:quiet,denyRedirects:true});
      let scene:Record<string,unknown>;
      try{scene=await api.doAnonymousRPC({signal:controller.signal,timeout:remaining()},'GenerateSceneKey','2020-10-02',{LoginToken:loginToken,SessionId:sessionId,ClientId:this.clientId,RegionId:resource.regionId,DesktopId:resource.desktopId,Scene:'AgentGateway'});}catch{check();throw new BusinessError('RUNTIME_OFFLINE','Gateway resource ticket is unavailable');}
      check();
      const base=typeof scene.BaseUrl==='string'?scene.BaseUrl.trim():'';
      const key=typeof scene.Key==='string'?scene.Key.trim():'';
      if(!base||!key||key.length>8192||/[\x00-\x20\x7f]/.test(key))throw new BusinessError('PROTOCOL_ERROR','Invalid Gateway resource ticket');
      let url:URL;try{url=new URL(base.includes('://')?base:'https://'+base);}catch{throw new BusinessError('PROTOCOL_ERROR','Invalid Gateway resource endpoint');}
      if(url.protocol==='wss:')url.protocol='https:';
      if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||!url.hostname.includes('.')||/^(?:localhost|127\.|10\.|192\.168\.|169\.254\.)/.test(url.hostname))throw new BusinessError('PROTOCOL_ERROR','Invalid Gateway resource endpoint');
      let expiresAt:number|undefined;
      if(scene.ExpireTime!==undefined&&scene.ExpireTime!==null&&scene.ExpireTime!==''){if(typeof scene.ExpireTime!=='string'||!Number.isFinite(expiresAt=Date.parse(scene.ExpireTime))||expiresAt<=Date.now())throw new BusinessError('PROTOCOL_ERROR','Gateway resource ticket has expired');}
      let method='GET',body:string|undefined,range:string|undefined;
      const remote=request.operation.startsWith('preview.');
      let path='/files/v1/'+request.operation;
      if(remote) {
        const op=request.operation.slice(8);
        if(op==='create'){method='POST';path='/preview/v1/'+(request.attachmentId?'attachment-sessions':'sessions');body=JSON.stringify({sessionId:request.conversationId,...(request.attachmentId?{conversationId:request.conversationId,attachmentId:request.attachmentId}:{path:request.relativePath}),mode:'auto',clientCapabilities:{rangeAsset:true,webSession:true,pageSet:false}});}
        else {if(!request.previewSessionId||!/^[a-f0-9]{32}$/i.test(request.previewSessionId))throw new BusinessError('INVALID_ARGUMENT','Invalid preview session');path='/preview/v1/sessions/'+request.previewSessionId;
          if(op==='read'){path+='/'+request.resourcePath;if(request.range)range='bytes='+request.range.begin+'-'+(request.range.end-1);}
          else if(op==='touch'){method='POST';path+='/touch';}
          else if(op==='manifest')path+='/manifest';
          else if(op==='release')method='DELETE';else throw new BusinessError('INVALID_ARGUMENT','Invalid preview operation');
        }
      } else if(!['tree','preview','search','download'].includes(request.operation))throw new BusinessError('INVALID_ARGUMENT','Invalid workspace resource operation');
      const queryAt=path.indexOf('?');if(queryAt>=0){url.search=path.slice(queryAt+1);path=path.slice(0,queryAt);}
      url.pathname=url.pathname.replace(/\/+$/,'')+path;
      url.searchParams.set('sessionId',request.conversationId);
      for(const [name,value] of Object.entries(request.parameters??{}))url.searchParams.set(name,String(value));
      const binary=request.operation==='download'||request.operation==='preview.read';
      let response:Response;try{response=await fetch(url,{method,headers:{Authorization:'Bearer '+key,Accept:binary?'application/octet-stream':'application/json',...(body?{'Content-Type':'application/json'}:{}),...(range?{Range:range}:{})},...(body?{body}:{}),redirect:'error',credentials:'omit',signal:controller.signal});}catch{check();throw new BusinessError('RUNTIME_OFFLINE','Gateway resource transport failed');}
      check();
      if(!response.ok){await response.body?.cancel().catch(()=>{});throw Object.assign(new BusinessError(response.status===401||response.status===403?'FORBIDDEN':response.status===404?'NOT_FOUND':response.status===413?'UNSUPPORTED':'BUSINESS_REJECTED','Gateway workspace resource failed'),{status:response.status});}
      if(request.operation==='preview.release'){await response.body?.cancel().catch(()=>{});return {released:true};}
      const limit=binary?67108864:10485760;
      const length=response.headers.get('Content-Length');if(length!==null&&(!/^\d+$/.test(length)||Number(length)>limit)){await response.body?.cancel().catch(()=>{});throw new BusinessError('UNSUPPORTED','Gateway resource response exceeds its budget');}
      const reader=response.body?.getReader();if(!reader)throw new BusinessError('PROTOCOL_ERROR','Gateway resource body is unavailable');
      const chunks:Uint8Array[]=[];let bytes=0;
      try{for(;;){const next=await reader.read();check();if(next.done)break;bytes+=next.value.byteLength;if(bytes>limit)throw new BusinessError('UNSUPPORTED','Gateway resource response exceeds its budget');chunks.push(next.value);}}catch(error){await reader.cancel().catch(()=>{});throw error;}finally{reader.releaseLock();}
      check();if(expiresAt!==undefined&&expiresAt<=Date.now())throw new BusinessError('FORBIDDEN','Gateway resource ticket expired during the read');
      const data=new Uint8Array(bytes);let offset=0;for(const chunk of chunks){data.set(chunk,offset);offset+=chunk.length;}
      if(request.operation==='preview.read')return {bytes:data,status:response.status,mimeType:response.headers.get('Content-Type')??'application/octet-stream',headers:Object.fromEntries(['content-type','content-range','accept-ranges','etag','last-modified','content-security-policy','x-preview-source-version','x-content-type-options','referrer-policy'].flatMap(name=>{const value=response.headers.get(name);return value===null?[]:[[name,value]];}))};
      if(request.operation==='download') {
        const mime=response.headers.get('Content-Type')??'application/octet-stream';
        const disposition=response.headers.get('Content-Disposition')??'';
        const match=/filename="([^"\r\n]{1,256})"/i.exec(disposition);
        return {bytes:data,size:data.length,mimeType:mime,...(match&&!/[\\/\x00-\x1f]/.test(match[1])?{fileName:match[1]}:{})};
      }
      try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data));}catch{throw new BusinessError('PROTOCOL_ERROR','Invalid Gateway resource JSON');}
    } finally {clearTimeout(timer);signal?.removeEventListener('abort',abort);this.life.controller.signal.removeEventListener('abort',abort);this.gatewayResourceReads--;}
  }
`;

export const transforms = [
  {file:'src/internal/integrate/cloudapi/anonymous-client.ts',changes:[
    {before:'export interface AnonymousClientOptions {',after:'export interface AnonymousClientOptions {\n  denyRedirects?: boolean;'},
    {before:'  private logger: Logger;',after:'  private logger: Logger;\n  private readonly denyRedirects: boolean;'},
    {before:'    this.logger = options.logger;',after:'    this.logger = options.logger;\n    this.denyRedirects = options.denyRedirects === true;'},
    {before:'        signal: controller.signal,',after:"        ...(this.denyRedirects ? {redirect:'error' as const}:{}),\n        signal: controller.signal,"},
  ]},
  {file:'src/model/web-workspace.ts',changes:[{before:'export interface Workspace {',after:types+'\nexport interface Workspace {'}]},
  {file:'src/model/business.ts',changes:[
    {before:'export interface ResourceManager {',after:'export interface ResourceManager {\n  requestWorkspaceFiles(ctx:Context,req:W.WorkspaceFilesRequest):Promise<Snapshot<W.WorkspaceFilesResult>>;\n  requestRemotePreview(ctx:Context,req:W.RemotePreviewRequest):Promise<Snapshot<W.RemotePreviewResult>>;\n'},
    {before:'export interface ConversationManager {',after:'export interface ConversationManager {\n  saveConversationArtifact(ctx:Context,req:W.SaveConversationArtifactRequest,options?:MutationOptions):Promise<W.SavedConversationArtifact>;\n'},
  ]},
  {file:'src/manager/resource-manager.ts',changes:[
    {before:'export class ResourceManager implements M.ResourceManager {',after:validation+'\nexport class ResourceManager implements M.ResourceManager {'},
    {before:'  constructor(private service: Service) {}',after:"  constructor(private service: Service) {}\n  requestWorkspaceFiles(ctx:M.Context,req:M.WorkspaceFilesRequest) {const frozen=workspaceRequest(req);return this.service.remoteRead(ctx,frozen,'workspaceFiles',{conversationId:frozen.conversationId,operation:frozen.operation,parameters:frozen.parameters},value=>workspaceResult(value,frozen));}\n  requestRemotePreview(ctx:M.Context,req:M.RemotePreviewRequest) {const frozen=remotePreviewRequest(req);const {runtimeId,...params}=frozen;return this.service.remoteRead(ctx,frozen,'remotePreview',params,value=>remotePreviewResult(value,frozen));}"},
  ]},
  {file:'src/manager/conversation-manager.ts',changes:[{before:'export class ConversationManager implements M.ConversationManager {',after:String.raw`export class ConversationManager implements M.ConversationManager {
  saveConversationArtifact(ctx:M.Context,req:M.SaveConversationArtifactRequest,options?:M.MutationOptions):Promise<M.SavedConversationArtifact> {
    ref(req,['id','kind','data','turnId','status','title','messageId','createdAt'],['id','kind']);
    for(const key of ['id','kind','turnId','status','title','messageId'] as const)if(req[key]!==undefined&&(typeof req[key]!=='string'||!req[key]!.trim()||req[key]!.length>4096||/[\x00-\x1f\x7f]/.test(req[key]!)))throw new BusinessError('INVALID_ARGUMENT','Invalid artifact metadata');
    if(req.createdAt!==undefined&&(!Number.isSafeInteger(req.createdAt)||req.createdAt<0))throw new BusinessError('INVALID_ARGUMENT','Invalid artifact creation time');
    let data:unknown;try{const raw=JSON.stringify(req.data);if(raw===undefined||new TextEncoder().encode(raw).length>4194304)throw Error();data=JSON.parse(raw);}catch{throw new BusinessError('INVALID_ARGUMENT','Artifact JSON exceeds its budget');}
    const frozen={...req,data};return this.service.command(ctx,frozen,'artifact.save',['conversationId','id','kind','data','turnId','status','title','messageId','createdAt'],['conversationId','id','kind'],value=>{const r=record(value);if(r.id!==frozen.id||typeof r.updatedAt!=='number'||!Number.isSafeInteger(r.updatedAt)||r.updatedAt<0)throw new BusinessError('PROTOCOL_ERROR','Gateway did not confirm the artifact identity','unknown');return {id:frozen.id,updatedAt:r.updatedAt,runtimeId:frozen.runtimeId,conversationId:frozen.conversationId};},options);
  }
`}]},
  {file:'src/internal/service/business/ports.ts',changes:[
    {before:"export type ReadKind = ",after:"export type ReadKind = 'workspaceFiles' | 'remotePreview' | "},
    {before:"export type CommandKind = ",after:"export type CommandKind = 'artifact.save' | "},
  ]},
  {file:'src/internal/service/business/service.ts',changes:[
    {before:"kind==='conversationHistorySnapshot'||kind==='pendingInteractionSnapshot'?",after:"kind==='workspaceFiles'||kind==='remotePreview'||kind==='conversationHistorySnapshot'||kind==='pendingInteractionSnapshot'?"},
    {before:'await this.integration.read(scope, kind, frozen, this.life.controller.signal);',after:"await this.integration.read(scope, kind, frozen, (kind==='workspaceFiles'||kind==='remotePreview')?(c.signal??this.life.controller.signal):this.life.controller.signal);"},
  ]},
  {file:'src/internal/service/business/runtime-directory.ts',changes:[{before:'export interface RuntimeRoute { runtimeId: string; target?: string; name: string }',after:'export interface RuntimeRoute { runtimeId: string; target?: string; name: string; gatewayResource?:{desktopId:string;regionId:string;status?:string} }'}]},
  {file:'src/internal/auth/business-authentication.ts',changes:[
    {before:'  private readonly clientId: string;',after:'  private readonly clientId: string;\n  private readonly gatewayResourceConfig: Config;\n  private gatewayResourceReads=0;'},
    {before:'    this.clientId = config.clientId;',after:'    this.clientId = config.clientId; this.gatewayResourceConfig=cfg;'},
    {before:'  async runtimeData(runtimeId:',after:auth+'\n  async runtimeData(runtimeId:'},
    {before:"return { runtimeId: r.RuntimeId, target: valid(r.AgentImId) ? r.AgentImId : undefined, name: String(resource?.LocalDeviceName || resource?.ResourceName || r.AgentInstanceName || r.RuntimeId) };",after:"return { runtimeId: r.RuntimeId, target: valid(r.AgentImId) ? r.AgentImId : undefined, name: String(resource?.LocalDeviceName || resource?.ResourceName || r.AgentInstanceName || r.RuntimeId), ...(r.RuntimeType==='CloudDesktop'&&valid(resource?.ResourceId)&&valid(r.RegionId)?{gatewayResource:{desktopId:resource!.ResourceId as string,regionId:r.RegionId,status:typeof resource!.ResourceStatus==='string'?resource!.ResourceStatus:undefined}}:{}) };"},
  ]},
  {file:'src/internal/integrate/gateway/production-integration.ts',changes:[
    {before:"  async read(scope: Scope, kind: import('../../service/business/ports').ReadKind, params: Record<string, unknown>): Promise<unknown> {",after:"  async read(scope: Scope, kind: import('../../service/business/ports').ReadKind, params: Record<string, unknown>, signal?:AbortSignal): Promise<unknown> {"},
    {before:'    if(kind===\'pendingInteractionSnapshot\') {',after:String.raw`    if(kind==='workspaceFiles'||kind==='remotePreview') {
      const conversationId=String(params.conversationId??'');
      const owner=await this.resolveSummaryRuntime(scope,conversationId);this.target(scope);
      if(owner!==scope.runtimeId)throw new BusinessError('FORBIDDEN','Workspace resource owner is not the selected Runtime');
      const route=this.directory.resolve(scope.runtimeId),resource=route.gatewayResource;
      if(!resource)throw new BusinessError('UNSUPPORTED','No authorized desktop resource endpoint is available');
      let value=await this.authentication.gatewayWorkspaceResource(resource,{...params,runtimeId:scope.runtimeId,conversationId,operation:kind==='remotePreview'?'preview.'+params.operation:String(params.operation)},signal);
      if(kind==='remotePreview'&&params.operation==='touch'&&object(value).alive===true){const descriptor=await this.authentication.gatewayWorkspaceResource(resource,{runtimeId:scope.runtimeId,conversationId,operation:'preview.manifest',previewSessionId:String(params.previewSessionId)},signal);value={alive:true,descriptor};}
      if(kind==='remotePreview'&&params.operation==='read'&&params.resourcePath==='asset'){
        const bytes=object(value),headers=object(bytes.headers);
        if(headers['x-preview-source-version']===undefined){
          const manifest=object(await this.authentication.gatewayWorkspaceResource(resource,{runtimeId:scope.runtimeId,conversationId,operation:'preview.manifest',previewSessionId:String(params.previewSessionId)},signal));
          if(manifest.previewSessionId!==params.previewSessionId||manifest.kind!=='range-asset'||typeof manifest.sourceVersion!=='string'||!manifest.sourceVersion||manifest.sourceVersion.length>512||typeof manifest.size!=='number'||!Number.isSafeInteger(manifest.size)||manifest.size<1||manifest.size>1073741824||typeof manifest.expiresAt!=='number'||!Number.isSafeInteger(manifest.expiresAt)||manifest.expiresAt<=Date.now())throw new BusinessError('PROTOCOL_ERROR','Owner preview manifest did not confirm the range source');
          value={...bytes,sourceVersion:manifest.sourceVersion,sourceVersionEvidence:'owner-manifest',ownerPreviewSessionId:manifest.previewSessionId,ownerSourceSize:manifest.size};
        }
      }
      this.target(scope);const current=this.directory.resolve(scope.runtimeId);if(current.target!==route.target||JSON.stringify(current.gatewayResource)!==JSON.stringify(resource))throw new BusinessError('FORBIDDEN','Workspace resource route changed');return value;
    }
    if(kind==='pendingInteractionSnapshot') {`},
    {before:"      case 'workspace.create': method='gateway.createWorkspace';params={name:p.name};break;",after:"      case 'artifact.save': {const capability=object(await this.rpc(t,'initialize',{protocol:'agui'}));this.target(req.scope);if(!Array.isArray(capability.methods))return {state:'failed',code:'PROTOCOL_ERROR',failureEffect:'none'};if(!capability.methods.includes('gateway.saveArtifact'))return {state:'failed',code:'UNSUPPORTED',failureEffect:'none'};method='gateway.saveArtifact';params={conversationId:p.conversationId,id:p.id,kind:p.kind,data:p.data,...(p.turnId!==undefined?{turnId:p.turnId}:{}),...(p.status!==undefined?{status:p.status}:{}),...(p.title!==undefined?{title:p.title}:{}),...(p.messageId!==undefined?{msgId:p.messageId}:{}),...(p.createdAt!==undefined?{createdAt:p.createdAt}:{})};break;}\n      case 'workspace.create': method='gateway.createWorkspace';params={name:p.name};break;"},
    {before:"    if(req.kind==='workspace.create')return {state:'succeeded',result:r};",after:"    if(req.kind==='artifact.save'){if(r.id!==req.params.id||typeof r.updatedAt!=='number'||!Number.isSafeInteger(r.updatedAt)||r.updatedAt<0)throw new BusinessError('PROTOCOL_ERROR','Invalid artifact receipt','unknown');return {state:'succeeded',result:{...ref,id:r.id,updatedAt:r.updatedAt}};}\n    if(req.kind==='workspace.create')return {state:'succeeded',result:r};"},
  ]},
];
