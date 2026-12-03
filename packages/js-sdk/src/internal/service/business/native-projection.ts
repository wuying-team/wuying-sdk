import { executionRevision } from './executions';
import { messagePresentation, timing } from './message-presentation';
import { hubActivities } from './hub-activity';
import type * as M from '../../../model/business';
import type { ReplicaRow, Scope } from './ports';
import { emptyView, type ProjectionRecipe } from './view';
import { BusinessError, canonical, int64 } from './common';
import { sha256Hex } from '../../integrate/agentim/message/canonical';
import { nativeInteractions } from './native-interactions';
import { messageBlocks } from './message-blocks';
export const no = { supported: false, reasonCode: 'AG_CONTRACT_PENDING' };
const yes = { supported: true };
export function decimal(value: unknown): string {
  if (typeof value === 'number') { if (!Number.isSafeInteger(value) || value < 0) throw new BusinessError('PROTOCOL_ERROR', 'Unsafe source integer'); return String(value); }
  return int64(value);
}
export function object(value: unknown): Record<string, any> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BusinessError('PROTOCOL_ERROR', 'Expected source object');
  return value as Record<string, any>;
}
/** Match AG's ModelSelectionID so a model can be selected without losing its provider. */
function modelSelectionId(provider: unknown, modelId: string): string {
  const owner = typeof provider === 'string' ? provider.trim() : '';
  const id = modelId.trim();
  return !owner || !id || id.split('/', 1)[0] === owner && id.includes('/') ? id : owner + '/' + id;
}
function blocks(value: unknown): M.Block[] {
  return messageBlocks(value);
}
function projectionObject(value:unknown):Record<string,unknown>|undefined {
  let data=value;
  if(typeof data==='string')try{data=JSON.parse(data);}catch{return;}
  return data&&typeof data==='object'&&!Array.isArray(data)?data as Record<string,unknown>:undefined;
}
const itemTypes = new Set(['text_delta','text_final','turn_item','user_message','reasoning','interaction_card','error','interjection']);
const projected = new Set(['conversation','conversation_member','conversation_message','permission','turn',...itemTypes]);
/** Validate before the durable ACK. Unknown classes remain raw and are not projected. */
export function nativePayload(wire: Record<string, any>): Record<string, any> | undefined {
  if (wire.Source === 'hub' && wire.DataType === 'hub_frame') {
    const frame = object(JSON.parse(wire.Payload));
    // Hub archives every frame, including internal and provider-specific ones.
    // Their shape cannot be used to reject the durable outbox ACK.
    return frame;
  }
  if (wire.Source !== 'store' || !projected.has(wire.DataType)) return;
  const p = object(JSON.parse(wire.Payload));
  // Product conversation_message snapshots are upserts without an op field.
  if (wire.DataType === 'conversation_message' && p.op === undefined) p.op = 'upsert';
  if (!['upsert','delete'].includes(p.op)) throw new BusinessError('PROTOCOL_ERROR', 'Unknown source operation');
  if (p.op === 'delete') { if (typeof p.conversation_id !== 'string' || !p.conversation_id) throw new BusinessError('PROTOCOL_ERROR', 'Missing tombstone identity'); return p; }
  const keys = wire.DataType === 'conversation_message' ? ['conversation_id','id','member_id'] : wire.DataType === 'conversation_member' ? ['conversation_id','member_id'] : wire.DataType === 'permission' ? ['conversation_id','permission_id'] : wire.DataType === 'conversation' ? ['conversation_id'] : wire.DataType === 'turn' ? ['conversation_id','turn_id'] : ['conversation_id','turn_id','msg_id'];
  for (const key of keys) if (typeof p[key] !== 'string' || !p[key]) throw new BusinessError('PROTOCOL_ERROR', 'Missing source identity');
  for (const key of ['deleted_at','removed_at','created_at','updated_at','last_activity_at','position','revision','message_sequence','group_config_revision']) if (p[key] != null) decimal(p[key]);
  if (wire.DataType === 'conversation_message') { decimal(p.message_sequence); decimal(p.revision); decimal(p.created_at); blocks(p.summary_output_json); }
  if (itemTypes.has(wire.DataType)) { decimal(p.position); if (['text_delta','text_final','turn_item','user_message'].includes(wire.DataType)) blocks(p.data_json); }
  return p;
}
export function nativeEntityKey(wire: Record<string, any>): string {
  // Hub outbox IDs are scoped by conversation, not globally unique across
  // every group owned by the user. Preserve that source identity in the key.
  if (wire.Source === 'hub' && wire.DataType === 'hub_frame') return JSON.stringify([
    'hub','hub_frame',wire.RootConversationID ?? '',wire.EntityKey ?? '',decimal(wire.ID),
  ]);
  const type = itemTypes.has(wire.DataType) ? 'turn_item' : wire.DataType;
  return JSON.stringify([wire.Source,type,wire.EntityKey]);
}
export class NativeProjection implements ProjectionRecipe {
  decode(rows: readonly ReplicaRow[], scope: Scope) {
    const view = emptyView(), runtimeId = scope.runtimeId;
    const stored = rows.filter(r => !r.deleted);
    const decoded = stored.filter(r => r.table === 'native_outbox').flatMap(row => { const wire = object(row.data), p = nativePayload(wire); return p ? [{ row, wire, p }] : []; });
    const deleted = new Set(decoded.filter(x => x.wire.DataType === 'conversation' && (x.p.op === 'delete' || decimal(x.p.deleted_at ?? 0) !== '0')).map(x => x.p.conversation_id));
    // Member tombstones are read-only roster history. Other deleted entities
    // stay hidden, and a deleted conversation still hides its complete subtree.
    const raw = decoded.filter(x => (x.p.op !== 'delete' || x.wire.DataType === 'conversation_member' && typeof x.p.member_id === 'string' && !!x.p.member_id) && ![x.p.conversation_id,x.p.root_conversation_id,x.p.source_conversation_id,x.p.presentation_conversation_id,x.wire.RootConversationID].some(id => deleted.has(id)));
    // 一次投影只建立临时关联索引；保持原数组先后顺序和 find 的首条匹配语义。
    // 索引不落盘、不截断历史，也不跨 Runtime/授权代际复用。
    type Entry = typeof raw[number];
    const identity = (...parts: unknown[]) => JSON.stringify(parts);
    const first = (map: Map<string, Entry>, key: string, value: Entry) => { if (!map.has(key)) map.set(key, value); };
    const append = (map: Map<string, Entry[]>, key: string, value: Entry) => {
      const values = map.get(key); if (values) values.push(value); else map.set(key, [value]);
    };
    const conversationsById = new Map<string, Entry>(), membersByRoot = new Map<string, Entry>();
    const messagesByIdentity = new Map<string, Entry>();
    const messagesByTurn = new Map<string, Entry[]>(), itemsByTurn = new Map<string, Entry[]>();
    const storeItemsByTurn = new Map<string, Entry[]>(), storeMessagesByRun = new Map<string, Entry[]>();
    const itemsByIdentity = new Map<string, Entry>();
    for (const entry of raw) {
      const {wire, p} = entry, turn = identity(p.conversation_id, p.turn_id);
      if (wire.DataType === 'conversation') first(conversationsById, p.conversation_id, entry);
      if (wire.DataType === 'conversation_member') first(membersByRoot, identity(p.root_conversation_id, p.member_id), entry);
      if (wire.DataType === 'conversation_message') {
        first(messagesByIdentity, identity(p.conversation_id, p.id), entry);
        append(messagesByTurn, turn, entry);
      }
      if (itemTypes.has(wire.DataType)) {
        append(itemsByTurn, turn, entry); first(itemsByIdentity, identity(p.conversation_id, p.turn_id, p.msg_id), entry);
        if (wire.Source === 'store') append(storeItemsByTurn, turn, entry);
      }
    }
    // Hub 的归属判断还要看到 Store 删除事实，故此索引来自 decoded 而不是 raw。
    for (const entry of decoded) if (entry.wire.Source === 'store' && entry.wire.DataType === 'conversation_message') {
      const p = entry.p; append(storeMessagesByRun, identity(p.conversation_id, p.source_conversation_id, p.turn_id), entry);
    }
    const runtimeAgents = stored.find(r => r.table === 'runtime_agent_catalog' && r.key === runtimeId);
    const relayCatalog = stored.find(r => r.table === 'agent_catalog' && r.key === runtimeId);
    for (const row of stored) {
      // Gateway's product directory owns membership and the selected primary.
      // RuntimeData is the wider inventory (including hooks and child instances).
      if (row === relayCatalog || (!relayCatalog && row === runtimeAgents)) {
        const agents = row.data.agents;
        if (!Array.isArray(agents)) throw new BusinessError('PROTOCOL_ERROR', 'Invalid Agent catalog');
        for (const a of agents) {
          if(typeof a.envType==='string'&&a.envType!==''&&a.envType!=='local'&&typeof a.envId==='string'&&a.envId!==runtimeId)continue;
          const fromRuntime = row === runtimeAgents;
          const agentId = fromRuntime ? a.agentInstanceId : a.id;
          if (typeof agentId !== 'string' || !agentId) throw new BusinessError('PROTOCOL_ERROR', 'Invalid Agent identity');
          const inventory = !fromRuntime && Array.isArray(runtimeAgents?.data.agents)
            ? runtimeAgents.data.agents.find((entry: any) => entry?.agentInstanceId === agentId) : undefined;
          const primary = !fromRuntime && a.routing?.role === 'primary';
          const adapter = a.type ?? a.adapterType ?? inventory?.adapterType;
          const subAgent = a.subAgentId ?? inventory?.subAgentId;
          const bizType = a.bizType ?? inventory?.bizType;
          const knownMember = adapter === 'acp' || !!subAgent;
          const enabledMember = a.enabled === true && (fromRuntime ? a.probeStatus === 'available' : a.available === true);
          if (adapter !== 'gateway' && adapter !== 'hook' && (knownMember || primary)) {
            const editable = adapter === 'acp' ? yes : { supported: false, reasonCode: 'PROFILE_OWNS_CONFIGURATION' };
            view.memberCandidates.push({ runtimeId, agentId,
              add: knownMember && enabledMember ? yes : { supported: false, reasonCode: knownMember ? 'AGENT_UNAVAILABLE' : 'COORDINATOR_ONLY' },
              multipleIdentities: adapter === 'acp' ? yes : { supported: false, reasonCode: 'SINGLE_PROFILE_IDENTITY' },
              configurable: { displayName: editable, model: editable, responsibility: editable } });
          }
          if (adapter === 'gateway' || adapter === 'hook' || subAgent || (bizType === 'builtin' && !primary)) continue;
          // Without a product directory we cannot choose among primary carriers.
          // Expose only explicit top-level ACP products in that degraded fallback.
          if (fromRuntime && (adapter !== 'acp' || bizType !== 'standard')) continue;
          const probeStatus = typeof a.probeStatus === 'string' ? a.probeStatus : typeof inventory?.probeStatus === 'string' ? inventory.probeStatus : undefined;
          const available = (fromRuntime ? probeStatus === 'available' : a.available === true) && (!probeStatus || probeStatus === 'available');
          const group = primary && a.enabled === true && available ? yes : { supported: false, reasonCode: 'GROUP_COORDINATOR_UNAVAILABLE' };
          view.agents.push({ runtimeId, agentId, presentation: { ...(typeof (a.productId ?? a.slug ?? inventory?.slug)==='string' && (a.productId ?? a.slug ?? inventory?.slug)?{productId:a.productId ?? a.slug ?? inventory?.slug}:{}),instanceLabel:String(a.name || agentId), source:'instance' }, name: String(a.displayName || a.name || agentId), enabled: a.enabled === true,
            category: primary ? 'primary' : 'agent', probeStatus,
            availability: available ? 'available' : probeStatus === 'unknown' || (!probeStatus && a.available === undefined) ? 'unknown' : 'unavailable',
            revision: runtimeAgents && BigInt(runtimeAgents.version) > BigInt(row.version) ? runtimeAgents.version : row.version,
            capabilities: { group, modelConfig: no, cancel: yes } });
        }
      }
      if (row.table === 'runtime_model_catalog' && row.key === runtimeId) {
        view.modelCatalogReady = true;
        const models = row.data.models;
        if (!Array.isArray(models)) throw new BusinessError('PROTOCOL_ERROR', 'Invalid Model catalog');
        const seen = new Set<string>();
        for (const model of models) {
          if (typeof model.agentId !== 'string' || !model.agentId || typeof model.modelId !== 'string' || !model.modelId) throw new BusinessError('PROTOCOL_ERROR', 'Invalid Model identity');
          const modelId = modelSelectionId(model.provider, model.modelId);
          const key = JSON.stringify([model.agentId, modelId]);
          if (seen.has(key)) continue;
          seen.add(key);
          view.models.push({ runtimeId, agentId: model.agentId, modelId, name: typeof model.name === 'string' && model.name ? model.name : modelId, available: model.enabled === true, revision: row.version, ...(typeof model.provider === 'string' && model.provider ? { providerName: model.provider } : {}), ...(typeof model.isPrimary === 'boolean' ? { isDefault: model.isPrimary } : {}) });
        }
      }
    }
    for (const { row, wire, p } of raw) {
      const conversationId = String(p.root_conversation_id || wire.RootConversationID || p.conversation_id || '');
      if (wire.DataType === 'conversation' && ['primary', 'group'].includes(p.conversation_role) && decimal(p.deleted_at ?? 0) === '0') {
        view.conversations.push({ runtimeId, conversationId: String(p.conversation_id), name: String(p.name || ''), mode: p.conversation_role === 'group' ? 'group' : 'single', agentId: p.agent_id || undefined, revision: row.version, executionState: 'unknown', availability: 'unknown', archived: archivedConversation(p), pinned: p.pinned === 1 || p.pinned === '1', lastActivityAt: decimal(p.last_activity_at ?? p.updated_at ?? 0), header: conversationHeader(p), presentation: conversationPresentation(p, view.agents), capabilities: { send: yes, configure: no, members: p.conversation_role === 'group' ? yes : no } });
        const desired: M.Config = {};
        if (typeof p.model === 'string' && p.model) desired.modelId = p.model;
        if (['ask','approve-for-me','full-access'].includes(p.permission_preset)) desired.permissionPreset = p.permission_preset;
        // The conversation row is AG's persisted desired state. It does not
        // prove that the provider has applied these options.
        const singleVersion = 'cfg:' + sha256Hex(new TextEncoder().encode(String(p.model || '') + '\0' + String(p.permission_preset || '')));
        view.configs.push({ runtimeId, conversationId: String(p.conversation_id), desired, revision: row.version,
          writeVersion: p.conversation_role === 'group' ? p.group_config_revision == null ? undefined : decimal(p.group_config_revision) : singleVersion, application: 'unknown' });
        // The public CAS endpoint persists desired configuration. Voice models
        // remain ticket-bound; do not advertise general editing for them.
        view.conversations[view.conversations.length - 1].capabilities.configure =
          p.conversation_kind !== 'voice_call' && !!view.configs[view.configs.length - 1].writeVersion ? yes : no;
      }
      if (wire.DataType === 'conversation_member') {
        const actor: M.Actor = p.agent_identity_id ? { kind: 'agent', runtimeId, agentId: String(p.agent_identity_id) } : { kind: 'unresolved' };
        const root = conversationsById.get(conversationId)?.p;
        const writeVersion = root?.group_config_revision == null ? undefined : decimal(root.group_config_revision);
        view.members.push({ runtimeId, conversationId, memberId: String(p.member_id), actor, displayName: String(p.identity_name || p.member_id), role: ['coordinator','primary_receiver'].includes(p.role) ? 'coordinator' : 'participant', status: p.op === 'delete' || p.status === 'removed' || decimal(p.removed_at ?? 0) !== '0' ? 'removed' : ['active','muted','suspended'].includes(p.status) ? p.status : 'active', modelId: typeof p.model === 'string' && p.model ? p.model : undefined, revision: row.version, writeVersion,
          configuration: memberConfiguration(p, view.memberCandidates),
          capabilities: memberCapabilities(p, view.memberCandidates) });
      }
      if (wire.DataType === 'conversation_message' && decimal(p.deleted_at ?? 0) === '0') {
        const member = membersByRoot.get(identity(p.conversation_id, p.member_id))?.p;
        const actor: M.Actor = member?.agent_identity_id ? { kind: 'agent', runtimeId, agentId: String(member.agent_identity_id) } : p.member_id === '__system__' ? { kind: 'system' } : { kind: 'unresolved' };
        view.messages.push({ runtimeId, conversationId: String(p.conversation_id), messageId: String(p.id), turnId: p.turn_id || undefined, sender: { actor, memberId: p.member_id, displayName: p.member_id === '__user__' ? '用户' : member?.identity_name || 'Agent' }, blocks: blocks(p.summary_output_json), state: ({ running: 'streaming', pending: 'pending', folded: 'folded', completed: 'completed', failed: 'failed', interrupted: 'interrupted', cancelled: 'cancelled' } as const)[p.execution_status as 'running'] ?? 'unknown', position: decimal(p.message_sequence), createdAt: decimal(p.created_at), revision: decimal(p.revision),...((BigInt(p.display_started_at||0)>0n||BigInt(p.display_ended_at||0)>0n)?{timing:timing({...(BigInt(p.display_started_at||0)>0n?{startedAt:p.display_started_at}:{}),...(BigInt(p.display_ended_at||0)>0n?{finishedAt:p.display_ended_at}:{})})}:{}) });
      }
      if (wire.DataType === 'turn') {
        view.turns.push({ runtimeId, conversationId, turnId: String(p.turn_id), messageIds: (messagesByTurn.get(identity(conversationId, p.turn_id)) ?? []).map(x => String(x.p.id)), state: p.status === 'error' ? 'failed' : ['active', 'completed', 'cancelled', 'failed', 'interrupted'].includes(p.status) ? p.status : 'unknown', revision: row.version });
      }
    }
    // A group root owns policy, while its coordinator member owns the model
    // default used by the execution child. Do not invent a root model column.
    for (const config of view.configs) {
      const conversation = view.conversations.find(c => c.conversationId === config.conversationId);
      if (conversation?.mode !== 'group') continue;
      const coordinator = view.members.find(m => m.conversationId === config.conversationId && m.role === 'coordinator' && m.status !== 'removed');
      if (coordinator?.modelId) config.desired.modelId = coordinator.modelId;
    }
    // Product bubble spans are authoritative; never expose all child execution items in the group.
    for (const message of view.messages) {
      const m = messagesByIdentity.get(identity(message.conversationId, message.messageId))!.p;
      const candidates = (itemsByTurn.get(identity(m.source_conversation_id, m.turn_id)) ?? []);
      const start = itemsByIdentity.get(identity(m.source_conversation_id, m.turn_id, m.start_item_id)), end = itemsByIdentity.get(identity(m.source_conversation_id, m.turn_id, m.end_item_id));
      if (!start || !end) continue;
      const firstPosition=BigInt(decimal(start.p.position)),lastPosition=BigInt(decimal(end.p.position));
      if(firstPosition>lastPosition)continue;
      const summary=projectionObject(m.summary_output_json);
      // Some Gateway summaries contain only text. The original canonical user
      // span still owns attachment references; an explicit summary declaration
      // or any redaction must never be overwritten by another projection.
      const recoverUserAttachments=m.member_id==='__user__'&&
        [m.source_conversation_id,m.turn_id,m.start_item_id,m.end_item_id].every(value=>typeof value==='string'&&value!=='')&&
        !!summary&&summary.contentRedacted!==true&&!Object.prototype.hasOwnProperty.call(summary,'inputParts');
      const recovered=new Map<string,Extract<M.Block,{kind:'attachment'}>>();
      const canonicalParts:{position:bigint;parts:unknown[]}[]=[];
      let conflictingOrRedacted=false;
      for (const x of candidates) {
        const position = decimal(x.p.position);
        if (BigInt(position) < firstPosition || BigInt(position) > lastPosition) continue;
        if (!['assistant_message','user_message'].includes(x.p.kind)) continue;
        view.items.push({ runtimeId, conversationId: message.conversationId, itemId: String(x.p.msg_id), turnId: String(x.p.turn_id), messageId: message.messageId, position, revision: x.row.version, blocks: blocks(x.p.data_json), state: x.p.status === 'completed' ? 'completed' : x.p.status === 'streaming' ? 'streaming' : 'unknown' });
        if(!recoverUserAttachments||x.p.kind!=='user_message')continue;
        const data=projectionObject(x.p.data_json);
        if(!data||data.contentRedacted===true){conflictingOrRedacted=true;continue;}
        if(!Array.isArray(data.inputParts))continue;
        canonicalParts.push({position:BigInt(position),parts:data.inputParts});
      }
      // Arrival/key order is not the native execution order. Keep the existing
      // Item projection untouched, ordering only these derived references.
      canonicalParts.sort((a,b)=>a.position<b.position?-1:a.position>b.position?1:0);
      for(const source of canonicalParts)for(const part of source.parts){
          if(!part||typeof part!=='object'||Array.isArray(part)||!('type' in part)||part.type!=='attachment')continue;
          // Decode separately so duplicate IDs with conflicting metadata cannot
          // be hidden by the ordinary per-item Block decoder's deduplication.
          for(const block of blocks({inputParts:[part]}))if(block.kind==='attachment'){
            const previous=recovered.get(block.attachmentId);
            if(previous&&canonical(previous)!==canonical(block))conflictingOrRedacted=true;
            else if(!previous)recovered.set(block.attachmentId,block);
          }
      }
      if(recoverUserAttachments&&!conflictingOrRedacted)message.blocks.push(...recovered.values());
    }
    for (const message of view.messages) {
      const m=messagesByIdentity.get(identity(message.conversationId,message.messageId))?.p;
      if(!m?.turn_id || !m.source_conversation_id)continue;
      const source=(itemsByTurn.get(identity(m.source_conversation_id,m.turn_id)) ?? []);
      const start=itemsByIdentity.get(identity(m.source_conversation_id,m.turn_id,m.start_item_id)),end=itemsByIdentity.get(identity(m.source_conversation_id,m.turn_id,m.end_item_id));if(!start||!end)continue;
      const items=source.filter(x=>['assistant_message','reasoning','tool_call','error','user_message'].includes(x.p.kind)||(x.p.kind==='interjection'&&(x.p.status==='pending'||(()=>{try{return JSON.parse(x.p.data_json).group_visible===true;}catch{return false;}})()))).filter(x=>BigInt(x.p.position)>=BigInt(start.p.position)&&BigInt(x.p.position)<=BigInt(end.p.position)).map(x=>({id:x.p.msg_id,conversationId:x.p.conversation_id,turnId:x.p.turn_id,position:x.p.position,kind:x.p.kind,status:x.p.status,visibility:'customer_visible',data:x.p.data_json,updatedAt:x.p.updated_at}));
      view.presentations.push(messagePresentation({message,detail:{conversationId:m.source_conversation_id,messageId:message.messageId,turnId:m.turn_id,items},authoritative:false,redacted:(()=>{try{return JSON.parse(m.summary_output_json).contentRedacted===true;}catch{return false;}})()}));
    }
    for(const {wire,p,row} of raw){
      if(wire.Source!=='store'||wire.DataType!=='turn'||p.status!=='active')continue;
      const root=String(p.root_conversation_id||wire.RootConversationID||p.conversation_id);
      const members=view.messages.filter(m=>m.conversationId===root&&m.turnId===p.turn_id&&m.sender.memberId&&m.sender.memberId!=='__user__').map(m=>m.sender.memberId!);
      const memberIds=[...new Set(members)],member=memberIds.length===1?view.members.find(m=>m.conversationId===root&&m.memberId===memberIds[0]):undefined;
      const owner=conversationsById.get(p.conversation_id)?.p;
      const cancellable=root===p.conversation_id||member&&owner?.conversation_role==='child';
      view.executions.push({runtimeId,conversationId:root,executionId:canonical([p.conversation_id,p.turn_id]),ownerConversationId:String(p.conversation_id),turnId:String(p.turn_id),...(member?{memberId:member.memberId}:{}),role:member?.role??(root===p.conversation_id?'single':'unknown'),state:'active',cancel:cancellable?yes:{supported:false,reasonCode:'EXECUTION_ROLE_UNKNOWN'},revision:executionRevision(String(p.conversation_id),String(p.turn_id),member?.role??(root===p.conversation_id?'single':'unknown'))});
    }
    // Hub text is a provisional view. The AG conversation_message row owns the
    // final bubble and replaces it once its authoritative text is available.
    const groups = new Map<string, typeof raw>();
    for (const entry of raw) {
      // Single/root conversations may omit the presentation ID. Only use the
      // delivery's root when it equals the source conversation; never guess a
      // child-to-group mapping. Normalize a copy, preserving the archived frame.
      const p = entry.p;
      const singleRoot = (p.presentation_conversation_id === undefined || p.presentation_conversation_id === '') &&
        typeof p.conversation_id === 'string' && p.conversation_id !== '' && entry.wire.RootConversationID === p.conversation_id;
      const x = singleRoot ? { ...entry, p: { ...p, presentation_conversation_id: p.conversation_id } } : entry;
      if (x.wire.Source !== 'hub' || x.wire.DataType !== 'hub_frame' || x.p.visibility !== 'public' ||
          !['TEXT_MESSAGE_START','TEXT_MESSAGE_CONTENT','TEXT_MESSAGE_END'].includes(x.p.frame_type) || x.p.body?.role === 'user' ||
          !['conversation_id','presentation_conversation_id','run_id','message_id'].every(key => typeof x.p[key] === 'string' && x.p[key]) ||
          !x.p.body || typeof x.p.body !== 'object' || Array.isArray(x.p.body) || x.p.body.type !== x.p.frame_type ||
          (x.p.body.messageId !== undefined && x.p.body.messageId !== x.p.message_id) ||
          (x.p.frame_type === 'TEXT_MESSAGE_CONTENT' && typeof x.p.body.delta !== 'string')) continue;
      try { decimal(x.p.sequence); decimal(x.p.timestamp); } catch { continue; }
      const key = JSON.stringify([x.p.presentation_conversation_id,x.p.conversation_id,x.p.run_id,x.p.message_id]);
      const group = groups.get(key) ?? []; group.push(x); groups.set(key, group);
    }
    for (const archived of groups.values()) {
      // Outbox IDs identify deliveries; Hub sequence identifies the source event.
      // Replays with a new outbox ID must not append the same delta again.
      const events = new Map<string, typeof archived[number]>();
      let conflict = false;
      for (const event of archived) {
        const sequence = decimal(event.p.sequence), previous = events.get(sequence);
        if (previous && canonical(previous.p) !== canonical(event.p)) { conflict = true; break; }
        if (!previous || BigInt(event.row.version) > BigInt(previous.row.version)) events.set(sequence, event);
      }
      // Keep contradictory archives for diagnosis, but never guess visible text.
      if (conflict) continue;
      const group = [...events.values()];
      group.sort((a,b) => BigInt(decimal(a.p.sequence)) < BigInt(decimal(b.p.sequence)) ? -1 : BigInt(decimal(a.p.sequence)) > BigInt(decimal(b.p.sequence)) ? 1 : 0);
      const start = group.find(x => x.p.frame_type === 'TEXT_MESSAGE_START' && x.p.body.role === 'assistant');
      if (!start) continue;
      const { conversation_id: child, presentation_conversation_id: root, run_id: turnId, message_id: nativeMessageId } = start.p;
      let text = '';
      for (const x of group) if (x.p.frame_type === 'TEXT_MESSAGE_CONTENT') text = x.p.body.replace === true ? x.p.body.delta : text + x.p.body.delta;
      if (!text) continue;
      // AG's normalized Hub IDs already include msg_; legacy frames may omit it.
      const itemId = child + ':' + (nativeMessageId.startsWith('msg_') ? nativeMessageId : 'msg_' + nativeMessageId);
      const sourceItems = (storeItemsByTurn.get(identity(child, turnId)) ?? []);
      const position = sourceItems.find(x => x.p.msg_id === itemId)?.p.position;
      const candidates = (storeMessagesByRun.get(identity(root, child, turnId)) ?? []);
      const owners = candidates.filter(x =>
        (x.p.start_item_id === itemId || x.p.end_item_id === itemId || (() => {
          if (position == null) return false;
          const first = sourceItems.find(i => i.p.msg_id === x.p.start_item_id)?.p.position;
          const last = sourceItems.find(i => i.p.msg_id === x.p.end_item_id)?.p.position;
          return first != null && last != null && BigInt(decimal(position)) >= BigInt(decimal(first)) && BigInt(decimal(position)) <= BigInt(decimal(last));
        })()));
      // AG can publish the product bubble as pending before its Item span is
      // known. A single empty pending assistant bubble for this same run is a
      // safe provisional owner; render Hub text there instead of leaving its
      // existing placeholder blank until the final Store projection arrives.
      const pending = !owners.length ? candidates.filter(x =>
        ['pending','running'].includes(x.p.execution_status) && !x.p.start_item_id && !x.p.end_item_id &&
        x.p.member_id !== '__user__' && !blocks(x.p.summary_output_json).length &&
        x.p.op !== 'delete' && decimal(x.p.deleted_at ?? 0) === '0') : [];
      const pendingOwner = pending.length === 1 ? pending[0] : undefined;
      // Other partial Store spans are ambiguous: do not create a duplicate.
      if (!owners.length && !pendingOwner && candidates.some(x => position == null ||
        !sourceItems.some(i => i.p.msg_id === x.p.start_item_id) ||
        !sourceItems.some(i => i.p.msg_id === x.p.end_item_id))) continue;
      // Store owns the bubble, including empty/removed/failed results. Never
      // resurrect archived Hub content or split an earlier item into a second bubble.
      if (owners.some(x => x.p.op === 'delete' || decimal(x.p.deleted_at ?? 0) !== '0')) continue;
      const final = owners[0] ?? pendingOwner;
      if (owners.length > 1) continue;
      const complete = group.some(x => x.p.frame_type === 'TEXT_MESSAGE_END');
      const revision = group.reduce((max,x) => BigInt(max) > BigInt(x.row.version) ? max : x.row.version, '0');
      if (final) {
        if (blocks(final.p.summary_output_json).length || ['completed','failed','cancelled','interrupted','folded'].includes(final.p.execution_status)) continue;
        // Store still owns the bubble and its execution state. A reasoning
        // prefix contains no visible reply; allow its trailing public text to
        // stream, but only after the entire Store span proves that ownership.
        if (!pendingOwner && final.p.end_item_id !== itemId) continue;
        if (!pendingOwner && final.p.start_item_id && final.p.start_item_id !== itemId) {
          const first = sourceItems.find(i => i.p.msg_id === final.p.start_item_id)?.p.position;
          if (first == null || position == null) continue;
          const begin = BigInt(decimal(first)), end = BigInt(decimal(position));
          const span = sourceItems.filter(i => i.p.position != null && BigInt(decimal(i.p.position)) >= begin && BigInt(decimal(i.p.position)) <= end);
          const positions = new Set(span.map(i => decimal(i.p.position)));
          if (end < begin || BigInt(positions.size) !== end - begin + 1n || span.length !== positions.size ||
              span.some(i => i.p.op === 'delete' || decimal(i.p.deleted_at ?? 0) !== '0' ||
                (i.p.msg_id === itemId ? i.p.kind !== 'assistant_message' : i.p.kind !== 'reasoning'))) continue;
        }
        const message = view.messages.find(x => x.conversationId === root && x.messageId === final.p.id);
        // Hub outbox IDs and Store message revisions are independent counters.
        // Preserve the canonical revision so the final Store snapshot is not
        // rejected as older than a provisional preview by downstream consumers.
        if (message) message.blocks = [{ kind: 'text', text }];
        continue;
      }
      const messageId = 'live:' + child + ':' + turnId + ':' + nativeMessageId;
      view.messages.push({ runtimeId, conversationId: root, messageId, turnId, sender: { actor: start.p.agent_id ? { kind: 'agent', runtimeId, agentId: start.p.agent_id } : { kind: 'unresolved' }, displayName: 'Agent' }, blocks: [{ kind: 'text', text }], state: complete ? 'completed' : 'streaming', position: decimal(start.p.sequence), createdAt: decimal(start.p.timestamp), revision });
      view.items.push({ runtimeId, conversationId: root, messageId, turnId, itemId, blocks: [{ kind: 'text', text }], state: complete ? 'completed' : 'streaming', position: decimal(start.p.sequence), revision });
    }
    view.interactionProjectionReady = true;
    view.interactions = nativeInteractions(rows, scope).map(x => x.interaction);
    view.activities = hubActivities(rows, scope, deleted);
    return view;
  }
}

function conversationHeader(p: Record<string, any>): M.ConversationHeaderMetadata {
  let extra: Record<string, any> = {}; try { extra = typeof p.extra === 'string' ? JSON.parse(p.extra) : p.extra ?? {}; } catch { /* Missing metadata stays unavailable. */ }
  const path = typeof p.directory === 'string' && p.directory.trim() ? p.directory : typeof extra?.remoteWorkspace?.displayPath === 'string' && extra.remoteWorkspace.displayPath.trim() ? extra.remoteWorkspace.displayPath : typeof extra?.workspace === 'string' && extra.workspace.trim() ? extra.workspace : undefined;
  return { ...(path ? { workspace: { displayPath: path, copyPath: path, platform: 'unknown' as const } } : {}),
    actions: { pin: yes, rename: yes, archive: p.conversation_kind === 'cron' || p.origin_type === 'cron' ? { supported: false, reasonCode: 'SCHEDULED_CONVERSATION' } : yes,
      copyWorkspace: path ? yes : { supported: false, reasonCode: 'WORKSPACE_UNAVAILABLE' } } };
}
function memberConfiguration(p: Record<string, any>, candidates: M.MemberCandidate[]): M.MemberConfigurationView {
  let card: Record<string, any> = {}; try { card = typeof p.agent_card === 'string' ? JSON.parse(p.agent_card) : p.agent_card ?? {}; } catch { /* Unknown application is not success. */ }
  const description = typeof card?.description === 'string' && card.description.trim() ? card.description : undefined;
  const responsibility: M.ResponsibilityPatch = description ? { mode: 'override', text: description } : { mode: 'inherit' };
  const profile = p.role !== 'coordinator' && candidates.find(c => c.agentId === p.agent_identity_id)?.configurable.responsibility.reasonCode === 'PROFILE_OWNS_CONFIGURATION';
  return { responsibility: description ? { source: 'group', text: description } : { source: profile ? 'profile' : 'none' },
    desired: { ...(typeof p.model === 'string' && p.model ? { modelId: p.model } : {}), responsibility }, application: 'unknown' };
}
function memberCapabilities(p: Record<string, any>, candidates: M.MemberCandidate[]): NonNullable<M.Member['capabilities']> {
  const candidate = candidates.find(c => c.agentId === p.agent_identity_id);
  const removed = p.op === 'delete' || p.status === 'removed' || String(p.removed_at ?? '0') !== '0';
  const unavailable = { supported: false, reasonCode: removed ? 'MEMBER_REMOVED' : 'CAPABILITY_NOT_SYNCHRONIZED' };
  const coordinator = p.role === 'coordinator';
  return { editName: removed ? unavailable : coordinator ? { supported: false, reasonCode: 'COORDINATOR_IDENTITY' } : candidate?.configurable.displayName ?? unavailable,
    editModel: removed ? unavailable : coordinator ? yes : candidate?.configurable.model ?? unavailable,
    editResponsibility: removed ? unavailable : coordinator ? { supported: false, reasonCode: 'COORDINATOR_IDENTITY' } : candidate?.configurable.responsibility ?? unavailable,
    remove: removed || coordinator ? { supported: false, reasonCode: removed ? 'MEMBER_REMOVED' : 'COORDINATOR_IDENTITY' } : yes };
}

export function conversationPresentation(p:Record<string,any>, agents:M.Agent[]):M.ConversationPresentation {
  let extra:Record<string,any>={};try{extra=typeof p.extra==='string'?JSON.parse(p.extra||'{}'):p.extra||{};}catch{}
  const kind=['standard','cron','voice_call'].includes(p.conversation_kind)?p.conversation_kind:'unknown';
  const productId=agents.find(a=>a.agentId===p.agent_id)?.presentation?.productId;
  return {kind,visibleInSidebar:kind==='standard'&&['primary','group'].includes(p.conversation_role)&&!p.parent_conversation_id&&!['cron','digital_avatar','graph-event','daily-summary'].includes(p.origin_type)&&extra.voiceCallConversation!==true&&!String(p.id??p.conversation_id??'').startsWith('mindinsight-graph-events-')&&!String(p.id??p.conversation_id??'').startsWith('mindinsight-daily-summary-')&&typeof extra.senseTraceId!=='string'&&extra.voiceTaskChild!==true&&extra.voiceTaskChild!==1,
    ...(productId?{productId}:{}),...(typeof p.environment_id==='string'&&p.environment_id?{environmentId:p.environment_id}:{}),...(p.pinned_order!=null?{pinOrder:decimal(p.pinned_order)}:{}),...(p.pinned_at!=null?{pinnedAt:decimal(p.pinned_at)}:{})};
}

function archivedConversation(p:Record<string,any>):boolean {
  let extra:Record<string,any>={};try{extra=typeof p.extra==='string'?JSON.parse(p.extra||'{}'):p.extra||{};}catch{}
  return p.archived===1||p.archived==='1'||p.archived===true||extra.archived===true||extra.archived===1;
}
