/** Reviewed, additive SDK overlay. Every anchor must match the pinned source exactly.
 * Gateway already accepts these opaque IDs on its existing authenticated methods. */
import { transforms as workspaceTransforms } from './workspace-contract.mjs';
import { transforms as attachmentTransforms } from './attachment-contract.mjs';
import { transforms as interactionTransforms } from './interaction-contract.mjs';
import { transforms as cloudPagesTransforms } from './cloud-pages-contract.mjs';
import { transforms as createReadinessTransforms } from './create-readiness-contract.mjs';
import { transforms as messageSummaryTransforms } from './message-summary-contract.mjs';
import { transforms as agentControlFeaturesTransforms } from './agent-control-features-contract.mjs';
import { transforms as steerTransforms } from './steer-contract.mjs';
import { transforms as lifecycleTransforms } from './conversation-lifecycle-contract.mjs';
export const extensionId = 'agentshell-frontend-contract-v14';
export const transformSourceFiles = ['sdk-compat/caller-identities.mjs', 'sdk-compat/workspace-contract.mjs',
  'sdk-compat/attachment-contract.mjs', 'sdk-compat/interaction-contract.mjs', 'sdk-compat/cloud-pages-contract.mjs', 'sdk-compat/create-readiness-contract.mjs', 'sdk-compat/message-summary-contract.mjs', 'sdk-compat/agent-control-features-contract.mjs', 'sdk-compat/conversation-lifecycle-contract.mjs', 'sdk-compat/steer-contract.mjs'];
const historyDecoder = String.raw`
/** Fresh, bounded owner snapshot only. Never fills missing facts from message history. */
function historySnapshot(value: unknown, req: M.ConversationHistorySnapshotQuery): M.ConversationHistorySnapshot {
  const invalid = (message: string): never => { throw new BusinessError('PROTOCOL_ERROR', message); };
  const object = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : invalid('Invalid history object');
  const raw = object(value);
  const encoded = JSON.stringify(raw);
  if (new TextEncoder().encode(encoded).length > 16 * 1024 * 1024) throw new BusinessError('UNSUPPORTED', 'History snapshot exceeds the 16 MiB budget');
  const string = (v: unknown, required = false): string | undefined => {
    if (v === undefined) return required ? invalid('Missing history identity') : undefined;
    if (typeof v !== 'string') return invalid('Invalid history string');
    return v.trim() ? v : required ? invalid('Empty history identity') : undefined;
  };
  const alias = (r: Record<string, unknown>, camel: string, go: string): unknown => {
    if (Object.hasOwn(r, camel) && Object.hasOwn(r, go) && r[camel] !== r[go]) return invalid('Conflicting history aliases');
    return Object.hasOwn(r, camel) ? r[camel] : r[go];
  };
  const time = (v: unknown): number => {
    if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return v;
    if (typeof v === 'string' && /^(0|[1-9]\d*)$/.test(v) && Number.isSafeInteger(Number(v))) return Number(v);
    return invalid('Invalid history timestamp');
  };
  const list = (v: unknown): Record<string, unknown>[] => {
    if (!Array.isArray(v)) return invalid('Missing authoritative history array');
    if (v.length > 10000) throw new BusinessError('UNSUPPORTED', 'History snapshot exceeds the 10000-row budget');
    return v.map(object);
  };
  const distinct = <T extends { id: string; conversationId: string }>(rows: T[]): T[] => {
    const seen = new Set<string>();
    for (const row of rows) { const key = JSON.stringify([row.conversationId,row.id]); if (seen.has(key)) invalid('Duplicate history identity'); seen.add(key); }
    return rows;
  };
  const session = object(raw.session), conversation = object(session.conversation);
  if (conversation.id !== req.conversationId) return invalid('History Conversation identity mismatch');
  if (session.readProjection != null) {
    if (object(session.readProjection).stale === true) throw new BusinessError('SYNC_NOT_READY', 'History owner returned a stale projection');
    return invalid('Invalid history read projection');
  }
  if(conversation.conversationRole!==undefined&&!['primary','group','child','child_delegated'].includes(String(conversation.conversationRole)))throw new BusinessError('UNSUPPORTED','Unknown owner Conversation role');
  if(conversation.parentConversationId!==undefined&&typeof conversation.parentConversationId!=='string')return invalid('Invalid owner Conversation parent');
  const agentName=string(conversation.agentName);
  const conversationMetadata={...(agentName?{agentName}:{}),...(conversation.conversationRole===undefined?{}:{conversationRole:conversation.conversationRole as M.Conversation['conversationRole']}),...(conversation.parentConversationId===undefined?{}:{parentConversationId:conversation.parentConversationId as string})};
  let extra: Record<string,unknown> = {};
  if (conversation.extra !== undefined && conversation.extra !== '') {
    let parsed = conversation.extra;
    if (typeof parsed === 'string') { try { parsed=JSON.parse(parsed); } catch { return invalid('Invalid history workspace metadata'); } }
    extra=object(parsed);
  }
  const directories=[conversation.workspace,conversation.directory,extra.workspace,extra.directory];
  if (directories.some(path=>path!==undefined&&typeof path!=='string')) return invalid('Invalid history workspace directory');
  const directory=directories.find(path=>typeof path==='string'&&path.trim()) as string|undefined;
  const workspaceMode=extra.workspace_mode;
  if(workspaceMode!==undefined&&typeof workspaceMode!=='string')return invalid('Invalid history workspace mode');
  const selection=extra.remoteWorkspaceSelection===undefined?undefined:object(extra.remoteWorkspaceSelection);
  const remoteSelection=selection?{workspaceRef:string(selection.workspaceRef,true)!,...(selection.displayPath===undefined?{}:{displayPath:typeof selection.displayPath==='string'?selection.displayPath:invalid('Invalid remote workspace display path')})}:undefined;
  const workspace={...(directory!==undefined?{directory}:typeof conversation.directory==='string'?{directory:conversation.directory}:{}),...(workspaceMode===undefined?{}:{workspaceMode}),...(remoteSelection?{remoteSelection}:{})};
  const requested = { turnResults: req.includeTurnResults !== false, artifacts: req.includeArtifacts !== false, fileSnapshots: req.includeFileSnapshots !== false };
  const turns = distinct(list(session.turns).map((r): M.ConversationHistoryTurn => {
    const id = string(alias(r,'id','ID'),true)!, conversationId = string(alias(r,'conversationId','ConversationID'),true)!;
    if (conversationId !== req.conversationId) return invalid('Turn is outside the requested Conversation');
    const startedAt = time(alias(r,'startedAt','StartedAt')), finished = alias(r,'finishedAt','FinishedAt');
    const finishedAt = finished === undefined ? undefined : time(finished);
    const agentId = string(alias(r,'agentId','AgentID')), environmentType = string(alias(r,'environmentType','EnvironmentType')), environmentId = string(alias(r,'environmentId','EnvironmentID'));
    const resultJson = requested.turnResults ? string(alias(r,'resultJson','ResultJSON')) : undefined;
    return { id, conversationId, startedAt, status: string(alias(r,'status','Status'),true)!, ...(agentId?{agentId}:{}), ...(environmentType?{environmentType}:{}), ...(environmentId?{environmentId}:{}), ...(finishedAt!==undefined&&finishedAt>0?{finishedAt}:{}), ...(resultJson?{resultJson}:{}) };
  })).sort((a,b)=>a.startedAt-b.startedAt||(a.id<b.id?-1:a.id>b.id?1:0));
  const json = (v: unknown): M.ConversationHistoryJson => {
    let nodes = 0;
    const copy = (entry: unknown, depth: number): M.ConversationHistoryJson => {
      if (++nodes > 100000 || depth > 64) throw new BusinessError('UNSUPPORTED','Artifact JSON exceeds the snapshot budget');
      if (entry === null || typeof entry === 'string' || typeof entry === 'boolean') return entry;
      if (typeof entry === 'number' && Number.isFinite(entry)) return entry;
      if (Array.isArray(entry)) return entry.map(item=>copy(item,depth+1));
      const source = object(entry);
      return Object.fromEntries(Object.entries(source).map(([key,item])=>[key,copy(item,depth+1)]));
    };
    if (typeof v === 'string') { const original=v; try { v=JSON.parse(original); } catch { return original; } }
    return copy(v,0);
  };
  let groupActiveChildren:M.ConversationGroupActiveChild[]|undefined,planBytes=0;
  if(session.groupActiveChildren!==undefined&&session.groupActiveChildren!==null){
    groupActiveChildren=list(session.groupActiveChildren).map((r):M.ConversationGroupActiveChild=>{
      const conversationId=string(r.conversationId,true)!,parentConversationId=string(r.parentConversationId,true)!;
      if(parentConversationId!==req.conversationId||conversationId===parentConversationId||r.conversationRole!=='child')return invalid('Invalid group active child owner');
      const id={conversationId,parentConversationId,conversationRole:'child' as const,memberId:string(r.memberId,true)!,label:typeof r.label==='string'?r.label:invalid('Invalid group active child label'),turnId:string(r.turnId,true)!,startedAt:time(r.startedAt)};
      let plan:M.ConversationGroupActivePlan|null|undefined;
      if(r.plan===null)plan=null;
      else if(r.plan!==undefined){
        const p=object(r.plan),content=object(p.content);
        if(!Array.isArray(content.todos))return invalid('Invalid group active plan');
        const todos=content.todos.map(value=>{
          const todo=object(value),out:Record<string,string>={};
          for(const key of ['id','todoId','todo_id','title','content','description','text','status','state'])if(todo[key]!==undefined){if(typeof todo[key]!=='string')return invalid('Invalid group active plan text');out[key]=todo[key] as string;}
          return out;
        });
        plan={itemId:string(p.itemId,true)!,position:time(p.position),content:{todos}};
        const size=new TextEncoder().encode(JSON.stringify(plan.content)).length;planBytes+=size;
        if(size>131072||planBytes>524288)throw new BusinessError('UNSUPPORTED','Group active plan exceeds the owner snapshot budget');
      }
      if(r.planUnavailable!==undefined&&r.planUnavailable!=='size_limit')throw new BusinessError('UNSUPPORTED','Unknown group plan availability');
      return {...id,...(plan===undefined?{}:{plan}),...(r.planUnavailable===undefined?{}:{planUnavailable:'size_limit' as const})};
    });
    if(groupActiveChildren.length&&conversation.conversationRole!==undefined&&conversation.conversationRole!=='group')return invalid('Active child control metadata is outside a group');
    const identities=new Set<string>();for(const child of groupActiveChildren){const key=JSON.stringify([child.conversationId,child.turnId,child.memberId]);if(identities.has(key))return invalid('Duplicate group active child identity');identities.add(key);}
  }
  const coordinatorConversationId=session.coordinatorConversationId===undefined?undefined:string(session.coordinatorConversationId,true)!;
  if(coordinatorConversationId===req.conversationId)return invalid('Group coordinator is not a child Conversation');
  const controlMetadata={...(groupActiveChildren===undefined?{}:{groupActiveChildren}),...(coordinatorConversationId===undefined?{}:{coordinatorConversationId})};
  const artifacts = requested.artifacts ? distinct(list(object(raw.artifacts).artifacts).map((r): M.ConversationHistoryArtifact => {
    const turnId = string(r.turnId) ?? string(r.runId), status = string(r.status), updatedAt = r.updatedAt === undefined ? undefined : time(r.updatedAt);
    return { id:string(r.id,true)!,conversationId:string(r.conversationId,true)!,kind:string(r.kind,true)!,data:json(r.data),createdAt:time(r.createdAt),...(turnId?{turnId}:{}),...(status?{status}:{}),...(updatedAt!==undefined&&updatedAt>0?{updatedAt}:{}) };
  })) : undefined;
  const fileSnapshots = requested.fileSnapshots ? distinct(list(object(raw.fileSnapshots).fileSnapshots).map((r): M.ConversationHistoryFileSnapshot => {
    const conversationId=string(r.conversationId,true)!;
    if (conversationId!==req.conversationId) return invalid('File snapshot is outside the requested Conversation');
    const optional = Object.fromEntries([['messageId',r.msgId],['toolCallId',r.toolCallId],['beforeHash',r.beforeHash],['afterHash',r.afterHash],['beforeBlob',r.beforeBlob],['afterBlob',r.afterBlob]].flatMap(([key,value])=>{const v=string(value);return v?[[key,v]]:[];}));
    return {id:string(r.id,true)!,conversationId,filePath:string(r.filePath,true)!,createdAt:time(r.createdAt),...optional};
  })) : undefined;
  return { requested, turns, ...(Object.keys(conversationMetadata).length||Object.keys(controlMetadata).length?{conversationMetadata:{...conversationMetadata,...controlMetadata}}:{}), ...(Object.keys(workspace).length?{workspace}:{}), ...(artifacts?{artifacts}:{}), ...(fileSnapshots?{fileSnapshots}:{}) };
}
`;
export const pendingDecoder = String.raw`
/** One exact owner Conversation only; this is not a group-wide approval inventory. */
export function pendingInteractionSnapshot(value:unknown,req:M.ConversationRef):M.PendingInteractionSnapshot {
  const invalid=(message:string):never=>{throw new BusinessError('PROTOCOL_ERROR',message);};
  const object=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:invalid('Invalid pending interaction object');
  if(!Array.isArray(value))return invalid('Missing owner pending interaction array');
  if(value.length>512||new TextEncoder().encode(JSON.stringify(value)).length>1024*1024)throw new BusinessError('UNSUPPORTED','Pending interaction snapshot exceeds its budget');
  const identity=(v:unknown):string=>typeof v==='string'&&v.trim()&&new TextEncoder().encode(v).length<=256?v:invalid('Invalid pending interaction identity');
  const seen=new Set<string>();
  const items=value.map((entry):M.PendingConversationInteraction=>{
    const r=object(entry);
    if(new TextEncoder().encode(JSON.stringify(r)).length>32768)throw new BusinessError('UNSUPPORTED','Pending interaction exceeds the 32 KiB budget');
    const id=identity(r.id),conversationId=identity(r.conversationId);
    if(conversationId!==req.conversationId||['sessionID','sessionId'].some(key=>r[key]!==undefined&&r[key]!==conversationId))return invalid('Pending interaction owner mismatch');
    if(r.turnId===undefined||r.turnId==='')throw new BusinessError('UNSUPPORTED','Pending interaction has no authoritative Turn binding');
    const turnId=identity(r.turnId);
    if(r.interactionType!=='approval'&&r.interactionType!=='question')throw new BusinessError('UNSUPPORTED','Pending interaction kind is not supported');
    if(seen.has(id))return invalid('Duplicate pending interaction identity');seen.add(id);
    let nodes=0;
    const copy=(v:unknown,depth=0):M.ConversationHistoryJson=>{
      if(++nodes>8192||depth>32)throw new BusinessError('UNSUPPORTED','Pending interaction payload exceeds its budget');
      if(v===null||typeof v==='string'||typeof v==='boolean')return v;
      if(typeof v==='number'&&Number.isFinite(v))return v;
      if(Array.isArray(v))return v.map(item=>copy(item,depth+1));
      return Object.fromEntries(Object.entries(object(v)).map(([key,item])=>[key,copy(item,depth+1)]));
    };
    const strings=Object.fromEntries(['title','message','description','command','permission','cwd','filePath','toolCallId'].flatMap(key=>{if(r[key]===undefined)return [];if(typeof r[key]!=='string')return invalid('Invalid pending interaction display string');return [[key,r[key]]];}));
    const arrays=Object.fromEntries(['patterns','questions','options','allowedDecisions'].flatMap(key=>{if(r[key]===undefined)return [];if(!Array.isArray(r[key]))return invalid('Invalid pending interaction display array');return [[key,copy(r[key])]];}));
    const objects=Object.fromEntries(['metadata','context'].flatMap(key=>{
      if(r[key]===undefined)return [];
      let v=r[key];if(typeof v==='string'){try{v=JSON.parse(v);}catch{return invalid('Invalid pending interaction metadata');}}
      return [[key,copy(object(v))]];
    }));
    const displayKeys=['approval','approvalArguments','approvalAccesses','approvalReasons','approvalEscalation','approvalReview','approvalSessionScope','approvalCacheability','approvalProposedRule','risk','detail'];
    const approvalDisplay=Object.fromEntries(displayKeys.flatMap(key=>r[key]===undefined?[]:[[key,copy(r[key])]]));
    for(const [key,source] of [['approvalEscalation','escalation'],['approvalReview','review']]){if(approvalDisplay[key]===undefined){const value=(r.lookup&&typeof r.lookup==='object'?(r.lookup as Record<string,unknown>)[source]:undefined)??(objects.metadata as Record<string,M.ConversationHistoryJson>|undefined)?.[source];if(value!==undefined)approvalDisplay[key]=copy(value);}}
    const rawRequest=r.approvalRequest??(objects.metadata as Record<string,M.ConversationHistoryJson>|undefined)?.request??(r.lookup&&typeof r.lookup==='object'?(r.lookup as Record<string,unknown>).request:undefined)??r.request;
    let approvalRequest:Record<string,M.ConversationHistoryJson>|undefined;
    if(rawRequest!==undefined){
      const request=object(rawRequest);approvalRequest={};
      for(const key of ['command','toolCallId','cacheability','proposedRule'])if(request[key]!==undefined)approvalRequest[key]=copy(request[key]);
      if(request.intent!==undefined){const intent=object(request.intent),out:Record<string,M.ConversationHistoryJson>={};for(const key of ['toolName','tool_name','arguments','accesses'])if(intent[key]!==undefined)out[key]=copy(intent[key]);
        if(intent.sessionScope!==undefined){const scope=object(intent.sessionScope);if(scope.description!==undefined)out.sessionScope={description:copy(scope.description)};}approvalRequest.intent=out;}
      if(request.evaluation!==undefined){const evaluation=object(request.evaluation),out:Record<string,M.ConversationHistoryJson>={};for(const key of ['risk','reasons'])if(evaluation[key]!==undefined)out[key]=copy(evaluation[key]);approvalRequest.evaluation=out;}
    }
    if(r.nativeInputOnly!==undefined&&typeof r.nativeInputOnly!=='boolean')return invalid('Invalid pending native-input flag');
    const expiry=r.expiresAtMs;
    if(expiry!==undefined&&!(typeof expiry==='number'&&Number.isSafeInteger(expiry)&&expiry>=0)&&!(typeof expiry==='string'&&/^(0|[1-9]\d*)$/.test(expiry)&&Number.isSafeInteger(Number(expiry))))return invalid('Invalid pending interaction expiry');
    return {id,conversationId,turnId,interactionType:r.interactionType,...strings,...arrays,...objects,...approvalDisplay,...(approvalRequest?{approvalRequest}:{}),...(r.pushContent===undefined?{}:{pushContent:copy(r.pushContent)}),...(expiry===undefined?{}:{expiresAtMs:Number(expiry)}),...(r.nativeInputOnly===undefined?{}:{nativeInputOnly:r.nativeInputOnly as boolean})};
  });
  return {ownerConversationId:req.conversationId,scope:'conversation',items};
}
`;
const baseTransforms = [
  { file:'src/internal/service/business/native-interactions.ts',changes:[
    {before:'export function nativeInteractions(rows:',after:pendingDecoder+'\nexport function nativeInteractions(rows:'},
  ]},
  {
    file: 'src/model/business.ts',
    changes: [
      {
        before: 'export interface CreateBase extends RuntimeRef { name: string; config?: Config; workspaceId?:string }',
        after: '/** Demo compatibility: optional caller identity; Gateway remains the durable owner. */\nexport interface CreateBase extends RuntimeRef { name: string; config?: Config; workspaceId?:string; conversationId?: string }',
      },
      {
        before: '  text: string; clientCommandId?: string; inputParts?: W.InputPart[]; targetMemberId?: string; attachmentIds?: string[];',
        after: '  /** Optional Shell identities; omission preserves the standard SDK allocation. */\n  turnId?: string; clientMessageId?: string;\n  text: string; clientCommandId?: string; inputParts?: W.InputPart[]; targetMemberId?: string; attachmentIds?: string[];',
      },
      {
        before: 'export interface Conversation extends ConversationRef {',
        after: 'export interface Conversation extends ConversationRef {\n  /** Optional owner-reported metadata; omission means unavailable, never synthesized. */\n  readonly createdAt?: Int64; readonly updatedAt?: Int64; readonly runtimeAgentId?: string; readonly agentName?: string;\n  readonly conversationRole?: \'primary\'|\'group\'|\'child\'|\'child_delegated\'; readonly parentConversationId?: string;',
      },
      {
        before: 'export interface AgentSummary extends AgentRef {',
        after: `export interface CurrentPrimaryAgent { instanceId: string; catalogId: string; slug: string }
export interface AgentRoutingConfig { primaryAgent: CurrentPrimaryAgent }
export interface AgentRoutingInfo { role?: 'primary' | 'delegate'; mode?: 'direct' | 'orchestrated'; primaryAgentId?: string }
export interface AgentSummary extends AgentRef {
  /** Canonical Gateway directory facts only; not inferred from inventory/category. */
  readonly catalogId?: string; readonly slug?: string; readonly routing?: AgentRoutingInfo;
  /** Exact owner-advertised protocol/adapter type, never inferred from the Agent name. */
  readonly adapterType?: string;
  /** Exact environment advertised by this Runtime's Gateway product directory. */
  readonly sourceEnvironment?: { readonly type: 'local' | 'cloud_desktop'; readonly id: string };`,
      },
      {
        before: 'export interface ConversationManager {',
        after: `export type ConversationHistoryJson = null | boolean | number | string | ConversationHistoryJson[] | { [key:string]: ConversationHistoryJson };
export interface ConversationHistoryTurn { readonly id:string; readonly conversationId:string; readonly startedAt:number; readonly status:string; readonly agentId?:string; readonly environmentType?:string; readonly environmentId?:string; readonly finishedAt?:number; readonly resultJson?:string }
export interface ConversationHistoryArtifact { readonly id:string; readonly conversationId:string; readonly kind:string; readonly data:ConversationHistoryJson; readonly createdAt:number; readonly turnId?:string; readonly status?:string; readonly updatedAt?:number }
export interface ConversationHistoryFileSnapshot { readonly id:string; readonly conversationId:string; readonly filePath:string; readonly createdAt:number; readonly messageId?:string; readonly toolCallId?:string; readonly beforeHash?:string; readonly afterHash?:string; readonly beforeBlob?:string; readonly afterBlob?:string }
export interface ConversationHistorySnapshotQuery extends ConversationRef { includeTurnResults?:boolean; includeArtifacts?:boolean; includeFileSnapshots?:boolean }
export interface ConversationHistoryWorkspace { readonly directory?:string; readonly workspaceMode?:string; readonly remoteSelection?:{ readonly workspaceRef:string; readonly displayPath?:string } }
export interface ConversationGroupActiveTodo { readonly id?:string; readonly todoId?:string; readonly todo_id?:string; readonly title?:string; readonly content?:string; readonly description?:string; readonly text?:string; readonly status?:string; readonly state?:string }
export interface ConversationGroupActivePlan { readonly itemId:string; readonly position:number; readonly content:{readonly todos:readonly ConversationGroupActiveTodo[]} }
export interface ConversationGroupActiveChild { readonly conversationId:string; readonly parentConversationId:string; readonly conversationRole:'child'; readonly memberId:string; readonly label:string; readonly turnId:string; readonly startedAt:number; readonly plan?:ConversationGroupActivePlan|null; readonly planUnavailable?:'size_limit' }
export interface ConversationHistoryMetadata { readonly agentName?:string; readonly conversationRole?:Conversation['conversationRole']; readonly parentConversationId?:string; readonly groupActiveChildren?:readonly ConversationGroupActiveChild[]; readonly coordinatorConversationId?:string }
export interface ConversationHistorySnapshot { readonly requested:{ readonly turnResults:boolean; readonly artifacts:boolean; readonly fileSnapshots:boolean }; readonly conversationMetadata?:ConversationHistoryMetadata; readonly workspace?:ConversationHistoryWorkspace; readonly turns:readonly ConversationHistoryTurn[]; readonly artifacts?:readonly ConversationHistoryArtifact[]; readonly fileSnapshots?:readonly ConversationHistoryFileSnapshot[] }
export interface PendingConversationInteraction { readonly id:string; readonly conversationId:string; readonly turnId:string; readonly interactionType:'approval'|'question'; readonly title?:string; readonly message?:string; readonly command?:string; readonly approvalRequest?:{readonly [key:string]:ConversationHistoryJson}; readonly approval?:ConversationHistoryJson; readonly approvalArguments?:ConversationHistoryJson; readonly approvalAccesses?:ConversationHistoryJson; readonly approvalReasons?:ConversationHistoryJson; readonly approvalEscalation?:ConversationHistoryJson; readonly approvalReview?:ConversationHistoryJson; readonly approvalSessionScope?:ConversationHistoryJson; readonly approvalCacheability?:ConversationHistoryJson; readonly approvalProposedRule?:ConversationHistoryJson; readonly risk?:ConversationHistoryJson; readonly detail?:ConversationHistoryJson; readonly description?:string; readonly permission?:string; readonly cwd?:string; readonly filePath?:string; readonly toolCallId?:string; readonly patterns?:readonly ConversationHistoryJson[]; readonly questions?:readonly ConversationHistoryJson[]; readonly options?:readonly ConversationHistoryJson[]; readonly allowedDecisions?:readonly ConversationHistoryJson[]; readonly metadata?:{readonly [key:string]:ConversationHistoryJson}; readonly context?:{readonly [key:string]:ConversationHistoryJson}; readonly pushContent?:ConversationHistoryJson; readonly expiresAtMs?:number; readonly nativeInputOnly?:boolean }
export interface PendingInteractionSnapshot { readonly ownerConversationId:string; readonly scope:'conversation'; readonly items:readonly PendingConversationInteraction[] }
export interface ConversationManager {
  getPendingInteractionSnapshot(ctx:Context,req:ConversationRef):Promise<Snapshot<PendingInteractionSnapshot>>;
  getConversationHistorySnapshot(ctx:Context,req:ConversationHistorySnapshotQuery):Promise<Snapshot<ConversationHistorySnapshot>>;`,
      },
      {
        before: '  listAgents(ctx: Context, req: RuntimeRef): Promise<Snapshot<AgentSummary[]>>;',
        after: '  listAgents(ctx: Context, req: RuntimeRef): Promise<Snapshot<AgentSummary[]>>;\n  getAgentRoutingConfig(ctx: Context, req: RuntimeRef): Promise<Snapshot<AgentRoutingConfig>>;',
      },
    ],
  },
  {
    file: 'src/manager/conversation-manager.ts',
    changes: [
      {
        before: 'export class ConversationManager implements M.ConversationManager {',
        after: `import { pendingInteractionSnapshot } from '../internal/service/business/native-interactions';\n${historyDecoder}\nexport class ConversationManager implements M.ConversationManager {`,
      },
      {
        before: 'export class ConversationManager implements M.ConversationManager {',
        after: `function callerIdentity(value: unknown, name: string, conversation = false): void {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(value) || value === '.' || value === '..' || (conversation && value.startsWith('acp:')))
    throw new BusinessError('INVALID_ARGUMENT', 'Invalid caller ' + name);
}

export class ConversationManager implements M.ConversationManager {`,
      },
      {
        before: "['mode', 'name', 'config', 'agentId', 'subAgentId', 'coordinatorAgentId', 'members', 'workspaceId']",
        after: "['mode', 'name', 'config', 'agentId', 'subAgentId', 'coordinatorAgentId', 'members', 'workspaceId', 'conversationId']",
        count: 2,
      },
      {
        before: '    if (req.config) config(req.config);',
        after: "    if (req.conversationId !== undefined) callerIdentity(req.conversationId, 'conversationId', true);\n    if (req.config) config(req.config);",
      },
      {
        before: "['text', 'targetMemberId', 'attachmentIds', 'mentions', 'clientCommandId', 'inputParts']",
        after: "['text', 'targetMemberId', 'attachmentIds', 'mentions', 'clientCommandId', 'inputParts', 'turnId', 'clientMessageId']",
        count: 2,
      },
      {
        before: "    if (typeof req.text !== 'string' || (!req.text.trim()",
        after: "    if (req.turnId !== undefined) callerIdentity(req.turnId, 'turnId');\n    if (req.clientMessageId !== undefined) callerIdentity(req.clientMessageId, 'clientMessageId');\n    if (typeof req.text !== 'string' || (!req.text.trim()",
      },
      {
        before: "['conversationId', 'text', 'targetMemberId', 'attachmentIds', 'mentions', 'clientCommandId', 'inputParts']",
        after: "['conversationId', 'text', 'targetMemberId', 'attachmentIds', 'mentions', 'clientCommandId', 'inputParts', 'turnId', 'clientMessageId']",
      },
      {
        before: '  getConversationSummary(ctx:M.Context,req:M.ConversationRef){ref(req);return this.service.conversationSummary(ctx,req);}',
        after: `  getConversationSummary(ctx:M.Context,req:M.ConversationRef){ref(req);return this.service.conversationSummary(ctx,req);}
  getPendingInteractionSnapshot(ctx:M.Context,req:M.ConversationRef):Promise<M.Snapshot<M.PendingInteractionSnapshot>> {
    ref(req);const frozen={...req};
    return this.service.remoteRead(ctx,frozen,'pendingInteractionSnapshot',{conversationId:frozen.conversationId},value=>pendingInteractionSnapshot(value,frozen));
  }
  getConversationHistorySnapshot(ctx:M.Context,req:M.ConversationHistorySnapshotQuery):Promise<M.Snapshot<M.ConversationHistorySnapshot>> {
    ref(req,['includeTurnResults','includeArtifacts','includeFileSnapshots']);
    for(const key of ['includeTurnResults','includeArtifacts','includeFileSnapshots'] as const) if(req[key]!==undefined&&typeof req[key]!=='boolean') throw new BusinessError('INVALID_ARGUMENT','Invalid history inclusion flag');
    const frozen={...req};
    return this.service.remoteRead(ctx,frozen,'conversationHistorySnapshot',{conversationId:frozen.conversationId,...(frozen.includeTurnResults===undefined?{}:{includeTurnResults:frozen.includeTurnResults}),...(frozen.includeArtifacts===undefined?{}:{includeArtifacts:frozen.includeArtifacts}),...(frozen.includeFileSnapshots===undefined?{}:{includeFileSnapshots:frozen.includeFileSnapshots})},value=>historySnapshot(value,frozen));
  }`,
      },
    ],
  },
  {
    file: 'src/internal/service/business/operations.ts',
    changes: [
      {
        before: "    if (kind === 'conversation.create') { const h=",
        after: "    if (kind === 'conversation.create' && requestParams.conversationId === undefined) { const h=",
      },
      {
        before: "    if (kind === 'message.send') requestParams.clientMessageId = key;",
        after: "    if (kind === 'message.send' && requestParams.clientMessageId === undefined) requestParams.clientMessageId = key;",
      },
      {
        before: "{clientMessageId:key,hasAttachments:",
        after: "{clientMessageId:String(requestParams.clientMessageId),...(typeof requestParams.turnId==='string'?{turnId:requestParams.turnId}:{}),hasAttachments:",
      },
      {
        before: '          const v = value as Record<string, unknown>;',
        after: `          const v = value as Record<string, unknown>;
          if (kind === 'message.send' && (v.clientMessageId !== requestParams.clientMessageId || (requestParams.turnId !== undefined && v.turnId !== requestParams.turnId)))
            throw new BusinessError('PROTOCOL_ERROR', 'Accepted message identity mismatch', 'unknown', false, traceId);`,
      },
      {
        before: "if(rec.kind==='message.send'){if(typeof r.messageId!=='string'||typeof r.turnId!=='string'||typeof r.clientMessageId!=='string')throw new BusinessError('PROTOCOL_ERROR','Missing message receipt','unknown');return",
        after: "if(rec.kind==='message.send'){if(typeof r.messageId!=='string'||typeof r.turnId!=='string'||typeof r.clientMessageId!=='string')throw new BusinessError('PROTOCOL_ERROR','Missing message receipt','unknown');if((rec.correlation?.clientMessageId!==undefined&&r.clientMessageId!==rec.correlation.clientMessageId)||(rec.correlation?.turnId!==undefined&&r.turnId!==rec.correlation.turnId))throw new BusinessError('PROTOCOL_ERROR','Recovered message identity mismatch','unknown');return",
      },
    ],
  },
  {
    file: 'src/internal/integrate/gateway/production-integration.ts',
    changes: [
      {
        before: "    if(kind==='conversationSummary'){",
        after: `    if(kind==='pendingInteractionSnapshot') {
      const capabilities=object(await rpc('initialize',{protocol:'agui'}));
      if(!Array.isArray(capabilities.methods)||capabilities.methods.some((method:unknown)=>typeof method!=='string'))throw new BusinessError('PROTOCOL_ERROR','Invalid Gateway pending interaction capabilities');
      if(!capabilities.methods.includes('gateway.listPendingInteractions'))throw new BusinessError('UNSUPPORTED','Pending interaction owner method is not advertised');
      return rpc('gateway.listPendingInteractions',{conversationId:params.conversationId});
    }
    if(kind==='conversationSummary'){`,
      },
      {
        before: "    if(kind==='conversationSummary'){",
        after: `    if(kind==='conversationHistorySnapshot') {
      const capabilities=object(await rpc('initialize',{protocol:'agui'}));
      if(!Array.isArray(capabilities.methods)||capabilities.methods.some((method:unknown)=>typeof method!=='string'))throw new BusinessError('PROTOCOL_ERROR','Invalid Gateway history capabilities');
      const methods=['gateway.getSession',...(params.includeArtifacts===false?[]:['gateway.getArtifacts']),...(params.includeFileSnapshots===false?[]:['gateway.getFileSnapshots'])];
      if(methods.some(method=>!capabilities.methods.includes(method)))throw new BusinessError('UNSUPPORTED','Requested history owner method is not advertised');
      const [session,artifacts,fileSnapshots]=await Promise.all([rpc('gateway.getSession',{conversationId:params.conversationId,projectionOnly:true}),params.includeArtifacts===false?undefined:rpc('gateway.getArtifacts',{conversationId:params.conversationId}),params.includeFileSnapshots===false?undefined:rpc('gateway.getFileSnapshots',{conversationId:params.conversationId})]);
      return {session,...(artifacts===undefined?{}:{artifacts}),...(fileSnapshots===undefined?{}:{fileSnapshots})};
    }
    if(kind==='conversationSummary'){`,
      },
      {
        before: "    if(kind==='conversationSummary'){",
        after: `    if(kind==='agentRoutingConfig') {
      const capabilities = object(await rpc('initialize', { protocol: 'agui' }));
      if (!Array.isArray(capabilities.methods) || capabilities.methods.some((method: unknown) => typeof method !== 'string')) throw new BusinessError('PROTOCOL_ERROR', 'Invalid Gateway method capabilities');
      if (!capabilities.methods.includes('gateway.getAgentRoutingConfig')) throw new BusinessError('UNSUPPORTED', 'Agent routing query is not advertised');
      return rpc('gateway.getAgentRoutingConfig', {});
    }
    if(kind==='conversationSummary'){`,
      },
      {
        before: "method = 'gateway.sendMessage'; params = { conversationId: p.conversationId, prompt: p.text, idempotencyKey: p.clientMessageId, clientUserMessageId: p.clientMessageId,",
        after: "method = 'gateway.sendMessage'; params = { conversationId: p.conversationId, prompt: p.text, idempotencyKey: p.clientMessageId, clientUserMessageId: p.clientMessageId, ...(p.turnId !== undefined ? { turnId: p.turnId } : {}),",
      },
    ],
  },
  {
    file: 'src/internal/service/business/native-projection.ts',
    changes: [
      {
        before: "category: primary ? 'primary' : 'agent', probeStatus,",
        after: "category: primary ? 'primary' : 'agent', probeStatus, ...(typeof adapter === 'string' && adapter ? { adapterType: adapter } : {}),",
      },
      {
        before: "if (wire.DataType === 'conversation' && ['primary', 'group'].includes(p.conversation_role)",
        after: "if (wire.DataType === 'conversation' && ['primary', 'group', 'child', 'child_delegated'].includes(p.conversation_role)",
      },
      {
        before: "export const no = { supported: false, reasonCode: 'AG_CONTRACT_PENDING' };",
        after: `function agentRouting(value: unknown): M.AgentRoutingInfo | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const r = value as Record<string, unknown>;
  const routing: M.AgentRoutingInfo = {
    ...((r.role === 'primary' || r.role === 'delegate') ? { role: r.role } : {}),
    ...((r.mode === 'direct' || r.mode === 'orchestrated') ? { mode: r.mode } : {}),
    ...(typeof r.primaryAgentId === 'string' && r.primaryAgentId ? { primaryAgentId: r.primaryAgentId } : {}),
  };
  return Object.keys(routing).length ? routing : undefined;
}
export const no = { supported: false, reasonCode: 'AG_CONTRACT_PENDING' };`,
      },
      {
        before: '          view.agents.push({ runtimeId, agentId, presentation:',
        after: `          const routing = fromRuntime ? undefined : agentRouting(a.routing);
          const sourceEnvironment = !fromRuntime && (a.envType === 'local' || a.envType === 'cloud_desktop')
            && typeof a.envId === 'string' && a.envId.trim() && a.envId.length <= 256
            ? { type: a.envType as 'local' | 'cloud_desktop', id: a.envId } : undefined;
          view.agents.push({ runtimeId, agentId, ...(!fromRuntime && typeof a.catalogId === 'string' && a.catalogId ? { catalogId: a.catalogId } : {}), ...(!fromRuntime && typeof a.slug === 'string' && a.slug ? { slug: a.slug } : {}), ...(routing ? { routing } : {}), ...(sourceEnvironment ? { sourceEnvironment } : {}), presentation:`,
      },
      {
        before: "view.conversations.push({ runtimeId, conversationId: String(p.conversation_id), name: String(p.name || ''), mode:",
        after: "view.conversations.push({ runtimeId, conversationId: String(p.conversation_id), name: String(p.name || ''), conversationRole: p.conversation_role, ...(typeof p.parent_conversation_id === 'string' ? { parentConversationId: p.parent_conversation_id } : {}), ...(p.created_at == null ? {} : { createdAt: decimal(p.created_at) }), ...(p.updated_at == null ? {} : { updatedAt: decimal(p.updated_at) }), ...(typeof p.runtime_agent_id === 'string' && p.runtime_agent_id ? { runtimeAgentId: p.runtime_agent_id } : {}), mode:",
      },
      {
        before: "          p.conversation_kind !== 'voice_call' && !!view.configs[view.configs.length - 1].writeVersion ? yes : no;",
        after: "          p.conversation_kind !== 'voice_call' && !!view.configs[view.configs.length - 1].writeVersion ? yes : no;\n        if(['child','child_delegated'].includes(p.conversation_role))view.conversations[view.conversations.length-1].capabilities={send:no,configure:no,members:no,resources:no};",
      },
    ],
  },
  {
    file: 'src/internal/service/business/summary-sidebar.ts',
    changes: [
      {
        before: "  if(req.archive&&req.archive!=='active'||req.pin&&req.pin!=='unpinned'&&req.pin!=='pinned')throw new BusinessError('UNSUPPORTED','Unsupported cold sidebar filter');",
        after: "  if(req.archive&&req.archive!=='active'&&req.archive!=='archived'||req.pin&&req.pin!=='unpinned'&&req.pin!=='pinned'&&!(req.archive==='archived'&&req.pin==='all'))throw new BusinessError('UNSUPPORTED','Unsupported cold sidebar filter');",
      },
      { before: "  if(req.pin==='pinned'){", after: "  if(req.pin==='pinned'||req.archive==='archived'){" },
      { before: "    return pinned(scope,req as M.SidebarRowsQuery,rpc,resolveRuntime);", after: "    if((req as M.SidebarRowsQuery).order==='pinned'&&req.pin!=='pinned')throw new BusinessError('UNSUPPORTED','Pinned ordering requires pinned filter');\n    return ownerIndexedRows(scope,req as M.SidebarRowsQuery,rpc,resolveRuntime);" },
      { before: 'async function pinned(scope:Scope,', after: 'async function ownerIndexedRows(scope:Scope,' },
      {
        before: "{pinned:true,archived:false,conversationKind:'standard',dataScope:'local_root',limit:100,",
        after: "{...(req.pin==='pinned'?{pinned:true}:req.pin==='unpinned'?{pinned:false}:{}),archived:req.archive==='archived',conversationKind:'standard',dataScope:'local_root',limit:100,",
      },
      {
        before: "if(!row.pinned||row.archived||seen.has(row.conversationId))",
        after: "if((req.pin==='pinned'&&!row.pinned)||(req.pin==='unpinned'&&row.pinned)||row.archived!==(req.archive==='archived')||seen.has(row.conversationId))",
      },
      {
        before: "  if(!['primary','group'].includes(String(c.conversationRole))||typeof c.name!=='string')throw new BusinessError('PROTOCOL_ERROR','Invalid sidebar summary');",
        after: "  if(!['primary','group','child','child_delegated'].includes(String(c.conversationRole))||typeof c.name!=='string'||c.parentConversationId!==undefined&&typeof c.parentConversationId!=='string'||c.agentName!==undefined&&typeof c.agentName!=='string')throw new BusinessError('PROTOCOL_ERROR','Invalid sidebar summary');",
      },
      {
        before: "mode:c.conversationRole==='group'?'group':'single',agentId:",
        after: "mode:c.conversationRole==='group'?'group':'single',conversationRole:c.conversationRole as M.Conversation['conversationRole'],...(typeof c.agentName==='string'&&c.agentName.trim()?{agentName:c.agentName}:{}),...(c.parentConversationId===undefined?{}:{parentConversationId:c.parentConversationId as string}),agentId:",
      },
      {
        before: "presentation:{kind:'standard',visibleInSidebar:true,",
        after: "presentation:{kind:'standard',visibleInSidebar:['primary','group'].includes(String(c.conversationRole))&&!c.parentConversationId,",
      },
      {
        before: "import {selectGroups,selectSidebarRows} from './sidebar';",
        after: "import {selectGroups,selectSidebarRows,sidebarFilter} from './sidebar';",
      },
      {
        before: '    revision:numeric(c.updatedAt),lastActivityAt:activity.toString(),',
        after: "    ...(c.createdAt == null ? {} : { createdAt: decimal(c.createdAt) }), ...(c.updatedAt == null ? {} : { updatedAt: decimal(c.updatedAt) }), ...(typeof c.runtimeAgentId === 'string' && c.runtimeAgentId ? { runtimeAgentId: c.runtimeAgentId } : {}),\n    revision:numeric(c.updatedAt),lastActivityAt:activity.toString(),",
      },
      {
        before: "  if(kind==='sidebarGroups'){\n    const q=req as M.ConversationGroupQuery;",
        after: "  if(req.appConversationOnlyAgentIds !== undefined)params.appConversationOnlyAgentIds=req.appConversationOnlyAgentIds;\n  if(kind==='sidebarGroups'){\n    const q=req as M.ConversationGroupQuery;",
      },
      {
        before: "  const filtered=rows.filter(r=>!req.titleQuery||r.name.toLowerCase().includes(req.titleQuery.trim().toLowerCase()));",
        after: "  const appConversationMatches=sidebarFilter(req);\n  const filtered=rows.filter(r=>appConversationMatches(r)&&(!req.titleQuery||r.name.toLowerCase().includes(req.titleQuery.trim().toLowerCase())));",
      },
    ],
  },
  {
    file: 'src/model/web-workspace.ts',
    changes: [
      {
        before: 'export interface SidebarFilter {',
        after: '/** Generic caller-owned visibility rule; applied before aggregation and paging. */\nexport interface SidebarFilter {\n    appConversationOnlyAgentIds?: string[];',
      },
    ],
  },
  {
    file: 'src/internal/service/business/sidebar.ts',
    changes: [
      {
        before: 'export function sidebarFilter(req: M.SidebarFilter) {',
        after: `// Match the owner\'s Unicode trim/simple-lower semantics without Provider names.
const sidebarTrim=(value:string)=>value.replace(/^[\\u0009-\\u000d\\u0020\\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]+|[\\u0009-\\u000d\\u0020\\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]+$/gu,'');
const sidebarFold=(value:string)=>Array.from(value,ch=>ch==='\\u0130'?'i':ch.toLowerCase()).join('');
const sidebarAppId=/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
export function sidebarFilter(req: M.SidebarFilter) {`,
      },
      {
        before: "        throw new BusinessError('INVALID_ARGUMENT', 'Invalid sidebar filter');\n}",
        after: `        throw new BusinessError('INVALID_ARGUMENT', 'Invalid sidebar filter');
    const values=req.appConversationOnlyAgentIds;
    if(values!==undefined&&(!Array.isArray(values)||values.length>64||values.some(id=>typeof id!=='string'||new TextEncoder().encode(id).length>256||!sidebarTrim(id)||/[\\u0000-\\u001f\\u007f-\\u009f]/u.test(id))))
        throw new BusinessError('INVALID_ARGUMENT','Invalid app Conversation Agent filter');
    const ids=new Set((values??[]).map(id=>sidebarFold(sidebarTrim(id))));
    return (c:Pick<M.Conversation,'agentId'|'conversationId'>)=>!ids.has(sidebarFold(sidebarTrim(c.agentId??'')))||sidebarAppId.test(c.conversationId);
}`,
      },
      {
        before: "'titleQuery', 'archive', 'pin', 'category',",
        after: "'titleQuery', 'archive', 'pin', 'category', 'appConversationOnlyAgentIds',",
        count: 2,
      },
      {
        before: '    sidebarFilter(req);',
        after: '    const appConversationMatches=sidebarFilter(req);',
        count: 2,
      },
      {
        before: 'v.conversations.filter(c => matches(c, req)',
        after: 'v.conversations.filter(c => appConversationMatches(c) && matches(c, req)',
        count: 2,
      },
    ],
  },
  {
    file: 'src/internal/service/business/ports.ts',
    changes: [
      {
        before: "export type ReadKind = 'conversationSummary'",
        after: "export type ReadKind = 'agentRoutingConfig' | 'conversationHistorySnapshot' | 'pendingInteractionSnapshot' | 'conversationSummary'",
      },
    ],
  },
  {
    file: 'src/manager/agent-manager.ts',
    changes: [
      {
        before: '  listAgents(ctx: M.Context, req: M.RuntimeRef) { runtime(req); return this.service.catalogQuery(ctx, req, v => v.agents); }',
        after: `  listAgents(ctx: M.Context, req: M.RuntimeRef) { runtime(req); return this.service.catalogQuery(ctx, req, v => v.agents); }
  /** Owner read only; no locally selected primary or fallback route is retained. */
  getAgentRoutingConfig(ctx: M.Context, req: M.RuntimeRef): Promise<M.Snapshot<M.AgentRoutingConfig>> {
    runtime(req);
    return this.service.remoteRead(ctx, { ...req }, 'agentRoutingConfig', {}, value => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BusinessError('PROTOCOL_ERROR', 'Invalid Agent routing response');
      const result = value as Record<string, unknown>, primary = result.primaryAgent;
      if (Object.keys(result).length !== 1 || !Object.hasOwn(result, 'primaryAgent') || !primary || typeof primary !== 'object' || Array.isArray(primary)) throw new BusinessError('PROTOCOL_ERROR', 'Invalid Agent routing response');
      const p = primary as Record<string, unknown>;
      if (Object.keys(p).length !== 3 || ['instanceId', 'catalogId', 'slug'].some(key => !Object.hasOwn(p, key) || typeof p[key] !== 'string' || !(p[key] as string).trim())) throw new BusinessError('PROTOCOL_ERROR', 'Invalid primary Agent identity');
      return { primaryAgent: { instanceId: p.instanceId as string, catalogId: p.catalogId as string, slug: p.slug as string } };
    });
  }`,
      },
    ],
  },
  {
    file: 'src/internal/service/business/service.ts',
    changes: [
      {
        before: "      const projection=this.domainProjection(runtimeId,base,req.conversationId,kind==='modelCatalog'?'models':'agents');",
        after: "      const projection:M.Projection=kind==='conversationHistorySnapshot'||kind==='pendingInteractionSnapshot'?{phase:'ready',coverage:'complete',readinessDomain:'summaries',generation:this.integration.scopeGeneration?.(scope)??'summary',viewVersion:'summary',statusVersion:'0'}:this.domainProjection(runtimeId,base,req.conversationId,kind==='modelCatalog'?'models':'agents');",
      },
    ],
  },
  {
    file: 'src/index.ts',
    changes: [
      {
        before: 'export type { Context, RuntimeRef,',
        after: 'export type { ConversationGroupActiveTodo, ConversationGroupActivePlan, ConversationGroupActiveChild, PendingConversationInteraction, PendingInteractionSnapshot, ConversationHistoryJson, ConversationHistoryTurn, ConversationHistoryArtifact, ConversationHistoryFileSnapshot, ConversationHistorySnapshotQuery, ConversationHistoryWorkspace, ConversationHistoryMetadata, ConversationHistorySnapshot, CurrentPrimaryAgent, AgentRoutingConfig, AgentRoutingInfo, Context, RuntimeRef,',
      },
    ],
  },
];

// Each source file has one final transform and hash. Independent additive
// modules compose after the pinned v9 contracts without overwriting each other.
const combined = new Map();
for (const transform of [...baseTransforms, ...workspaceTransforms, ...attachmentTransforms, ...interactionTransforms, ...cloudPagesTransforms, ...createReadinessTransforms, ...messageSummaryTransforms, ...agentControlFeaturesTransforms, ...lifecycleTransforms, ...steerTransforms]) {
  if (!transform || typeof transform.file !== 'string' || !Array.isArray(transform.changes)) throw new Error('Invalid SDK contract transform');
  const prior = combined.get(transform.file);
  if (prior) prior.changes.push(...transform.changes);
  else combined.set(transform.file, { file: transform.file, changes: [...transform.changes] });
}
export const transforms = [...combined.values()];

export function applyCompatibilityTransform(transform, source) {
  let result = source;
  for (const change of transform.changes) {
    const count = result.split(change.before).length - 1;
    if (count !== (change.count ?? 1)) throw new Error(`SDK compatibility anchor changed: ${transform.file} (expected ${change.count ?? 1}, found ${count})`);
    result = result.split(change.before).join(change.after);
  }
  return result;
}
