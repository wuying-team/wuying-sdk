import type * as M from '../../../model/business';
import type { ReplicaRow, Scope } from './ports';
import { BusinessError, canonical, int64 } from './common';
import { sha256Hex } from '../../integrate/agentim/message/canonical';

type Data = Record<string, any>;
type Option = { optionId: string; label: string; kind?: string; description?: string };
type NativeQuestion = M.Question & { values: Map<string, string> };
export interface NativeInteraction {
  interaction: M.Interaction;
  ownerConversationId: string;
  agentId?: string;
  requestId: string;
  replies: Map<string, string>;
  questions: NativeQuestion[];
  expiresAt?: string;
  askedFingerprint: string;
  ambiguous?: boolean;
}
interface Entry { row: ReplicaRow; wire: Data; p: Data }
const asObject = (v: unknown): Data | undefined => v && typeof v === 'object' && !Array.isArray(v) ? v as Data : undefined;
const string = (v: unknown): string | undefined => typeof v === 'string' && v.trim() ? v.trim() : undefined;
const first = (p: Data | undefined, keys: string[]): string | undefined => keys.map(k => string(p?.[k])).find(Boolean);
function integer(v: unknown): string | undefined {
  try { return int64(typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? String(v) : v); } catch { return; }
}
function parse(v: unknown): Data | undefined {
  try { return asObject(typeof v === 'string' ? JSON.parse(v) : v); } catch { return; }
}
function expiry(p: Data): string | undefined {
  const value = integer(p.expiresAtMs) ?? integer(p.expiresAt);
  if (value) return value;
  if (typeof p.expiresAt === 'string') { const ms = Date.parse(p.expiresAt); if (Number.isSafeInteger(ms) && ms >= 0) return String(ms); }
  return;
}
/** Provider-neutral decision tokens supported by the Gateway permission contract. */
function decision(token: unknown): string | undefined {
  const value = string(token)?.replaceAll('_', '-').toLowerCase();
  if (['allow', 'allow-once', 'allowonce', 'once', 'proceed', 'proceed-once'].includes(value ?? '')) return 'allow-once';
  if (['allow-session', 'allowsession', 'session', 'proceed-session'].includes(value ?? '')) return 'allow-session';
  if (['allow-persistent', 'allowpersistent', 'persistent'].includes(value ?? '')) return 'allow-persistent';
  if (['allow-always', 'allowalways', 'always', 'proceed-always', 'proceed-always-and-save'].includes(value ?? '')) return 'allow-always';
  if (['allow-global', 'allowglobal', 'global', 'proceed-global'].includes(value ?? '')) return 'allow-global';
  if (['deny', 'reject', 'reject-once', 'rejectonce', 'reject-always', 'rejectalways', 'cancel', 'cancelled'].includes(value ?? '')) return 'deny';
  // Host-only decisions require AgentShell authority, which the public SDK has not acquired.
  return;
}
function permissionOptions(props: Data): { options: Option[]; replies: Map<string, string> } {
  const metadata = asObject(props.metadata);
  const request = asObject(metadata?.request) ?? asObject(props.lookup?.request) ?? asObject(props.request);
  const source = metadata?.allowedDecisions ?? request?.availableDecisions ?? metadata?.options ??
    request?.allowedDecisions ?? props.options ?? props.allowedDecisions;
  const options: Option[] = [], replies = new Map<string, string>();
  if (!Array.isArray(source)) return { options, replies };
  for (const raw of source) {
    const item = asObject(raw), id = typeof raw === 'string' ? string(raw) : first(item, ['id', 'optionId', 'value', 'kind']);
    const fromKind = decision(item?.kind), fromId = decision(id);
    if (fromKind && fromId && fromKind !== fromId) continue;
    const reply = fromKind ?? fromId;
    if (!id || !reply || id.startsWith('host:') || replies.has(id)) continue;
    options.push({ optionId: id, label: first(item, ['label', 'name']) ?? id, ...(string(item?.kind) ? { kind: item!.kind } : {}) });
    replies.set(id, reply);
  }
  return { options, replies };
}
function questionList(props: Data): NativeQuestion[] {
  const source = props.questions ?? props.metadata?.questions;
  if (!Array.isArray(source)) return [];
  const questions: NativeQuestion[] = [], questionIds = new Set<string>();
  for (const [index, value] of source.entries()) {
    const p = asObject(value) ?? {}, questionId = first(p, ['id', 'questionId', 'questionID']) ?? `question-${index + 1}`;
    if (questionIds.has(questionId)) return []; // Ambiguous IDs cannot safely bind answers.
    questionIds.add(questionId);
    const options: Option[] = [], values = new Map<string, string>(), answers = new Set<string>();
    for (const option of Array.isArray(p.options) ? p.options : []) {
      const o = asObject(option), answer = typeof option === 'string' ? string(option) : first(o, ['value', 'label', 'text', 'title', 'name', 'id', 'optionId']);
      if (!answer || answers.has(answer)) continue;
      answers.add(answer);
      const base = (typeof option === 'string' ? string(option) : first(o, ['id', 'optionId', 'value'])) ?? answer;
      let optionId = base, suffix = 2;
      while (values.has(optionId)) optionId = `${base}-${suffix++}`;
      const description = first(o, ['description', 'detail']);
      options.push({ optionId, label: first(o, ['label', 'text', 'title', 'name']) ?? answer, ...(description ? { description } : {}) });
      values.set(optionId, answer);
    }
    const textFlag = [p.allowCustom, p.allow_custom, p.custom].find(flag => typeof flag === 'boolean');
    questions.push({ questionId, title: (typeof value === 'string' ? string(value) : first(p, ['question', 'text', 'title', 'label'])) ?? '',
      options, values,
      ...([p.isSecret, p.secret].some(flag => flag === true) ? { isSecret: true } : {}),
      ...(string(p.placeholder) ? { placeholder: string(p.placeholder) } : {}),
      allowText: textFlag === undefined ? true : textFlag,
      maxSelections:1, allowTextWithSelection:false, allowMultiple: p.multiple === true, required: p.required !== false });
  }
  return questions;
}
const outcomes = new Set<M.InteractionOutcome>(['approved', 'denied', 'replied', 'dismissed', 'expired', 'cancelled', 'auto_approved', 'auto_denied']);
function lifecycle(status: unknown, outcome?: unknown): Pick<M.Interaction, 'state' | 'outcome'> {
  const value = string(outcome) ?? string(status);
  if (outcomes.has(value as M.InteractionOutcome)) return { state: value === 'expired' ? 'expired' : 'resolved', outcome: value as M.InteractionOutcome };
  if (value === 'rejected') return { state: 'resolved', outcome: 'denied' };
  return { state: ['pending', 'resolving', 'resolved', 'orphaned'].includes(String(status)) ? status as M.Interaction['state'] : 'unknown' };
}
export function equivalent(a: string, b: string, kind: 'permission' | 'question'): boolean {
  // Gateway uses both provider request IDs and Runtime-normalized perm_/ques_ IDs.
  // This equivalence is only applied within the exact owning conversation and Turn.
  const prefix = kind === 'permission' ? 'perm_' : 'ques_';
  return a === b || (a.startsWith(prefix) ? a.slice(prefix.length) : a) === (b.startsWith(prefix) ? b.slice(prefix.length) : b);
}
/** The public compatibility relation mirrors the native resolver; consumers must not
 * infer prefixes or apply these IDs outside the exact owning request scope. */
function identityAliases(canonicalId: string, requestId: string, kind: 'permission' | 'question'): string[] {
  const prefix=kind==='question'?'ques_':'perm_';
  const paired=canonicalId.startsWith(prefix)?canonicalId.slice(prefix.length):prefix+canonicalId;
  return [...new Set([canonicalId,requestId,paired])].filter(id=>id.length>0&&equivalent(id,canonicalId,kind));
}
function frameRequests(p: Data): { id: string; kind: 'permission' | 'question'; props: Data; status?: string }[] {
  const body = asObject(p.body);
  if (!body || body.type !== p.frame_type) return [];
  if (p.frame_type === 'CUSTOM' && ['agent-gateway.interaction.requested.v1', 'interaction.requested'].includes(body.name)) {
    const value = asObject(body.value), id = first(value, ['requestId', 'requestID', 'id']);
    return value && id ? [{ id, kind: value.kind === 'question' ? 'question' : 'permission', props: value, status: value.status ?? 'pending' }] : [];
  }
  const interrupts = p.frame_type === 'RUN_FINISHED' && body.outcome?.type === 'interrupt' ? body.outcome.interrupts
    : p.frame_type === 'STATE_SNAPSHOT' ? body.snapshot?.pendingInterrupts : undefined;
  if (!Array.isArray(interrupts)) return [];
  return interrupts.flatMap(raw => {
    const interrupt = asObject(raw), metadata = parse(interrupt?.metadata);
    const id = first(metadata, ['id', 'requestId', 'requestID']) ?? string(interrupt?.id);
    const reason = string(interrupt?.reason), kind = reason === 'input_required' || reason === 'question.asked' ? 'question' : reason === 'confirmation' ? 'permission' : undefined;
    return interrupt && id && kind ? [{ id, kind, props: { ...interrupt, ...metadata }, status: 'pending' }] : [];
  });
}
function terminalValue(p: Data): Data | undefined {
  const b = asObject(p.body);
  return p.frame_type === 'CUSTOM' && b?.type === 'CUSTOM' && ['agent-gateway.interaction.resolved.v1', 'interaction.resolved'].includes(b.name) ? asObject(b.value) : undefined;
}
function executionUnavailable(entries: Entry[], root: string, owner: string, turnId: string, agentId: string | undefined, resumableQuestion: boolean): boolean {
  const stored = entries.filter(e => e.wire.Source === 'store');
  if (stored.some(e => e.wire.DataType === 'turn' && e.p.conversation_id === owner && e.p.turn_id === turnId &&
    (e.p.op === 'delete' || (['completed', 'cancelled', 'failed', 'error'].includes(e.p.status) || e.p.status === 'interrupted' && !resumableQuestion)))) return true;
  const members = agentId ? stored.filter(e => e.wire.DataType === 'conversation_member' && e.p.conversation_id === root && e.p.agent_identity_id === agentId) : [];
  return !!members.length && members.every(e => e.p.op === 'delete' || ['removed', 'suspended'].includes(e.p.status) || integer(e.p.removed_at ?? 0) !== '0');
}

/** Resolve a legacy routing discriminator only through this Runtime's exact
 * owner/Turn plus its authoritative Agent catalog. Never infer from a brand. */
function interactionAgent(rows: readonly ReplicaRow[], entries: Entry[], scope: Scope, owner: string, turn: string, stored: Data | undefined, hub: string | undefined): { agentId?: string; conflict: boolean } {
  const id = string(stored?.agent_id);
  if (!id || !hub || id === hub) return { agentId: id ?? hub, conflict: false };
  if (stored?.turn_id !== turn || stored?.conversation_id !== owner) return { agentId: id, conflict: true };
  const turns = entries.filter(e => e.wire.Source === 'store' && e.wire.DataType === 'turn' && e.p.op !== 'delete' && e.p.conversation_id === owner && e.p.turn_id === turn);
  const identities = new Set(turns.map(t => string(t.p.agent_id)).filter(Boolean));
  if (identities.size !== 1 || !identities.has(hub)) return { agentId: id, conflict: true };
  const catalog = rows.filter(r => !r.deleted && r.key === scope.runtimeId && ['agent_catalog', 'runtime_agent_catalog'].includes(r.table))
    .flatMap(r => Array.isArray(r.data.agents) ? r.data.agents : []);
  const bindings = catalog.filter(a => (a.id ?? a.agentInstanceId) === hub);
  const aliases = new Set(bindings.map(a => string(a.type ?? a.adapterType)).filter(Boolean));
  return aliases.size === 1 && aliases.has(id) ? { agentId: hub, conflict: false } : { agentId: id, conflict: true };
}

/** Consume authorized public Hub requests; Store permission rows own lifecycle/delivery. */
export function nativeInteractions(rows: readonly ReplicaRow[], scope: Scope): NativeInteraction[] {
  const entries: Entry[] = rows.filter(row => !row.deleted && row.table === 'native_outbox').flatMap(row => {
    const wire = asObject(row.data), p = parse(wire?.Payload);
    return wire && p && integer(row.version) ? [{ row, wire, p }] : [];
  });
  const tombstones = entries.filter(e => e.wire.Source === 'store' && e.wire.DataType === 'conversation' && (e.p.op === 'delete' || integer(e.p.deleted_at ?? 0) !== '0'));
  const visible = entries.filter(e => !tombstones.some(t => [e.p.conversation_id, e.p.root_conversation_id, e.p.presentation_conversation_id, e.wire.RootConversationID].includes(t.p.conversation_id)));
  const permissions = visible.filter(e => e.wire.Source === 'store' && e.wire.DataType === 'permission');
  const details: Entry[] = rows.filter(r => !r.deleted && r.table === 'interaction_details' && integer(r.version)).flatMap(row => {
    const d = row.data, props = asObject(d.props);
    if (!props || !string(d.ownerConversationId) || !string(d.rootConversationId) || !string(d.turnId) || !string(d.requestId) || !['question','permission'].includes(String(d.kind))) return [];
    return [{ row, wire: { Source: 'query', DataType: 'interaction_detail', RootConversationID: d.rootConversationId }, p: { conversation_id: d.ownerConversationId, presentation_conversation_id: d.rootConversationId, run_id: d.turnId, agent_id: d.agentId, frame_type: 'CUSTOM', body: { type: 'CUSTOM', name: 'agent-gateway.interaction.requested.v1', value: { ...props, requestId: d.requestId, kind: d.kind, ...(d.expiresAt !== undefined ? {expiresAtMs: d.expiresAt} : {}) } } } }];
  });
  const frames = [...visible.filter(e => e.wire.Source === 'hub' && e.wire.DataType === 'hub_frame' && e.p.visibility === 'public' && integer(e.p.sequence)), ...details];
  const result: NativeInteraction[] = [];
  for (const frame of frames) {
    const owner = string(frame.p.conversation_id), turnId = string(frame.p.run_id);
    const root = string(frame.p.presentation_conversation_id) ?? (frame.wire.RootConversationID === owner ? owner : undefined);
    if (!owner || !root || !turnId || (frame.wire.RootConversationID && frame.wire.RootConversationID !== root)) continue;
    for (const request of frameRequests(frame.p)) {
      if (first(request.props, ['conversationId', 'conversation_id']) && first(request.props, ['conversationId', 'conversation_id']) !== owner) continue;
      if (first(request.props, ['runId', 'turnId']) && first(request.props, ['runId', 'turnId']) !== turnId) continue;
      const existing = result.find(x => x.ownerConversationId === owner && x.interaction.turnId === turnId && x.interaction.kind === request.kind && equivalent(x.requestId, request.id, request.kind));
      // Multiple frames for the same asked-time payload are expected. Conflicting
      // snapshots disable writes instead of selecting arbitrary options.
      const options = request.kind === 'permission' ? permissionOptions(request.props) : { options: [], replies: new Map<string, string>() };
      const questions = request.kind === 'question' ? questionList(request.props) : [];
      const title = first(request.props, ['title', 'message', 'permission']) ?? questions[0]?.title ?? 'Permission requested';
      const asked = { kind: request.kind, title, options: options.options, questions: questions.map(({ values, ...q }) => ({ ...q, values: [...values] })),
        operation: { command: request.props.command, toolCallId: request.props.toolCallId ?? request.props.metadata?.toolCallId,
          approvalArguments: request.props.approvalArguments, approvalAccesses: request.props.approvalAccesses } };
      const askedFingerprint = canonical(asked);
      const storeMatches = permissions.filter(e => e.p.conversation_id === owner && (!e.p.turn_id || e.p.turn_id === turnId) &&
        (e.p.kind === request.kind || e.p.op === 'delete') && string(e.p.permission_id ?? e.p.entity_key ?? e.wire.EntityKey) && equivalent(e.p.permission_id ?? e.p.entity_key ?? e.wire.EntityKey, request.id, request.kind));
      const conflictingKind = permissions.some(e => e.p.op !== 'delete' && e.p.conversation_id === owner && e.p.turn_id === turnId &&
        equivalent(e.p.permission_id ?? e.p.entity_key ?? e.wire.EntityKey, request.id, request.kind) && e.p.kind !== request.kind);
      if (storeMatches.some(e => e.p.op === 'delete') || frame.wire.Source === 'query' && !storeMatches.length) continue;
      const persisted = storeMatches.sort((a, b) => BigInt(a.row.version) > BigInt(b.row.version) ? -1 : 1)[0];
      const identity = interactionAgent(rows, visible, scope, owner, turnId, persisted?.p, string(frame.p.agent_id));
      const agentId = identity.agentId, conflictingAgent = identity.conflict;
      let state = lifecycle(persisted?.p.lifecycle_status ?? request.status ?? 'pending', persisted?.p.action);
      const resolution = frames.filter(e => e.p.conversation_id === owner && (!e.p.run_id || e.p.run_id === turnId)).flatMap(e => {
        const value = terminalValue(e.p), id = first(value, ['requestId', 'requestID', 'id', 'permissionId', 'questionId']);
        return value && id && equivalent(id, request.id, request.kind) && (!value.kind || value.kind === request.kind) ? [{ entry: e, value }] : [];
      }).sort((a, b) => BigInt(a.entry.p.sequence ?? a.entry.row.version) > BigInt(b.entry.p.sequence ?? b.entry.row.version) ? -1 : 1)[0];
      if (resolution) {
        const v = resolution.value;
        const resolvedType = string(v.resolvedType), status = string(v.status);
        const outcome = status && outcomes.has(status as M.InteractionOutcome) ? status
          : resolvedType === 'question.rejected' || v.rejected === true ? 'dismissed'
          : resolvedType === 'question.replied' ? 'replied'
          : string(v.reply) || string(v.decision) ? decision(v.reply ?? v.decision) === 'deny' ? 'denied' : 'approved' : undefined;
        // A progress snapshot under the resolved event name is not a decision.
        const updated = lifecycle(status, outcome);
        if (updated.state !== 'unknown' && !['resolved', 'expired', 'orphaned'].includes(state.state)) state = updated;
      }
      const expiresAt = expiry(request.props);
      const validity = expiresAt === undefined && [request.props.expiresAtMs, request.props.expiresAt].some(v => v !== undefined && v !== null) ? 'unknown' as const : undefined;
      const revision = [frame.row.version, persisted?.row.version, resolution?.entry.row.version].filter((v): v is string => !!v).reduce((a, b) => BigInt(a) > BigInt(b) ? a : b, '0');
      const delivery = string(persisted?.p.delivery_status);
      const writeVersion = 'interaction:' + sha256Hex(new TextEncoder().encode(canonical({ owner, turnId, requestId: persisted?.p.permission_id ?? request.id, agentId, asked, propsHash: persisted?.p.props_hash, state, expiresAt })));
      const unavailableReason: M.Interaction['unavailableReason'] = new Set(storeMatches.map(e=>e.p.permission_id)).size > 1 ? 'AMBIGUOUS_REQUEST' : !persisted&&!conflictingKind ? 'DETAIL_NOT_SYNCHRONIZED' : conflictingKind ? 'AMBIGUOUS_REQUEST' : conflictingAgent ? 'IDENTITY_CONFLICT' : !agentId ? 'MISSING_AGENT'
        : executionUnavailable(visible, root, owner, turnId, agentId, request.kind === 'question' && (frame.wire.Source === 'query' || frame.p.frame_type === 'RUN_FINISHED' && frame.p.body?.outcome?.type === 'interrupt' || frame.p.frame_type === 'STATE_SNAPSHOT' && Array.isArray(frame.p.body?.snapshot?.pendingInterrupts))) ? 'EXECUTION_UNAVAILABLE'
        : (request.kind === 'permission' ? options.options.length === 0 : questions.length === 0) ? 'DETAIL_NOT_SYNCHRONIZED' : undefined;
      const actionable = !unavailableReason && !validity;
      const interaction = { runtimeId: scope.runtimeId, conversationId: root, interactionId: request.id, canonicalInteractionId: string(persisted?.p.permission_id), turnId,
        ...state, deliveryState: ['dispatching', 'provider_accepted', 'delivered', 'outcome_unknown'].includes(delivery ?? '') ? delivery as M.Interaction['deliveryState'] : 'unknown',
        title, revision,
        agentId, ownerConversationId: owner, expiresAt,
        ...(persisted && !conflictingKind && !conflictingAgent && new Set(storeMatches.map(e=>e.p.permission_id)).size===1 ? {identityAliases:identityAliases(String(persisted.p.permission_id),request.id,request.kind)} : {}), ...(validity ? {validity} : {}), ...(unavailableReason ? { unavailableReason } : {}),
        ...(actionable ? { writeVersion } : {}),
        ...(request.kind === 'permission' ? { kind: 'permission' as const, options: options.options }
          : { kind: 'question' as const, questions: questions.map(({ values: _, ...q }) => q), allowSkip: request.props.allowSkip !== false }) } as M.Interaction;
      if (existing) {
        if (existing.ambiguous || existing.askedFingerprint !== askedFingerprint || existing.agentId && agentId && existing.agentId !== agentId) {
          existing.ambiguous = true;
          existing.interaction.state = 'unknown'; existing.interaction.unavailableReason = 'AMBIGUOUS_REQUEST'; delete existing.interaction.writeVersion; delete existing.interaction.identityAliases;
        } else if (BigInt(revision) > BigInt(existing.interaction.revision)) {
          existing.interaction = interaction; existing.expiresAt = expiresAt; existing.agentId = agentId;
          existing.requestId = string(persisted?.p.permission_id) ?? request.id;
        }
        continue;
      }
      result.push({ interaction, agentId, ownerConversationId: owner, requestId: string(persisted?.p.permission_id) ?? request.id, replies: options.replies, questions, expiresAt, askedFingerprint });
    }
  }
  // Permission Store rows intentionally omit the asked-time options. Keep those
  // cards visible without a writeVersion until authorized public detail arrives.
  for (const e of permissions) {
    const p = e.p, owner = string(p.conversation_id), turnId = string(p.turn_id), id = string(p.permission_id);
    const kind = p.kind === 'question' ? 'question' : p.kind === 'permission' ? 'permission' : undefined;
    const root = string(p.root_conversation_id) ?? string(e.wire.RootConversationID) ?? owner;
    if (p.op === 'delete' || !owner || !root || !turnId || !id || !kind || e.wire.RootConversationID && e.wire.RootConversationID !== root ||
      result.some(x => x.ownerConversationId === owner && x.interaction.turnId === turnId && x.interaction.kind === kind && equivalent(x.requestId, id, kind))) continue;
    const state = lifecycle(p.lifecycle_status, p.action), delivery = string(p.delivery_status);
    const aliasOwners=permissions.filter(other=>other.p.op!=='delete'&&other.p.conversation_id===owner&&other.p.turn_id===turnId&&typeof other.p.permission_id==='string'&&equivalent(other.p.permission_id,id,kind));
    const aliases=aliasOwners.length===1&&aliasOwners[0].p.kind===kind?identityAliases(id,id,kind):undefined;
    const interaction = { runtimeId: scope.runtimeId, conversationId: root, interactionId: id, turnId, ...state,
      agentId: string(p.agent_id), ownerConversationId: owner, title: kind === 'question' ? 'Agent question' : 'Permission requested',
      ...(aliases?{identityAliases:aliases}:{}),
      revision: e.row.version, unavailableReason: 'DETAIL_NOT_SYNCHRONIZED', deliveryState: ['dispatching', 'provider_accepted', 'delivered', 'outcome_unknown'].includes(delivery ?? '') ? delivery : 'unknown',
      ...(kind === 'permission' ? { kind, options: [] } : { kind, questions: [], allowSkip: false }) } as M.Interaction;
    result.push({ interaction, ownerConversationId: owner, agentId: string(p.agent_id), requestId: id,
      replies: new Map(), questions: [], askedFingerprint: '' });
  }
  return result.sort((a, b) => a.interaction.interactionId.localeCompare(b.interaction.interactionId));
}

export function interactionCommand(rows: readonly ReplicaRow[], scope: Scope, kind: 'interaction.permission' | 'interaction.question', p: Data): { method: string; params: Data } {
  const matches = nativeInteractions(rows, scope).filter(x => x.interaction.conversationId === p.conversationId && x.interaction.interactionId === p.interactionId);
  if (!matches.length) throw new BusinessError('SYNC_NOT_READY', 'Interaction is not synchronized');
  if (matches.length !== 1) throw new BusinessError('CONFLICT', 'Interaction identity is ambiguous');
  const native = matches[0], i = native.interaction;
  if (i.state !== 'pending' || !i.writeVersion || p.expectedVersion !== i.writeVersion) throw new BusinessError('CONFLICT', 'Interaction is no longer actionable');
  if (native.expiresAt && BigInt(native.expiresAt) <= BigInt(Date.now())) throw new BusinessError('CONFLICT', 'Interaction expired');
  if (!native.agentId) throw new BusinessError('SYNC_NOT_READY', 'Interaction Agent identity is unavailable');
  const params: Data = { agentId: native.agentId, conversationId: native.ownerConversationId, turnId: i.turnId };
  if (kind === 'interaction.permission') {
    if (i.kind !== 'permission') throw new BusinessError('INVALID_ARGUMENT', 'Expected a permission interaction');
    const reply = native.replies.get(p.optionId);
    if (!reply) throw new BusinessError('INVALID_ARGUMENT', 'Permission option is not offered');
    return { method: 'gateway.respondPermission', params: { ...params, permissionId: native.requestId, reply } };
  }
  if (i.kind !== 'question') throw new BusinessError('INVALID_ARGUMENT', 'Expected a question interaction');
  const answer = asObject(p.answer);
  if (!answer) throw new BusinessError('INVALID_ARGUMENT', 'Question answer is required');
  if (answer.skip === true) {
    if (!i.allowSkip || answer.answers !== undefined) throw new BusinessError('INVALID_ARGUMENT', 'Skipping this question is not allowed');
    return { method: 'gateway.respondInteraction', params: { ...params, questionId: native.requestId, rejected: true } };
  }
  if (!Array.isArray(answer.answers)) throw new BusinessError('INVALID_ARGUMENT', 'Question answers are required');
  const ids = new Set<string>();
  for (const a of answer.answers) if (!asObject(a) || !string(a.questionId) || ids.has(a.questionId) || !native.questions.some(q => q.questionId === a.questionId)) throw new BusinessError('INVALID_ARGUMENT', 'Invalid question identity'); else ids.add(a.questionId);
  const answers: string[] = [];
  for (const question of native.questions) {
    const a = answer.answers.find((a: Data) => a.questionId === question.questionId);
    if (!a) { if (question.required) throw new BusinessError('INVALID_ARGUMENT', 'A required question is unanswered'); answers.push(''); continue; }
    if (!Array.isArray(a.optionIds) || a.optionIds.some((id: unknown) => typeof id !== 'string') || new Set(a.optionIds).size !== a.optionIds.length) throw new BusinessError('INVALID_ARGUMENT', 'Invalid selected options');
    if (!question.allowMultiple && a.optionIds.length > 1) throw new BusinessError('INVALID_ARGUMENT', 'Question accepts one option');
    const values = a.optionIds.map((id: string) => { const value = question.values.get(id); if (value === undefined) throw new BusinessError('INVALID_ARGUMENT', 'Question option is not offered'); return value; });
    if (a.text !== undefined && typeof a.text !== 'string') throw new BusinessError('INVALID_ARGUMENT', 'Invalid answer text');
    if (string(a.text)) { if (!question.allowText) throw new BusinessError('INVALID_ARGUMENT', 'Question does not accept custom text'); values.push(a.text.trim()); }
    if (!values.length && question.required) throw new BusinessError('INVALID_ARGUMENT', 'A required question is unanswered');
    // Gateway's []string contract carries one scalar per question. Its active
    // adapter wraps each scalar as a single-choice group. A multi-value codec
    // is not available through this command, so flattening would shift indices.
    if (values.length > 1) throw new BusinessError('UNSUPPORTED', 'Gateway question codec cannot represent multiple values for one question');
    answers.push(values[0] ?? '');
  }
  if (!answers.some(string)) throw new BusinessError('INVALID_ARGUMENT', 'Question answers are empty');
  return { method: 'gateway.respondInteraction', params: { ...params, questionId: native.requestId, answers, rejected: false } };
}

export function interactionResult(interactionId: string, response: unknown, kind?: 'permission' | 'question') {
  const r = asObject(response);
  if (!r || !string(r.interactionId) || !string(r.status)) throw new BusinessError('PROTOCOL_ERROR', 'Invalid interaction receipt');
  const reply = kind === 'permission' && r.status === 'replied' ? decision(r.selectedOptionId) : undefined;
  const state = lifecycle(r.status, r.outcome ?? (reply ? reply === 'deny' ? 'denied' : 'approved' : undefined));
  if (state.state === 'unknown') throw new BusinessError('PROTOCOL_ERROR', 'Unknown interaction receipt status');
  return { interactionId, state: state.state === 'pending' || state.state === 'resolving' ? 'pending' as const : 'applied' as const,
    status: r.status, ...(state.outcome ? { outcome: state.outcome } : {}),
    ...(string(r.selectedOptionId) ? { selectedOptionId: r.selectedOptionId } : {}),
    ...(integer(r.resolvedAt) ? { resolvedAt: integer(r.resolvedAt) } : {}), ...(typeof r.isAuto === 'boolean' ? { isAuto: r.isAuto } : {}) };
}
