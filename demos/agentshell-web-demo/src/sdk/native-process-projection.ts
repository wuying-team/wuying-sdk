import type { ConversationRef, LiveProcessItem, LiveProcessSnapshot, Snapshot, Subscription } from '@aliyun/wuying-sdk';
import type { AgentChatEvent, NormalizedToolCall } from '../../.cache/shell/src/types/chat-protocol';
import { getSDKNativeAccess } from './sdk-bridge';
import { adapterRuntimeError } from '../platform/runtime-error';
type Lease = ReturnType<typeof getSDKNativeAccess>;
export interface NativeProcessDependencies {
  lease(): Lease;
  checked<T>(lease: Lease, task: Promise<T>): Promise<T>;
  emit(name: string, payload: unknown): void;
  onError?(error: unknown): void;
}
const failure = (code: string, message: string) => adapterRuntimeError(code, message, 'unknown');
const number = (value: string | undefined): number | null => {
  if (value === undefined) return null;
  const result = /^(0|[1-9]\d*)$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(result) && result >= 0 ? result : null;
};
const encoded = (value: unknown): string | null => {
  if (value === undefined) return null;
  let text: string | undefined;
  try { text = typeof value === 'string' ? value : JSON.stringify(value); } catch { throw failure('PROTOCOL_ERROR', 'Invalid process JSON'); }
  if (text === undefined) throw failure('PROTOCOL_ERROR', 'Invalid process value');
  if (new TextEncoder().encode(text).length > 262144) throw failure('UNSUPPORTED', 'Process field exceeds its rendering budget');
  return text;
};
/** Snapshot replacement uses the Provider's actual tool identity and values. */
export function nativeProcessTool(item: LiveProcessItem): NormalizedToolCall | undefined {
  if (item.kind !== 'tool' || item.payload.kind !== 'tool' || !item.turnId || !item.toolCallId || !item.payload.name) return;
  const state: Record<string, NormalizedToolCall['status']> = { pending: 'pending', running: 'running', completed: 'complete', failed: 'error', cancelled: 'cancelled' };
  const status = state[item.state]; if (!status) return;
  return { id: item.toolCallId, name: item.payload.name, displayName: null, status,
    input: encoded(item.payload.input), inputPreview: null, output: encoded(item.payload.output), outputPreview: null,
    locations: [], isOutputTruncated: item.payload.truncated === true,
    startedAt: number(item.timing?.startedAt), completedAt: number(item.timing?.finishedAt), error: encoded(item.payload.error) };
}
const digest = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), n => n.toString(16).padStart(2, '0')).join('');
type Memo = { fingerprint: string; reasoningLength?: number; reasoningHash?: string; reasoningDone?: boolean };

/** SDK observeLiveProcess already owns canonical message-detail recovery. This
 * projection subscribes once and retains hashes/lengths, never another body cache. */
export class NativeProcessProjection {
  private readonly watches = new Map<string, { stop(): void; task: Promise<void> }>();
  constructor(private readonly deps: NativeProcessDependencies) {}
  reset() { for (const watch of this.watches.values()) watch.stop(); this.watches.clear(); }
  async watch(lease: Lease, ref: ConversationRef, agentId: string): Promise<void> {
    if (!agentId) throw failure('INVALID_ARGUMENT', 'Process rendering requires an actual Agent identity');
    const id = JSON.stringify([lease.authEpoch, ref.runtimeId, ref.conversationId]);
    const existing = this.watches.get(id); if (existing) return existing.task;
    // SDK's single shared process owner allows four roots per Client.
    if (this.watches.size >= 4) this.watches.values().next().value!.stop();
    let stopped = false, subscription: Subscription | undefined, generation: string | undefined, version = -1n;
    let queue = Promise.resolve(); const memo = new Map<string, Memo>();
    const current = () => {
      try { return !stopped && this.watches.get(id) === watch && this.deps.lease().authEpoch === lease.authEpoch && !lease.context.signal?.aborted; }
      catch { return false; }
    };
    const stop = () => { if (stopped) return; stopped = true; subscription?.unsubscribe(); memo.clear();
      lease.context.signal?.removeEventListener('abort', stop); if (this.watches.get(id) === watch) this.watches.delete(id); };
    const emit = (event: AgentChatEvent) => { if (current()) this.deps.emit('agentcore:chat-event', { agentId, conversationId: ref.conversationId, event }); };
    const consume = async (value: Snapshot<LiveProcessSnapshot>) => {
      if (!current() || value.projection.phase !== 'ready') return;
      const data = value.data;
      if (data.runtimeId !== ref.runtimeId || data.conversationId !== ref.conversationId) throw failure('PROTOCOL_ERROR', 'Process snapshot owner mismatch');
      if (generation !== undefined && generation !== value.projection.generation) throw failure('SYNC_NOT_READY', 'Process projection generation changed');
      generation = value.projection.generation;
      if (!/^(0|[1-9]\d{0,19})$/.test(data.revision)) throw failure('PROTOCOL_ERROR', 'Invalid process revision');
      const next = BigInt(data.revision); if (next < version) return; version = next;
      if (data.items.length > 1024) throw failure('UNSUPPORTED', 'Process snapshot exceeds its item budget');
      const present = new Set(data.items.map(item => item.processId));
      for (const id of memo.keys()) if (!present.has(id)) memo.delete(id);
      for (const item of data.items) {
        if (!current()) return;
        // Exact SDK-bound Turn only; runId is never promoted by the renderer.
        if (!item.turnId || item.scope === 'unknown' || !item.sourceConversationId || !['tool', 'reasoning'].includes(item.kind)) continue;
        const body = JSON.stringify([item.turnId, item.kind, item.payload, item.toolCallId, item.state, item.timing]);
        if (new TextEncoder().encode(body).length > 524288) throw failure('UNSUPPORTED', 'Process item exceeds its rendering budget');
        const fingerprint = await digest(body); if (!current()) return;
        const previous = memo.get(item.processId); if (previous?.fingerprint === fingerprint) continue;
        if (item.kind === 'tool') {
          const tool = nativeProcessTool(item); if (!tool) continue;
          memo.set(item.processId, { fingerprint }); emit({ type: 'tool_updated', turn_id: item.turnId, tool_call: tool }); continue;
        }
        if (item.payload.kind !== 'reasoning' || item.payload.text === undefined) continue;
        const text = item.payload.text, complete = ['completed', 'failed', 'cancelled', 'interrupted'].includes(item.state);
        const length = previous?.reasoningLength ?? 0;
        if (complete) {
          // Original Shell keeps the longer reasoning; a shorter correction has
          // no faithful event representation and must not become false prose.
          if (text.length < length) throw failure('UNSUPPORTED', 'Original reasoning consumer cannot replace a shorter snapshot');
          emit({ type: 'reasoning_done', turn_id: item.turnId, item_id: item.processId, text,
            duration_ms: number(item.timing?.durationMs), ...(number(item.timing?.finishedAt) === null ? {} : { timestamp: number(item.timing?.finishedAt) }) });
        } else {
          if (item.state !== 'running' || previous?.reasoningDone) continue;
          if (text.length < length || previous?.reasoningHash && await digest(text.slice(0, length)) !== previous.reasoningHash) continue;
          if (!current()) return; if (text.length > length) emit({ type: 'reasoning_delta', turn_id: item.turnId, item_id: item.processId, text: text.slice(length) });
        }
        const reasoningHash = await digest(text); if (!current()) return;
        memo.set(item.processId, { fingerprint, reasoningLength: text.length, reasoningHash, reasoningDone: complete });
      }
    };
    const error = (reason: unknown) => { if (!current()) return; stop(); this.deps.onError?.(reason); };
    const watch = { stop, task: Promise.resolve() }; this.watches.set(id, watch);
    lease.context.signal?.addEventListener('abort', stop, { once: true });
    watch.task = (async () => {
      if (!current()) throw failure('UNAUTHENTICATED', 'Process authorization changed');
      const result = await this.deps.checked(lease, lease.conversations.observeLiveProcess(lease.context, ref,
        { onSnapshot: value => { queue = queue.then(() => consume(value)).catch(error); }, onError: error }));
      if (current()) subscription = result; else result.unsubscribe(); await queue;
    })().catch(reason => { stop(); throw reason; });
    return watch.task;
  }
}
