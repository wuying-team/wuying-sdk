import type { ConversationRef, Interaction, InteractionDecisionEvent, PendingConversationInteraction, Snapshot, Subscription } from '@aliyun/wuying-sdk';
import type { AgentChatEvent, InteractionQuestion, InteractionRequest, JsonValue } from '../../.cache/shell/src/types/chat-protocol';
import { getSDKNativeAccess, UNHANDLED } from './sdk-bridge';
import { adapterRuntimeError } from '../platform/runtime-error';
import { permissionPresentation } from './permission-presentation';

type Lease = ReturnType<typeof getSDKNativeAccess>;
type InteractionResponse = Awaited<ReturnType<Lease['conversations']['respondPermission']>>;
type ObjectValue = Record<string, unknown>;
export interface NativeInteractionDependencies {
  lease(): Lease;
  checked<T>(lease: Lease, value: Promise<T>): Promise<T>;
  reference(lease: Lease, conversationId: string): Promise<ConversationRef>;
  emit(name: string, payload: unknown): void;
  onError?(error: unknown): void;
}
const fail = (code: string, message: string, outcome: 'not_started' | 'confirmed' | 'unknown' = 'not_started'): never => { throw adapterRuntimeError(code, message, outcome); };
const object = (value: unknown): ObjectValue => value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : {};
const identity = (value: unknown, field: string) => typeof value === 'string' && value.trim() && new TextEncoder().encode(value).length <= 256
  ? value : fail('INVALID_ARGUMENT', `${field} is required`);
const fresh = (value: Snapshot<unknown>) => value.projection.phase === 'ready' && value.projection.coverage === 'complete';
const millis = (value: unknown): number | undefined => {
  const n = typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) ? Number(value) : value;
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
};
const key = (ref: ConversationRef) => JSON.stringify([ref.runtimeId, ref.conversationId]);
const requestKey = (item: Interaction) => JSON.stringify([item.ownerConversationId ?? item.conversationId, item.turnId, item.canonicalInteractionId ?? item.interactionId, item.kind]);
const displayId = (item: Interaction) => item.canonicalInteractionId ?? item.interactionId;
const aliases = (item: Interaction) => [item.interactionId, item.canonicalInteractionId, ...(item.identityAliases ?? [])].filter((id): id is string => typeof id === 'string');
const terminal = (state: Interaction['state']) => ['resolved', 'expired', 'orphaned'].includes(state);

/** Translate public SDK request metadata, retaining exact IDs rather than provider tokens. */
export function nativeInteractionRequest(item: Interaction, detail?: PendingConversationInteraction): InteractionRequest {
  // The SDK owns this asked-time detail and binds it to the same public frame.
  // Optional pending reads must not be the only source of permission details.
  const inline = item.kind === 'permission' ? item.displayDetails : undefined;
  if (inline && (inline.conversationId !== item.ownerConversationId || inline.turnId !== item.turnId || !aliases(item).includes(inline.id) || inline.interactionType !== 'approval')) fail('PROTOCOL_ERROR', 'Inline interaction detail identity mismatch');
  if (detail && (detail.conversationId !== item.ownerConversationId || detail.turnId !== item.turnId || !aliases(item).includes(detail.id) ||
    detail.interactionType !== (item.kind === 'question' ? 'question' : 'approval'))) fail('PROTOCOL_ERROR', 'Pending interaction detail identity mismatch');
  detail = inline ? { ...inline, ...detail } : detail;
  const context = object(detail?.context), metadata = object(detail?.metadata);
  const extra = { ...metadata, ...object(context.extra) };
  if (new TextEncoder().encode(JSON.stringify(extra)).length > 65536) fail('UNSUPPORTED', 'Pending interaction context exceeds its rendering budget');
  const stringOrNull = (value: unknown) => typeof value === 'string' ? value : null;
  const approval = item.kind === 'permission' ? permissionPresentation(item, detail) : undefined;
  const questions: InteractionQuestion[] | null = item.kind === 'question' ? item.questions.map(question => ({
    id: question.questionId, text: question.title,
    options: question.options.map(option => ({ id: option.optionId, label: option.label, value: option.optionId,
      kind: 'choice', description: option.description ?? null, isDestructive: false })),
    multiple: question.allowMultiple, custom: question.allowText, allowCustom: question.allowText,
    isSecret: question.isSecret === true, placeholder: question.placeholder ?? null,
    style: question.options.length ? question.allowMultiple ? 'multiple_choice' : 'single_choice' : 'text',
    control: question.options.length ? question.allowMultiple ? 'checkbox' : 'radio' : 'text',
  })) : null;
  return { id: displayId(item), turnId: item.turnId, kind: item.kind === 'question' ? 'user_question' : 'permission_approval',
    title: approval?.title ?? item.title, description: approval?.description ?? detail?.description ?? stringOrNull(detail?.pushContent),
    // Original desktop questions leave this unset and let Gateway decide whether
    // a still-pending response is accepted. Approval deadlines remain local.
    expiresAt: item.kind === 'question' ? null : millis(item.expiresAt) ?? null,
    options: approval ? approval.options
      : [{ id: 'submit', label: 'Submit', value: null, kind: 'submit', description: null, isDestructive: false },
        ...(item.kind === 'question' && item.allowSkip ? [{ id: 'skip', label: 'Skip', value: null, kind: 'skip', description: null, isDestructive: false }] : [])],
    context: { command: approval?.command ?? stringOrNull(context.command), cwd: approval?.cwd ?? detail?.cwd ?? stringOrNull(context.cwd), filePath: approval?.filePath ?? detail?.filePath ?? stringOrNull(context.filePath),
      permission: approval?.permission ?? detail?.permission ?? stringOrNull(context.permission), questions,
      extra: { ...(approval?.extra ?? extra), ...((approval?.toolCallId ?? detail?.toolCallId) ? { toolCallId: approval?.toolCallId ?? detail?.toolCallId! } : {}), rpcRequestId: item.interactionId,
        ...(item.ownerConversationId ? { runtimeConversationId: item.ownerConversationId } : {}) } },
  };
}

/** Sole business/receipt owner remains SDK/Gateway. This class owns only bounded
 * renderer subscriptions and in-flight click coalescing, never a persisted answer. */
export class NativeInteractions {
  private readonly watches = new Map<string, { epoch: number; ref: ConversationRef; stopped: boolean; subscriptions: Subscription[];
    published: Map<string, string>; decisions: Set<string>; terminal: Set<string>; recoveries: Set<string>; recoveryAttempts: number; task?: Promise<void> }>();
  private readonly inFlight = new Map<string, { hash: string; task: Promise<unknown> }>();
  constructor(private readonly deps: NativeInteractionDependencies) {}
  reset() {
    for (const watch of this.watches.values()) { watch.stopped = true; for (const subscription of watch.subscriptions) subscription.unsubscribe(); }
    this.watches.clear(); this.inFlight.clear();
  }
  private assert(lease: Lease) {
    let current: Lease;
    try { current = this.deps.lease(); } catch { return fail('UNAUTHENTICATED', 'Interaction authorization changed', 'unknown'); }
    if (current.authEpoch !== lease.authEpoch || lease.context.signal?.aborted) fail('UNAUTHENTICATED', 'Interaction authorization changed', 'unknown');
  }
  private emit(lease: Lease, item: Pick<Interaction, 'agentId' | 'conversationId'>, event: AgentChatEvent) {
    this.assert(lease);
    if (!item.agentId) return;
    this.deps.emit('agentcore:chat-event', { agentId: item.agentId, conversationId: item.conversationId, event });
  }
  private invalidate(lease: Lease, conversationId: string) {
    this.assert(lease); this.deps.emit('shell:conversation-index-changed', { conversationId, runtimeGeneration: lease.authEpoch, change: 'updated' });
  }
  private async activate(lease: Lease, ref: ConversationRef) {
    const state = await this.deps.checked(lease, lease.conversations.syncConversation(lease.context, ref));
    if (state.state !== 'ready') fail('SYNC_NOT_READY', 'Interaction conversation is not synchronized');
  }
  async watch(lease: Lease, ref: ConversationRef): Promise<void> {
    this.assert(lease);
    const id = key(ref), existing = this.watches.get(id);
    if (existing?.epoch === lease.authEpoch) return existing.task;
    if (existing) { existing.stopped = true; for (const sub of existing.subscriptions) sub.unsubscribe(); this.watches.delete(id); }
    if (this.watches.size >= 32) {
      const oldest = this.watches.entries().next().value!;
      oldest[1].stopped = true; for (const subscription of oldest[1].subscriptions) subscription.unsubscribe();
      this.watches.delete(oldest[0]);
    }
    const watch = { epoch: lease.authEpoch, ref, stopped: false, subscriptions: [] as Subscription[],
      published: new Map<string, string>(), decisions: new Set<string>(), terminal: new Set<string>(), recoveries: new Set<string>(), recoveryAttempts: 0, task: undefined as Promise<void> | undefined };
    this.watches.set(id, watch);
    const current = () => {
      try { return !watch.stopped && this.watches.get(id) === watch && !lease.context.signal?.aborted && this.deps.lease().authEpoch === lease.authEpoch; }
      catch { return false; }
    };
    const publish = (value: Snapshot<Interaction[]>, details = new Map<string, PendingConversationInteraction[]>()) => {
      if (!current() || !fresh(value)) return;
      if (value.data.length > 512) fail('UNSUPPORTED', 'Interaction snapshot budget exceeded');
      const present = new Set(value.data.map(requestKey));
      for (const id of watch.published.keys()) if (!present.has(id)) watch.published.delete(id);
      for (const id of watch.terminal) if (!present.has(id)) watch.terminal.delete(id);
      for (const item of value.data) {
        if (item.runtimeId !== ref.runtimeId || item.conversationId !== ref.conversationId) fail('PROTOCOL_ERROR', 'Interaction snapshot scope mismatch');
        if (!item.agentId) continue;
        const matches = (details.get(item.ownerConversationId ?? '') ?? []).filter(detail => detail.conversationId === item.ownerConversationId &&
          detail.turnId === item.turnId && aliases(item).includes(detail.id) && detail.interactionType === (item.kind === 'question' ? 'question' : 'approval'));
        if (matches.length > 1) fail('PROTOCOL_ERROR', 'Pending interaction detail identity is ambiguous');
        const id = requestKey(item), request = nativeInteractionRequest(item, matches[0]);
        // A successful SDK detail snapshot completes this recovery episode.
        // Its short-lived preview may expire while the owner is still pending;
        // that later loss needs one new read, rather than a permanent tombstone.
        if (item.state === 'pending' && item.writeVersion && item.validity !== 'unknown' && !item.unavailableReason &&
          (item.kind === 'permission' ? item.options.length > 0 : item.questions.length > 0)) watch.recoveries.delete(id);
        const signature = JSON.stringify([item.revision, item.state, item.writeVersion, item.unavailableReason, item.validity, request.id]);
        const resolution = item.resolution, resolvedAt = millis(resolution?.resolvedAt);
        const canResolve = terminal(item.state) && resolution?.selectedOptionId && resolvedAt !== undefined && resolution.isAuto !== undefined;
        if (item.state !== 'pending' && !canResolve) {
          // A terminal owner record without an actual resolution cannot be
          // represented as a new pending card or a fabricated user decision.
          if (watch.published.has(id) && watch.published.get(id) !== signature) {
            watch.published.set(id, signature); this.invalidate(lease, item.conversationId);
          }
          continue;
        }
        if (watch.published.get(id) !== signature) {
          watch.published.set(id, signature);
          this.emit(lease, item, { type: 'interaction_requested', turn_id: item.turnId, request });
        }
        if (canResolve && !watch.terminal.has(id)) {
          watch.terminal.add(id);
          this.emit(lease, item, { type: 'interaction_resolved', turn_id: item.turnId, request_id: request.id,
            resolution: { selectedOptionId: resolution!.selectedOptionId!, answers: null, resolvedAt: resolvedAt!, isAuto: resolution!.isAuto === true } });
        }
        if (item.state === 'pending' && item.unavailableReason === 'DETAIL_NOT_SYNCHRONIZED' && watch.recoveryAttempts < 32 && !watch.recoveries.has(id)) {
          watch.recoveries.add(id);
          watch.recoveryAttempts++;
          void this.deps.checked(lease, lease.conversations.refreshPendingInteractions(lease.context, ref)).catch(() => {});
        }
      }
    };
    // Remote pending details are read only for a changed pending request. Keep
    // at most one latest SDK snapshot while that bounded read is outstanding.
    let queued: Snapshot<Interaction[]> | undefined, pump: Promise<void> | undefined;
    let queuedDecisions: Snapshot<InteractionDecisionEvent[]> | undefined;
    const publishDecisions = (value: Snapshot<InteractionDecisionEvent[]>) => {
      if (!current() || !fresh(value)) return;
      if (value.data.length > 512) fail('UNSUPPORTED', 'Approval notice snapshot budget exceeded');
      for (const event of value.data) {
        if (event.runtimeId !== ref.runtimeId || event.conversationId !== ref.conversationId) fail('PROTOCOL_ERROR', 'Approval notice scope mismatch');
        if (!event.agentId || watch.decisions.has(event.eventId)) continue;
        if (watch.decisions.size >= 512) fail('UNSUPPORTED', 'Approval notice observer budget exceeded');
        watch.decisions.add(event.eventId);
        this.emit(lease, event, { type: 'custom', turn_id: event.turnId, name: event.name,
          payload: event.value as JsonValue, ...(millis(event.timestamp) === undefined ? {} : { timestamp: millis(event.timestamp) }) });
      }
    };
    const consume = (value: Snapshot<Interaction[]>) => {
      if (!current() || !fresh(value)) return;
      if (value.data.length > 512) fail('UNSUPPORTED', 'Interaction snapshot budget exceeded');
      if (value.data.some(item => item.runtimeId !== ref.runtimeId || item.conversationId !== ref.conversationId)) fail('PROTOCOL_ERROR', 'Interaction snapshot scope mismatch');
      queued = value;
      if (pump) return;
      pump = (async () => {
        while (current() && queued) {
          const next = queued; queued = undefined;
          const owners = new Set(next.data.filter(item => item.state === 'pending' && item.ownerConversationId &&
            !(item.kind === 'permission' && item.displayDetails) &&
            watch.published.get(requestKey(item)) !== JSON.stringify([item.revision, item.state, item.writeVersion, item.unavailableReason, item.validity, displayId(item)]))
            .map(item => item.ownerConversationId!));
          if (owners.size > 32) fail('UNSUPPORTED', 'Pending interaction owner detail budget exceeded');
          const details = new Map<string, PendingConversationInteraction[]>();
          for (const owner of owners) {
            if (!current()) return;
            const ownerRef = owner === ref.conversationId ? ref : await this.deps.reference(lease, owner);
            if (ownerRef.runtimeId !== ref.runtimeId || ownerRef.conversationId !== owner) fail('PROTOCOL_ERROR', 'Pending interaction owner reference mismatch');
            // Optional display details cannot change an offered decision. SDK
            // listInteractions still owns options, version and response IDs.
            let snapshot;
            try { snapshot = await this.deps.checked(lease, lease.conversations.getPendingInteractionSnapshot(lease.context, ownerRef)); }
            catch { if (!current()) return; continue; }
            if (!current()) return;
            if (snapshot.data.ownerConversationId !== owner || snapshot.data.scope !== 'conversation' || snapshot.data.items.some(item => item.conversationId !== owner)) fail('PROTOCOL_ERROR', 'Pending interaction detail owner mismatch');
            if (snapshot.data.items.length > 512) fail('UNSUPPORTED', 'Pending interaction detail budget exceeded');
            if (fresh(snapshot)) details.set(owner, [...snapshot.data.items]);
          }
          if (current()) publish(next, details);
        }
      })().catch(error => {
        watch.stopped = true; for (const subscription of watch.subscriptions) subscription.unsubscribe();
        if (this.watches.get(id) === watch) this.watches.delete(id); this.deps.onError?.(error);
      }).finally(() => {
        pump = undefined;
        if (queued && current()) consume(queued);
        if (!pump && queuedDecisions && current()) { const decisions = queuedDecisions; queuedDecisions = undefined; publishDecisions(decisions); }
      });
    };
    watch.task = (async () => {
      await this.activate(lease, ref);
      const subscriptions = await Promise.allSettled([
        lease.conversations.observeInteractions(lease.context, { ...ref, state: 'all' }, { onSnapshot: consume, onError: () => {} }),
        lease.conversations.observeInteractionDecisionEvents(lease.context, ref, { onSnapshot: value => {
          if (pump) { queuedDecisions = value; return; } publishDecisions(value);
        }, onError: () => {} }),
      ]);
      for (const result of subscriptions) if (result.status === 'fulfilled') { if (current()) watch.subscriptions.push(result.value); else result.value.unsubscribe(); }
      this.assert(lease);
      const error = subscriptions.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (error) throw error.reason;
      await pump;
    })().catch(error => {
      watch.stopped = true; for (const subscription of watch.subscriptions) subscription.unsubscribe();
      if (this.watches.get(id) === watch) this.watches.delete(id); throw error;
    });
    return watch.task;
  }

  private async root(lease: Lease, conversationId: string) {
    let ref = await this.deps.reference(lease, conversationId);
    const seen = new Set<string>();
    for (let depth = 0; depth < 16; depth++) {
      if (seen.has(key(ref))) fail('PROTOCOL_ERROR', 'Interaction parent relationship contains a cycle');
      seen.add(key(ref));
      const summary = await this.deps.checked(lease, lease.conversations.getConversationSummary(lease.context, ref));
      if (!fresh(summary) || summary.data.conversationId !== ref.conversationId || summary.data.runtimeId !== ref.runtimeId) fail('SYNC_NOT_READY', 'Interaction owner summary is unavailable');
      if (!['child', 'child_delegated'].includes(summary.data.conversationRole ?? '')) return { ref, summary: summary.data };
      const parent = summary.data.parentConversationId;
      if (!parent) return fail('UNSUPPORTED', 'Interaction child has no owner parent');
      ref = await this.deps.reference(lease, parent);
    }
    return fail('UNSUPPORTED', 'Interaction parent depth exceeds its budget');
  }
  private async resolve(lease: Lease, args: ObjectValue, kind: Interaction['kind']) {
    const owner = identity(args.conversationId, 'conversationId'), turn = identity(args.turnId, 'turnId');
    const requestId = identity(args.requestId, 'requestId');
    const businessId = args.interactionRequestId == null ? undefined : identity(args.interactionRequestId, 'interactionRequestId');
    const { ref, summary } = await this.root(lease, owner);
    await this.activate(lease, ref);
    let snapshot = await this.deps.checked(lease, lease.conversations.listInteractions(lease.context, { ...ref, state: 'all' }));
    const matches = () => snapshot.data.filter(item => item.runtimeId === ref.runtimeId && item.conversationId === ref.conversationId &&
      item.ownerConversationId === owner && item.turnId === turn && item.kind === kind &&
      aliases(item).includes(requestId) && (!businessId || aliases(item).includes(businessId)));
    if (!fresh(snapshot)) fail('SYNC_NOT_READY', 'Interaction projection is not synchronized');
    if (matches().length === 0 || matches().some(item => item.unavailableReason === 'DETAIL_NOT_SYNCHRONIZED')) {
      await this.deps.checked(lease, lease.conversations.refreshPendingInteractions(lease.context, ref));
      snapshot = await this.deps.checked(lease, lease.conversations.listInteractions(lease.context, { ...ref, state: 'all' }));
    }
    if (!fresh(snapshot)) fail('SYNC_NOT_READY', 'Interaction projection is not synchronized');
    const candidates = matches();
    if (candidates.length !== 1) fail(candidates.length ? 'CONFLICT' : 'NOT_FOUND', 'The exact interaction owner and Turn are unavailable');
    const item = candidates[0];
    const neutralGroup = summary.mode === 'group' && owner === ref.conversationId && (args.agentId === 'auto' || args.agentId === '' || args.agentId == null);
    if (!item.agentId || !neutralGroup && args.agentId !== item.agentId) fail('FORBIDDEN', 'Interaction Agent identity changed');
    return { ref, item };
  }
  private assertActionable(item: Interaction) {
    if (item.state !== 'pending' || !item.writeVersion || item.unavailableReason || item.validity === 'unknown') fail('CONFLICT', 'Interaction is not actionable');
    const deadline = millis(item.expiresAt);
    if (item.expiresAt !== undefined && deadline === undefined) fail('CONFLICT', 'Interaction deadline is invalid');
    if (item.kind === 'permission' && deadline !== undefined && deadline <= Date.now()) fail('CONFLICT', 'Interaction has expired');
  }
  private nativePermissionResult(value: InteractionResponse) {
    const status = value.outcome === 'auto_approved' ? 'approved' : value.outcome === 'auto_denied' ? 'denied' : value.outcome ?? value.status ?? (value.state === 'pending' ? 'pending' : 'resolved');
    const resolvedAt = millis(value.resolvedAt);
    const isAuto = value.isAuto ?? (value.outcome === 'auto_approved' || value.outcome === 'auto_denied' ? true : undefined);
    return { accepted: value.state === 'applied', status,
      ...(value.selectedOptionId ? { selectedOptionId: value.selectedOptionId } : {}),
      ...(resolvedAt === undefined ? {} : { resolvedAt }), ...(isAuto === undefined ? {} : { isAuto }) };
  }
  private async response(lease: Lease, ref: ConversationRef, item: Interaction, hash: string, run: () => Promise<unknown>) {
    const id = JSON.stringify([lease.authEpoch, ref.runtimeId, ref.conversationId, requestKey(item), item.writeVersion]);
    const existing = this.inFlight.get(id);
    if (existing) { if (existing.hash !== hash) fail('CONFLICT', 'A different interaction response is in flight'); return existing.task; }
    if (this.inFlight.size >= 64) fail('UNSUPPORTED', 'Interaction response budget exceeded');
    const task = Promise.resolve().then(run).finally(() => { if (this.inFlight.get(id)?.task === task) this.inFlight.delete(id); });
    this.inFlight.set(id, { hash, task });
    return task;
  }
  async invoke(command: string, args: ObjectValue = {}): Promise<unknown> {
    if (!['agentcore_respond_permission', 'agentcore_respond_interaction'].includes(command)) return UNHANDLED;
    const lease = this.deps.lease(), question = command === 'agentcore_respond_interaction';
    const { ref, item } = await this.resolve(lease, args, question ? 'question' : 'permission');
    if (!question && terminal(item.state)) {
      return this.nativePermissionResult({ interactionId: item.interactionId, state: 'applied', outcome: item.outcome,
        ...(item.resolution ?? {}), status: item.outcome ?? item.state });
    }
    this.assertActionable(item);
    if (!question) {
      if (item.kind !== 'permission') return fail('INVALID_ARGUMENT', 'A permission response is required');
      const optionId = identity(args.selectedOption, 'selectedOption');
      if (!item.options.some(option => option.optionId === optionId)) fail('INVALID_ARGUMENT', 'The selected permission option is not offered');
      return this.response(lease, ref, item, optionId, async () => {
        const result = await this.deps.checked(lease, lease.conversations.respondPermission(lease.context, { ...ref,
          interactionId: item.interactionId, expectedVersion: item.writeVersion!, optionId }));
        if (result.interactionId !== item.interactionId) fail('PROTOCOL_ERROR', 'Permission receipt identity changed', 'unknown');
        this.invalidate(lease, ref.conversationId);
        return this.nativePermissionResult(result);
      });
    }
    if (item.kind !== 'question') return fail('INVALID_ARGUMENT', 'A question response is required');
    const result = object(args.result), cancelled = result.cancelled === true;
    let answer: { skip: true } | { answers: { questionId: string; optionIds: string[]; text?: string }[] };
    if (cancelled) {
      if (!item.allowSkip) fail('INVALID_ARGUMENT', 'Skipping this question is not offered');
      answer = { skip: true };
    } else {
      const supplied = object(result.answers), known = new Set(item.questions.map(question => question.questionId));
      if (Object.keys(supplied).some(id => !known.has(id))) fail('INVALID_ARGUMENT', 'Unknown question identity');
      answer = { answers: item.questions.flatMap(question => {
        const raw = supplied[question.questionId];
        if (raw === undefined || raw === '') return question.required ? fail('INVALID_ARGUMENT', 'A required question is unanswered') : [];
        const values = Array.isArray(raw) ? raw : [raw];
        if (values.some(value => typeof value !== 'string') || new Set(values).size !== values.length) return fail('INVALID_ARGUMENT', 'Invalid question answer');
        const selected = values.filter((value): value is string => question.options.some(option => option.optionId === value));
        const custom = values.filter((value): value is string => !question.options.some(option => option.optionId === value));
        if (custom.length && !question.allowText) return fail('INVALID_ARGUMENT', 'Question does not offer free text');
        if (!question.allowMultiple && selected.length > 1 || selected.length + custom.length > (question.maxSelections ?? 1) || custom.length > 1 || selected.length && custom.length && question.allowTextWithSelection !== true) return fail('UNSUPPORTED', 'Question response cannot represent multiple values');
        return [{ questionId: question.questionId, optionIds: selected, ...(custom.length ? { text: custom[0] } : {}) }];
      }) };
    }
    if (new TextEncoder().encode(JSON.stringify(answer)).length > 32768) fail('INVALID_ARGUMENT', 'Question answer exceeds its budget');
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(answer)))), value => value.toString(16).padStart(2, '0')).join('');
    this.assert(lease);
    const responseId = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([ref.runtimeId, ref.conversationId,
      item.ownerConversationId ?? item.conversationId, item.turnId, item.canonicalInteractionId ?? item.interactionId, item.writeVersion])))), value => value.toString(16).padStart(2, '0')).join('');
    this.assert(lease);
    return this.response(lease, ref, item, hash, async () => {
      const response = await this.deps.checked(lease, lease.conversations.respondQuestion(lease.context, { ...ref,
        interactionId: item.interactionId, expectedVersion: item.writeVersion!, answer }, { mutationId: `shell-question:${responseId}` }));
      if (response.interactionId !== item.interactionId) fail('PROTOCOL_ERROR', 'Question receipt identity changed', 'unknown');
      if (response.state !== 'applied') fail('OUTCOME_UNKNOWN', 'Question outcome is not confirmed', 'unknown');
      const statuses = [response.status, response.outcome];
      const accepted = cancelled ? ['replied', 'dismissed', 'cancelled', 'canceled'] : ['replied'];
      if (!statuses.some(status => accepted.includes(status ?? ''))) {
        if (statuses.some(status => ['expired', 'denied', 'rejected', 'dismissed', 'cancelled', 'canceled'].includes(status ?? ''))) fail('CONFLICT', 'Question owner did not accept this response', 'confirmed');
        fail('OUTCOME_UNKNOWN', 'Question outcome is not confirmed', 'unknown');
      }
      for (const watch of this.watches.values()) if (watch.ref.runtimeId === ref.runtimeId && watch.ref.conversationId === ref.conversationId) watch.terminal.add(requestKey(item));
      this.invalidate(lease, ref.conversationId);
      return undefined;
    });
  }
}
