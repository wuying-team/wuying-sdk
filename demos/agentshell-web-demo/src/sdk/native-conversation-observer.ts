import type { Message, Page, Snapshot, Subscription, Turn } from '@aliyun/wuying-sdk';
import { getSDKNativeAccess } from './sdk-bridge';
import { adapterRuntimeError } from '../platform/runtime-error';
type Lease = ReturnType<typeof getSDKNativeAccess>;
export interface NativeConversationObserverDependencies {
  lease(): Lease;
  checked<T>(lease: Lease, value: Promise<T>): Promise<T>;
}
export interface NativeConversationObserverCallbacks {
  onMessage(message: Message): void;
  /** Active is delivered before its messages; terminal follows the final read. */
  onTurn(turn: Turn): void;
  onError(error: unknown): void;
}
const failure = (code: string, message: string) => adapterRuntimeError(code, message, 'unknown');
const revision = (value: string) => {
  if (!/^(0|[1-9]\d{0,19})$/.test(value)) throw failure('PROTOCOL_ERROR', 'Invalid conversation observer revision');
  return BigInt(value);
};
const settled = (turn: Turn) => ['completed', 'cancelled', 'failed'].includes(turn.state);
const transient = new Set(['SYNC_NOT_READY', 'TIMEOUT', 'RUNTIME_OFFLINE', 'STORAGE_UNAVAILABLE', 'CURSOR_EXPIRED']);
const scopeChanged = Symbol('recovery scope changed');

/** A bounded rendering subscription after the SDK's send stream interrupted.
 * The SDK remains the sole synchronization, message, Turn and replay owner. */
export class NativeConversationObserver {
  private readonly watches = new Map<string, { stop(): void; task: Promise<void> }>();
  constructor(private readonly deps: NativeConversationObserverDependencies) {}
  reset() { for (const watch of this.watches.values()) watch.stop(); this.watches.clear(); }
  async watch(lease: Lease, interrupted: Turn, callbacks: NativeConversationObserverCallbacks): Promise<void> {
    if (!['interrupted', 'active'].includes(interrupted.state)) throw failure('INVALID_ARGUMENT', 'Resume observation requires an actual active or interrupted Turn');
    const baseline = revision(interrupted.revision);
    const ref = { runtimeId: interrupted.runtimeId, conversationId: interrupted.conversationId }, turnId = interrupted.turnId;
    const id = JSON.stringify([lease.authEpoch, ref.runtimeId, ref.conversationId, turnId]);
    const existing = this.watches.get(id); if (existing) return existing.task;
    if (this.watches.size >= 32) { const oldest = this.watches.entries().next().value!; oldest[1].stop(); }
    const subscriptions: Subscription[] = [], seen = new Map<string, { revision: bigint; state: Message['state']; redacted: boolean; controlId?:string }>();
    let stopped = false, resumed = interrupted.state === 'active', generation: string | undefined, turnRevision = baseline, turnState = interrupted.state;
    let queue = Promise.resolve();
    const current = () => {
      try { return !stopped && this.watches.get(id) === watch && this.deps.lease().authEpoch === lease.authEpoch && !lease.context.signal?.aborted; }
      catch { return false; }
    };
    const stop = () => { if (stopped) return; stopped = true; for (const subscription of subscriptions) subscription.unsubscribe();
      subscriptions.length = 0; seen.clear(); lease.context.signal?.removeEventListener('abort', stop); if (this.watches.get(id) === watch) this.watches.delete(id); };
    const error = (error: unknown, registrationFailed = false) => {
      if (!current()) return;
      const value = error as {code?: string; [scopeChanged]?: boolean} | undefined;
      // SDK observer errors need not end its subscription. Keep its own
      // reconnect/synchronization machinery alive through a temporary read gap.
      if (registrationFailed || value?.[scopeChanged] || !transient.has(value?.code ?? '')) stop();
      callbacks.onError(error);
    };
    const accept = (snapshot: Snapshot<unknown>) => {
      if (!current() || snapshot.projection.phase !== 'ready' || snapshot.projection.coverage !== 'complete') return false;
      if (generation !== undefined && generation !== snapshot.projection.generation) throw Object.assign(failure('SYNC_NOT_READY', 'Conversation observer generation changed'), {[scopeChanged]: true});
      generation = snapshot.projection.generation; return true;
    };
    const publish = (snapshot: Snapshot<Page<Message>>) => {
      if (!accept(snapshot) || !resumed) return;
      if (snapshot.data.items.length > 100) throw failure('UNSUPPORTED', 'Resume message page exceeds its budget');
      for (const message of snapshot.data.items) {
        if (message.runtimeId !== ref.runtimeId || message.conversationId !== ref.conversationId) throw failure('PROTOCOL_ERROR', 'Resume message owner mismatch');
        if (message.turnId !== turnId) continue;
        const version = revision(message.revision), prior = seen.get(message.messageId);
        if (prior && version < prior.revision) continue;
        const redacted = message.committedSummary?.contentRedacted === true;
        if (prior && version === prior.revision) {
          if (prior.state !== message.state) throw failure('PROTOCOL_ERROR', 'Message state changed without its revision');
          if(prior.redacted&&!redacted)continue;
          // Exact Item redaction can arrive after its message row. Forward the
          // first safe clearing signal to the existing bounded readback path;
          // never accept same-version restoration or retain another body copy.
          if ((!redacted || prior.redacted) && (!message.controlInputMessageId || prior.controlId!==undefined)) continue;
        }
        if (!prior && seen.size >= 256) throw failure('UNSUPPORTED', 'Resume message revision budget exceeded');
        // Only identities/revisions are retained; no duplicate message body cache.
        seen.set(message.messageId, { revision: version, state: message.state, redacted, controlId:message.controlInputMessageId });
        if (!current()) return; callbacks.onMessage(message);
      }
    };
    const readMessages = async (turn: Turn) => {
      if (turn.messageIds.length > 256 || new Set(turn.messageIds).size !== turn.messageIds.length) throw failure('UNSUPPORTED', 'Resume Turn message identities exceed their budget');
      const missing = new Set(turn.messageIds), cursors = new Set<string>();
      let cursor: string | undefined;
      for (let page = 0; page < 16; page++) {
        const snapshot = await this.deps.checked(lease, lease.conversations.listMessages(lease.context, { ...ref, limit: 100, ...(cursor ? { cursor } : {}) }));
        if (!current()) return; if (!accept(snapshot)) throw failure('SYNC_NOT_READY', 'Resume message projection is unavailable');
        publish(snapshot);
        for (const message of snapshot.data.items) if (message.turnId === turnId) missing.delete(message.messageId);
        if (!missing.size) return;
        const next = snapshot.data.nextCursor;
        if (!next) throw failure('SYNC_NOT_READY', 'Resume Turn message coverage is incomplete');
        if (cursors.has(next)) throw failure('PROTOCOL_ERROR', 'Resume message continuation repeated');
        cursors.add(next); cursor = next;
      }
      throw failure('UNSUPPORTED', 'Resume message continuation budget exceeded');
    };
    const turn = async (snapshot: Snapshot<Turn | undefined>) => {
      if (!accept(snapshot) || !snapshot.data) return;
      const value = snapshot.data;
      if (value.runtimeId !== ref.runtimeId || value.conversationId !== ref.conversationId || value.turnId !== turnId) throw failure('PROTOCOL_ERROR', 'Resume Turn owner mismatch');
      const version = revision(value.revision); if (version < turnRevision) return;
      if (version === turnRevision) { if (value.state !== turnState) throw failure('PROTOCOL_ERROR', 'Turn state changed without its revision'); return; }
      if (value.state === 'active') {
        turnRevision = version; turnState = value.state;
        resumed = true; if (!current()) return; callbacks.onTurn(value); await readMessages(value);
      } else if (value.state === 'interrupted') {
        // Questions/approvals can interrupt the same Turn repeatedly. Reflect
        // each actual boundary while retaining the one SDK resume observer.
        if (resumed) await readMessages(value); if (!current()) return;
        turnRevision = version; turnState = value.state;
        callbacks.onTurn(value); resumed = false;
      } else if (settled(value)) {
        // A complete SDK Turn may arrive before an active snapshot. Its message
        // records can still be projected through owner upserts while frozen.
        resumed = true; await readMessages(value); if (!current()) return;
        turnRevision = version; turnState = value.state; callbacks.onTurn(value); stop();
      }
    };
    const enqueue = (run: () => void | Promise<void>) => { queue = queue.then(async () => { if (current()) await run(); }).catch(reason => error(reason)); };
    const watch = { stop, task: Promise.resolve() }; this.watches.set(id, watch);
    lease.context.signal?.addEventListener('abort', stop, { once: true });
    watch.task = (async () => {
      if (!current()) throw failure('UNAUTHENTICATED', 'Resume observation authorization changed');
      const results = await Promise.allSettled([
        lease.conversations.observeMessages(lease.context, { ...ref, limit: 100 }, { onSnapshot: value => enqueue(() => publish(value)), onError: error }),
        lease.conversations.observeTurn(lease.context, { ...ref, turnId }, { onSnapshot: value => enqueue(() => turn(value)), onError: error }),
      ]);
      for (const result of results) if (result.status === 'fulfilled') { if (current()) subscriptions.push(result.value); else result.value.unsubscribe(); }
      const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (rejected) { error(rejected.reason, true); throw rejected.reason; }
      await queue;
    })().catch(reason => { stop(); throw reason; });
    return watch.task;
  }
}
