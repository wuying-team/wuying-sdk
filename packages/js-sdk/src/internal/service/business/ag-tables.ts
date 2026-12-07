import { BusinessError } from './common';
import type { ReplicaRow } from './ports';

/** Materialized read replicas of the Store export; Hub never writes these stores. */
export const agTables = ['conversations', 'agent_session', 'turns', 'turn_items', 'permissions',
  'conversation_artifacts', 'attachments', 'conversation_member', 'conversation_messages'] as const;
export type AGTable = typeof agTables[number];
const types: Record<string, AGTable> = {
  conversation: 'conversations', agent_session: 'agent_session', turn: 'turns',
  text_delta: 'turn_items', text_final: 'turn_items', turn_item: 'turn_items', user_message: 'turn_items',
  reasoning: 'turn_items', interaction_card: 'turn_items', error: 'turn_items', interjection: 'turn_items',
  permission: 'permissions', file: 'conversation_artifacts', attachment: 'attachments',
  conversation_member: 'conversation_member', conversation_message: 'conversation_messages',
};
export const agIndexes = ['conversation_id', 'root_conversation_id', 'turn_id', 'member_id', 'agent_id', 'status', 'name'] as const;
export interface ArchiveRow extends ReplicaRow { id: string; partition: string }
export interface AGRow extends Record<string, unknown> {
  _sync: { partition: string; sourcePartition: string; runtimeId: string; installationId: string; archiveId: string; key: string; version: string; deleted: boolean;
    wire: Record<string, unknown>; payloadKeys: string[]; liveCoverage?: ReplicaRow['liveCoverage'] };
}
export function tableFor(row: ReplicaRow): AGTable | undefined {
  const type = String(row.data.DataType);
  return row.table === 'native_outbox' && row.data.Source === 'store' && Object.hasOwn(types, type) ? types[type] : undefined;
}
export function materialize(row: ArchiveRow): { table: AGTable; row: AGRow } | undefined {
  const table = tableFor(row); if (!table) return;
  let p: Record<string, unknown>;
  try { p = JSON.parse(String(row.data.Payload)); }
  catch { throw new BusinessError('PROTOCOL_ERROR', 'Invalid Store table payload'); }
  if (!p || typeof p !== 'object' || Array.isArray(p) || Object.hasOwn(p, '_sync')) throw new BusinessError('PROTOCOL_ERROR', 'Invalid Store table row');
  if (p.op !== undefined && p.op !== 'upsert' && p.op !== 'delete') throw new BusinessError('PROTOCOL_ERROR', 'Unsupported Store table operation');
  const primary = table === 'agent_session' || table === 'conversations' ? p.conversation_id
    : table === 'turns' ? p.turn_id : table === 'turn_items' ? p.msg_id : table === 'permissions' ? p.permission_id
    : table === 'conversation_artifacts' ? p.artifact_id : table === 'attachments' ? p.attachment_id
    : table === 'conversation_member' ? p.member_id : p.id;
  const id = primary ?? p.entity_key ?? row.data.EntityKey;
  if (typeof id !== 'string' || !id) throw new BusinessError('PROTOCOL_ERROR', 'Missing Store table primary key');
  const { Payload: _payload, ...wire } = row.data;
  const fields: Record<string, unknown> = { ...p };
  // Keep export aliases as well as AG column names; never invent missing columns.
  if (table !== 'agent_session') fields.id = id;
  if (table === 'conversation_member' && p.agent_identity_id !== undefined) fields.agent_id = p.agent_identity_id;
  if (table === 'permissions') {
    if (p.lifecycle_status !== undefined) fields.status = p.lifecycle_status;
    if (p.delivery_status !== undefined) fields.delivery_state = p.delivery_status;
    if (p.action !== undefined) fields.outcome = p.action;
  }
  const [source] = JSON.parse(row.partition), [tenantId, userId, runtimeId, installationId] = JSON.parse(source);
  return { table, row: { ...fields, _sync: { partition: JSON.stringify([tenantId,userId]), sourcePartition: row.partition, runtimeId, installationId, archiveId: row.id, key: row.key,
    version: row.version, deleted: !!row.deleted || p.op === 'delete', wire, payloadKeys: Object.keys(p), liveCoverage: row.liveCoverage } } };
}
/** Existing DTO mapping consumes normalized exports, now rebuilt from indexed table fields. */
export function exported(row: AGRow): ReplicaRow {
  const m = row._sync, payload = Object.fromEntries(m.payloadKeys.map(k => [k, row[k]]));
  return { table: 'native_outbox', key: m.key, version: m.version,
    data: { ...m.wire, Payload: JSON.stringify(payload) }, deleted: m.deleted && payload.op !== 'delete', liveCoverage: m.liveCoverage };
}
export function createAGTables(db: IDBDatabase) {
  for (const table of agTables) {
    const primary = table === 'agent_session' ? 'conversation_id' : 'id';
    // Runtime and installation are query/provenance fields, never physical ownership boundaries.
    const store = db.createObjectStore(table, { keyPath: ['_sync.partition', primary] });
    store.createIndex('partition', '_sync.partition');
    store.createIndex('sourcePartition', '_sync.sourcePartition');
    store.createIndex('runtime', ['_sync.partition', '_sync.runtimeId']);
    store.createIndex('archiveId', '_sync.archiveId');
    for (const field of agIndexes) store.createIndex(field, ['_sync.partition', field]);
  }
}
export async function syncAGRow(tx: IDBTransaction, row: ArchiveRow): Promise<void> {
  const mapped = materialize(row); if (!mapped) return;
  tx.objectStore(mapped.table).put(mapped.row);
}
