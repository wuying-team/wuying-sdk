import type { ConversationRef, Message, Snapshot } from '@aliyun/wuying-sdk';
import type { ChatItem, ContentPart, NormalizedToolCall } from '../../.cache/shell/src/types/chat-protocol';
import { getSDKNativeAccess } from './sdk-bridge';
import { adapterRuntimeError } from '../platform/runtime-error';
import { nativeMessageSummaryArtifacts } from './native-message-summary';
type Lease = ReturnType<typeof getSDKNativeAccess>;
type Presentation = NonNullable<Awaited<ReturnType<Lease['conversations']['getMessagePresentation']>>['data']>;
type ProcessItem = Presentation['process']['items'][number];
interface Dependencies { checked<T>(lease: Lease, result: Promise<T>): Promise<T> }
function fail(code: string, message: string): never {throw adapterRuntimeError(code, message, 'not_started');}
const number = (value: string | undefined): number | null => value !== undefined && /^(0|[1-9]\d*)$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
const status = (value: string): 'complete' | 'error' | 'cancelled' | 'streaming' => ['completed', 'folded', 'interrupted'].includes(value) ? 'complete' : value === 'failed' ? 'error' : value === 'cancelled' ? 'cancelled' : 'streaming';
const content = (blocks: Message['blocks']): {parts: ContentPart[]; partial: boolean} => ({
  parts: blocks.flatMap(block => block.kind === 'text' ? [{type: 'text' as const, text: block.text}] : []),
  partial: blocks.some(block => block.kind !== 'text'),
});
const json = (value: unknown) => value === undefined ? null : typeof value === 'string' ? value : JSON.stringify(value);

/** Recognize only the original single-bubble control cursor. It is not a
 * transcript continuation and cannot be combined with an opaque SDK cursor. */
export function originalMessageDetailId(params: Record<string, unknown>): string | undefined {
  const raw = params.itemCursor;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const cursor = raw as Record<string, unknown>;
  // A real Message ID may share the control prefix. An SDK continuation owns
  // ordinary paging and is validated by that owner, regardless of display ID.
  if (typeof cursor.opaqueCursor === 'string') return;
  if (typeof cursor.id !== 'string' || !cursor.id.startsWith('conversation-message:')) return;
  const id = cursor.id.slice('conversation-message:'.length);
  if (params.itemPageOnly !== true || cursor.position !== 0 || cursor.createdAt !== 0
    || Object.keys(cursor).some(key => !['id', 'position', 'createdAt'].includes(key))
    || !id.trim() || id !== id.trim() || id.length > 512 || /[\x00-\x1f\x7f]/.test(id)
    || params.skipDetailBound !== undefined && typeof params.skipDetailBound !== 'boolean') fail('INVALID_ARGUMENT', 'Invalid original message detail control cursor');
  return id;
}

function processItem(item: ProcessItem, turnId: string): {item?: ChatItem; partial: boolean} {
  if (!item.itemId || item.turnId !== turnId) fail('PROTOCOL_ERROR', 'Message process Turn identity mismatch');
  const base = {id: item.itemId, turn_id: turnId};
  if (item.kind !== item.payload.kind) fail('PROTOCOL_ERROR', 'Message process payload kind mismatch');
  if (item.payload.kind === 'reasoning' && item.payload.text !== undefined) return {partial: false, item: {...base, kind: 'reasoning',
    text: item.payload.text, duration_ms: number(item.timing?.durationMs), is_complete: ['completed', 'failed', 'cancelled', 'interrupted'].includes(item.state)}};
  if (item.payload.kind === 'progress_text') {
    const converted = content(item.payload.blocks);
    return {partial: converted.partial, item: {...base, kind: 'assistant_message', content: converted.parts, status: status(item.state), timestamp: number(item.timing?.startedAt) ?? 0, _messageId: item.itemId}};
  }
  if (item.payload.kind === 'tool' && item.toolCallId && item.payload.name) {
    const states: Record<string, NormalizedToolCall['status']> = {pending: 'pending', running: 'running', completed: 'complete', failed: 'error', cancelled: 'cancelled'};
    if (!states[item.state]) return {partial: true};
    return {partial: item.payload.truncated === true, item: {...base, kind: 'tool_call', tool: {id: item.toolCallId, name: item.payload.name, displayName: null,
      status: states[item.state], input: json(item.payload.input), inputPreview: null, output: json(item.payload.output), outputPreview: null,
      locations: [], isOutputTruncated: item.payload.truncated === true, startedAt: number(item.timing?.startedAt), completedAt: number(item.timing?.finishedAt), error: json(item.payload.error)}}};
  }
  if (item.payload.kind === 'error' && item.payload.text !== undefined) return {partial: false, item: {...base, kind: 'error', code: null, message: item.payload.text, recoverable: false}};
  // These public DTOs do not carry the original full artifact/interaction/
  // file-change record. Keep explicit partial coverage instead of inventing it.
  return {partial: true};
}

/** Reads only the exact SDK/Gateway-authorized product message span. There is
 * no second message store, ID alias, child-route inference or summary fallback. */
export async function readNativeMessageDetail(deps: Dependencies, lease: Lease, ref: ConversationRef, messageId: string, full: boolean) {
  const deadline = Date.now() + Math.min(30000, lease.context.timeout ?? 30000), controller = new AbortController();
  const abort = () => controller.abort(), timer = setTimeout(abort, Math.max(1, deadline - Date.now()));
  lease.context.signal?.addEventListener('abort', abort, {once: true});
  if (lease.context.signal?.aborted) abort();
  const maxItems = full ? 1600 : 120, maxBytes = full ? 4 * 1024 * 1024 : 512 * 1024;
  const items: ChatItem[] = [], ids = new Set<string>(), cursors = new Set<string>();
  let bytes = 0, cursor: string | undefined, snapshot: Snapshot<Presentation | undefined> | undefined, first: Presentation | undefined;
  let partial = false, generation: string | undefined;
  const add = (item: ChatItem) => {
    const size = new TextEncoder().encode(JSON.stringify(item)).length;
    if (items.length >= maxItems || bytes + size > maxBytes) {partial = true; return false;}
    if (ids.has(item.id)) fail('PROTOCOL_ERROR', 'Message detail repeated an Item identity');
    ids.add(item.id); bytes += size; items.push(item); return true;
  };
  try {
    for (let page = 0; page < 16; page++) {
      const remaining = deadline - Date.now();
      if (controller.signal.aborted) fail('CANCELLED', 'Message detail read authorization ended');
      if (remaining < 1000) {if (!first) fail('TIMEOUT', 'Message detail read budget expired'); partial = true; break;}
      snapshot = await deps.checked(lease, lease.conversations.getMessagePresentation({...lease.context, signal: controller.signal, timeout: remaining},
        {...ref, messageId, consistency: 'refresh', limit: Math.min(100, Math.max(1, maxItems - items.length)), ...(cursor ? {cursor} : {})}));
      if (controller.signal.aborted) fail('CANCELLED', 'Message detail read authorization ended');
      if (snapshot.projection.phase !== 'ready' || snapshot.projection.coverage !== 'complete' || !snapshot.data) fail('SYNC_NOT_READY', 'Authoritative message detail is unavailable');
      const value = snapshot.data, message = value.message;
      if (value.schemaVersion !== '1' || message.runtimeId !== ref.runtimeId || message.conversationId !== ref.conversationId
        || message.messageId !== messageId || !message.turnId || message.sender.actor.kind === 'user' || message.sender.memberId === '__user__') fail('PROTOCOL_ERROR', 'Message detail owner identity mismatch');
      if (first && (value.snapshotRevision !== first.snapshotRevision || message.turnId !== first.message.turnId || message.revision !== first.message.revision
        || snapshot.projection.generation !== generation)) fail('CURSOR_EXPIRED', 'Message detail changed during continuation');
      first ??= value; generation ??= snapshot.projection.generation;
      partial ||= value.answer.coverage.state !== 'complete' || value.process.coverage.state !== 'complete' || ['partial', 'unknown'].includes(value.answer.state);
      if (!Array.isArray(value.process.items) || value.process.items.length > 100) fail('PROTOCOL_ERROR', 'Invalid message detail process page');
      for (const process of value.process.items) {
        if (process.messageId !== messageId) fail('PROTOCOL_ERROR', 'Message detail process owner mismatch');
        const mapped = processItem(process, message.turnId); partial ||= mapped.partial;
        if (mapped.item && !add(mapped.item)) break;
      }
      const next = value.process.nextCursor;
      if (!next) break;
      if (typeof next !== 'string' || !next || cursors.has(next)) fail('PROTOCOL_ERROR', 'Message detail continuation repeated');
      if (items.length >= maxItems || bytes >= maxBytes) {partial = true; break;}
      cursors.add(next); cursor = next;
      if (page === 15) partial = true;
    }
    if (!first || !snapshot) fail('SYNC_NOT_READY', 'Message detail is unavailable');
    if (first.answer.state === 'final' || first.answer.state === 'partial') {
      if (!Array.isArray(first.answer.itemIds) || !first.answer.itemIds.length || first.answer.itemIds.some(id => typeof id !== 'string' || !id)) fail('PROTOCOL_ERROR', 'Message answer has no owner Item identity');
      const converted = content(first.answer.blocks); partial ||= converted.partial;
      add({kind: 'assistant_message', id: first.answer.itemIds[first.answer.itemIds.length - 1], turn_id: first.message.turnId!,
        content: converted.parts, status: status(first.message.state), timestamp: number(first.message.createdAt) ?? 0, _messageId: first.answer.itemIds[first.answer.itemIds.length - 1]});
    } else if (first.answer.state !== 'none') partial = true;
    for (const artifact of nativeMessageSummaryArtifacts(first.message)) {
      const id = JSON.stringify(['summary-artifact', first.message.messageId, artifact.conversationId, artifact.content]);
      if (!add({kind: 'artifact', id, turn_id: first.message.turnId!, artifact})) break;
    }
    return {chatItems: items, partial, projection: snapshot.projection, snapshotRevision: first.snapshotRevision,
      coverage: {answer: first.answer.coverage, process: first.process.coverage}};
  } finally {clearTimeout(timer); lease.context.signal?.removeEventListener('abort', abort); controller.abort();}
}
