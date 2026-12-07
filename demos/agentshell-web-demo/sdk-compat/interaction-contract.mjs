/** Additive public interaction metadata over the SDK's existing authorized replica.
 * No Provider request, authority, route or durable state is introduced. */
const model = String.raw`export interface InteractionResolutionMetadata {
  readonly selectedOptionId?: string; readonly resolvedAt?: Int64; readonly isAuto?: boolean;
}
export interface InteractionDecisionEvent extends ConversationRef {
  readonly eventId: string; readonly ownerConversationId: string; readonly turnId: string; readonly agentId?: string;
  readonly name: 'approval.auto-approved'|'approval.auto-denied'|'agent-gateway.approval.auto-approved.v1'|'agent-gateway.approval.auto-denied.v1';
  readonly sequence: Int64; readonly timestamp?: Int64; readonly value: {readonly [key:string]: ConversationHistoryJson};
}
`;
const helpers = String.raw`
/** Read-only asked-time display from this already-authorized public Hub frame.
 * It never supplies lifecycle, option authority, or a response write version. */
function interactionDisplayDetails(props:Data,scope:Scope,owner:string,turnId:string,id:string):M.PendingConversationInteraction|undefined {
  try {
    const {sessionID: _providerSession,sessionId: _providerSessionAlias,...fields}=props;
    const value=pendingInteractionSnapshot([{...fields,id,conversationId:owner,turnId,interactionType:'approval'}],{runtimeId:scope.runtimeId,conversationId:owner}).items[0];
    const pick=(source:unknown,keys:string[])=>{const object=asObject(source)??{};return Object.fromEntries(keys.filter(k=>object[k]!==undefined).map(k=>[k,object[k]]));};
    const displayKeys=['approval','approvalArguments','approvalAccesses','approvalReasons','approvalEscalation','approvalReview','approvalSessionScope','approvalCacheability','approvalProposedRule','risk','detail'];
    const {metadata,context,...rest}=value;
    const safeMetadata=pick(metadata,['command','permission','toolCallId',...displayKeys]);
    const safeContext=pick(context,['command','cwd','filePath','permission']);
    const extra=pick(asObject(context)?.extra,displayKeys);if(Object.keys(extra).length)safeContext.extra=extra;
    const result={...rest,...(Object.keys(safeMetadata).length?{metadata:safeMetadata}:{}),...(Object.keys(safeContext).length?{context:safeContext}:{})};
    return new TextEncoder().encode(JSON.stringify(result)).length<=32768?result as M.PendingConversationInteraction:undefined;
  } catch(error) { if(error instanceof BusinessError&&['PROTOCOL_ERROR','UNSUPPORTED'].includes(error.code))return;throw error; }
}
/** Only actual terminal metadata; never derive selected options or time from outcome. */
function resolutionMetadata(stored: Data | undefined, frame: Data | undefined, state: M.Interaction['state']): M.InteractionResolutionMetadata | undefined {
  if (!['resolved','expired','orphaned'].includes(state)) return;
  const terminalFrame=frame&&['resolved','expired','orphaned'].includes(lifecycle(frame.status,frame.outcome).state)?frame:undefined;
  const selectedOptionId=string(stored?.selected_option_id)??string(terminalFrame?.selectedOptionId);
  const storedAt=integer(stored?.resolved_at),resolvedAt=storedAt&&storedAt!=='0'?storedAt:integer(terminalFrame?.resolvedAt);
  const rawAuto=stored?.is_auto??terminalFrame?.isAuto;
  const isAuto=typeof rawAuto==='boolean'?rawAuto:rawAuto===0?false:rawAuto===1?true:undefined;
  if(!selectedOptionId&&(!resolvedAt||resolvedAt==='0')&&isAuto===undefined)return;
  return {...(selectedOptionId?{selectedOptionId}:{}),...(resolvedAt&&resolvedAt!=='0'?{resolvedAt}:{}),...(isAuto===undefined?{}:{isAuto})};
}

/** Verified public approval notices, independent from pending-interaction existence.
 * Auto decisions normally short-circuit before there is a pending request. */
export function nativeInteractionDecisionEvents(rows: readonly ReplicaRow[], scope: Scope): M.InteractionDecisionEvent[] {
  const names=new Set(['approval.auto-approved','approval.auto-denied','agent-gateway.approval.auto-approved.v1','agent-gateway.approval.auto-denied.v1']);
  const entries=rows.filter(row=>!row.deleted&&row.table==='native_outbox').flatMap(row=>{const wire=asObject(row.data),p=parse(wire?.Payload);return wire&&p?[{row,wire,p}]:[];});
  const deleted=new Set(entries.filter(e=>e.wire.Source==='store'&&e.wire.DataType==='conversation'&&(e.p.op==='delete'||integer(e.p.deleted_at??0)!=='0')).map(e=>e.p.conversation_id));
  const events=new Map<string,M.InteractionDecisionEvent>();let bytes=0;
  const identity=(v:unknown)=>{const id=string(v);return id&&new TextEncoder().encode(id).length<=256&&!/[\u0000-\u001f\u007f]/u.test(id)?id:undefined;};
  for(const {wire,p} of entries){
    if(wire.Source!=='hub'||wire.DataType!=='hub_frame'||p.visibility!=='public'||p.frame_type!=='CUSTOM')continue;
    const b=asObject(p.body);if(b?.type!=='CUSTOM'||!names.has(b.name))continue;
    const owner=identity(p.conversation_id),turnId=identity(p.run_id),root=identity(p.presentation_conversation_id)??(wire.RootConversationID===owner?owner:undefined);
    const sequence=integer(p.sequence),sourceId=integer(wire.ID),value=asObject(b.value);
    if(!owner||!root||!turnId||!sequence||!sourceId||!value||wire.RootConversationID&&wire.RootConversationID!==root||[owner,root].some(id=>deleted.has(id)))continue;
    if(value.conversationId!==undefined&&value.conversationId!==owner||value.turnId!==undefined&&value.turnId!==turnId||value.runId!==undefined&&value.runId!==turnId)continue;
    if(!identity(value.permissionId)&&!identity(value.toolCallId))continue;
    let nodes=0;
    const json=(value:unknown,depth=0):M.ConversationHistoryJson=>{
      if(++nodes>8192||depth>32)throw new BusinessError('UNSUPPORTED','Approval notice exceeds its JSON budget');
      if(value===null||typeof value==='string'||typeof value==='boolean')return value;
      if(typeof value==='number'&&Number.isFinite(value))return value;
      if(Array.isArray(value))return value.map(v=>json(v,depth+1));
      const object=asObject(value);if(!object)throw new BusinessError('PROTOCOL_ERROR','Invalid approval notice value');
      return Object.fromEntries(Object.entries(object).map(([key,item])=>[key,json(item,depth+1)]));
    };
    const payload:Record<string,M.ConversationHistoryJson>={};
    for(const key of ['conversationId','permissionId','toolCallId','command','scopeType','scopeValue','riskLevel','reason','permission','cwd','filePath','detail','userAuthorization','title']){
      if(value[key]===undefined)continue;if(typeof value[key]!=='string')throw new BusinessError('PROTOCOL_ERROR','Invalid approval notice text');payload[key]=value[key];
    }
    for(const key of ['approvalArguments','approvalAccesses'])if(value[key]!==undefined)payload[key]=json(value[key]);
    const size=new TextEncoder().encode(JSON.stringify(payload)).length;
    if(size>32768)throw new BusinessError('UNSUPPORTED','Approval notices exceed the snapshot budget');
    const eventId='approval:'+sha256Hex(new TextEncoder().encode(canonical([scope.runtimeId,root,owner,turnId,sourceId,sequence,b.name])));
    const timestamp=integer(p.timestamp),agentId=identity(p.agent_id);
    const event:M.InteractionDecisionEvent={runtimeId:scope.runtimeId,conversationId:root,eventId,ownerConversationId:owner,turnId,name:b.name,sequence,value:payload,...(agentId?{agentId}:{}),...(timestamp?{timestamp}:{})};
    const previous=events.get(eventId);if(previous&&canonical(previous)!==canonical(event))throw new BusinessError('PROTOCOL_ERROR','Conflicting approval notice identity');
    if(previous)continue;bytes+=size;
    if(bytes>4*1024*1024||events.size>=512)throw new BusinessError('UNSUPPORTED','Approval notices exceed the snapshot budget');
    events.set(eventId,event);
  }
  return [...events.values()].sort((a,b)=>BigInt(a.sequence)<BigInt(b.sequence)?-1:BigInt(a.sequence)>BigInt(b.sequence)?1:a.eventId.localeCompare(b.eventId));
}
`;

export const transforms = [
  { file: 'src/model/business.ts', changes: [
    { before: 'export type Interaction = ConversationRef & {', after: model + 'export type Interaction = ConversationRef & {\n  readonly displayDetails?: PendingConversationInteraction;\n  readonly resolution?: InteractionResolutionMetadata;' },
    { before: '  observeInteractions(ctx:', after: '  listInteractionDecisionEvents(ctx: Context, req: ConversationRef): Promise<Snapshot<InteractionDecisionEvent[]>>;\n  observeInteractionDecisionEvents(ctx: Context, req: ConversationRef, observer: Observer<InteractionDecisionEvent[]>): Promise<Subscription>;\n  observeInteractions(ctx:' },
  ] },
  { file: 'src/internal/service/business/view.ts', changes: [
    { before: '  activities: M.ExecutionActivity[];', after: '  activities: M.ExecutionActivity[]; interactionDecisionEvents: M.InteractionDecisionEvent[];' },
    { before: 'executions: [], activities: [],', after: 'executions: [], activities: [], interactionDecisionEvents: [],' },
  ] },
  { file: 'src/internal/service/business/native-interactions.ts', changes: [
    // Desktop questions delegate time admission to Gateway. Keep explicit
    // expiry metadata and all identity/lifecycle/version/validity fences.
    { before: "if (native.expiresAt && BigInt(native.expiresAt) <= BigInt(Date.now()))", after: "if (i.kind === 'permission' && native.expiresAt && BigInt(native.expiresAt) <= BigInt(Date.now()))" },
    { before: 'export function nativeInteractions(rows:', after: helpers + '\nexport function nativeInteractions(rows:' },
    { before: 'title, revision,\n        agentId, ownerConversationId:', after: 'title, revision,\n        ...(resolutionMetadata(persisted?.p,resolution?.value,state.state)?{resolution:resolutionMetadata(persisted?.p,resolution?.value,state.state)}:{}),\n        ...(request.kind===\'permission\'&&!conflictingAgent&&!conflictingKind?{displayDetails:interactionDisplayDetails(request.props,scope,owner,turnId,request.id)}:{}),\n        agentId, ownerConversationId:' },
    { before: "revision: e.row.version, unavailableReason: 'DETAIL_NOT_SYNCHRONIZED'", after: "revision: e.row.version, ...(resolutionMetadata(p,undefined,state.state)?{resolution:resolutionMetadata(p,undefined,state.state)}:{}), unavailableReason: 'DETAIL_NOT_SYNCHRONIZED'" },
  ] },
  { file: 'src/internal/service/business/native-projection.ts', changes: [
    { before: "import { nativeInteractions } from './native-interactions';", after: "import { nativeInteractions, nativeInteractionDecisionEvents } from './native-interactions';" },
    { before: '    view.interactions = nativeInteractions(rows, scope).map(x => x.interaction);', after: '    view.interactions = nativeInteractions(rows, scope).map(x => x.interaction);\n    view.interactionDecisionEvents = nativeInteractionDecisionEvents(rows, scope);' },
  ] },
  { file: 'src/manager/conversation-manager.ts', changes: [
    { before: '  refreshPendingInteractions(ctx:', after: "  listInteractionDecisionEvents(ctx:M.Context,req:M.ConversationRef){ref(req);return this.service.query(ctx,req,v=>v.interactionDecisionEvents.filter(event=>event.conversationId===req.conversationId));}\n  observeInteractionDecisionEvents(ctx:M.Context,req:M.ConversationRef,observer:M.Observer<M.InteractionDecisionEvent[]>){ref(req);return this.service.observe(ctx,req,v=>v.interactionDecisionEvents.filter(event=>event.conversationId===req.conversationId),observer);}\n  refreshPendingInteractions(ctx:" },
  ] },
  { file: 'src/index.ts', changes: [
    { before: 'export type { MutationOptions,', after: "export type { InteractionResolutionMetadata, InteractionDecisionEvent } from './model/business';\nexport type { MutationOptions," },
  ] },
];
