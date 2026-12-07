import { sha256Hex } from '../../integrate/agentim/message/canonical';
import { BusinessError } from './common';
import { decimal, object } from './native-projection';

export const agOutboxType = 'gateway.outbox.agmessage.v1';
export interface OutboxChunk {
  type: string; machineId: string; rootConversationId: string; source: string;
  outboxId: string; sha256: string; index: number; count: number; encoding: 'base64'; data: string;
}
const fail = (): never => { throw new BusinessError('PROTOCOL_ERROR', 'Invalid AG outbox chunk'); };
const bytes = (value: string): Uint8Array => {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return fail();
  try {
    const binary = atob(value);
    const result = Uint8Array.from(binary, char => char.charCodeAt(0));
    if (result.byteLength > 18 * 1024) return fail();
    return result;
  } catch { return fail(); }
};
export function parseOutboxChunk(value: unknown): OutboxChunk {
  const data = object(value), outboxId = decimal(data.outboxId);
  if (data.type !== agOutboxType + '.chunk' || typeof data.machineId !== 'string' || !data.machineId ||
      typeof data.rootConversationId !== 'string' || !data.rootConversationId ||
      !['store', 'hub', 'agent'].includes(data.source) ||
      !/^[a-f0-9]{64}$/.test(data.sha256) ||
      !Number.isInteger(data.index) || !Number.isInteger(data.count) || data.count < 2 || data.count > 64 || data.index < 0 || data.index >= data.count ||
      data.encoding !== 'base64' || typeof data.data !== 'string' || !data.data) return fail();
  bytes(data.data);
  return { type: data.type, machineId: data.machineId, rootConversationId: data.rootConversationId, source: data.source,
    outboxId, sha256: data.sha256, index: data.index, count: data.count, encoding: 'base64', data: data.data };
}
export function chunkPrefix(groupId: string, chunk: OutboxChunk): string {
  return JSON.stringify([groupId, chunk.machineId, chunk.rootConversationId, chunk.source, chunk.outboxId, chunk.sha256]);
}
export function chunkKey(groupId: string, chunk: OutboxChunk): string { return chunkPrefix(groupId, chunk) + ':' + chunk.index; }
export function assembleOutboxChunks(chunks: readonly OutboxChunk[]): Record<string, any> {
  if (!chunks.length) return fail();
  const sorted = [...chunks].sort((a, b) => a.index - b.index), first = sorted[0];
  if (sorted.length !== first.count) return fail();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (let index = 0; index < sorted.length; index++) {
    const part = sorted[index];
    if (part.index !== index || part.machineId !== first.machineId || part.rootConversationId !== first.rootConversationId ||
        part.source !== first.source || part.outboxId !== first.outboxId || part.sha256 !== first.sha256 || part.count !== first.count) return fail();
    const decoded = bytes(part.data); size += decoded.byteLength;
    if (size > 1_000_000) return fail();
    parts.push(decoded);
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { all.set(part, offset); offset += part.byteLength; }
  if (sha256Hex(all) !== first.sha256) return fail();
  let envelope: Record<string, any>;
  try { envelope = object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(all))); }
  catch { return fail(); }
  if (envelope.type !== agOutboxType || envelope.machineId !== first.machineId || envelope.rootConversationId !== first.rootConversationId) return fail();
  const row = object(envelope.row);
  if (decimal(row.ID) !== first.outboxId || row.Source !== first.source) return fail();
  return envelope;
}
