/** INTERNAL DESIGN ONLY. Never export this module from the SDK package. Wire mapping remains provisional. */
import type { ConversationRef, Int64, Message, Item } from './unified-api.proposal';
export interface Scope {
  tenantId: string; userId: string; runtimeId: string;
  installationId: string; authGeneration: string;
}
export interface EntityKey { table: string; primaryKey: readonly string[] }
export interface LiveCoverage { conversationId: string; messageId: string; itemId: string; liveEpoch: string; epochRevision: Int64; throughSequence: Int64 }
export type RowChange<Row> =
  { op: 'upsert'; key: EntityKey; entityVersion: Int64; row: Row; liveCoverage?: LiveCoverage[] } |
  { op: 'delete'; key: EntityKey; entityVersion: Int64 };
/** Row must be a validated, authorized AG schema union; unknown wire payloads cannot enter the writer. */
export interface StoreBatch<Row> {
  scope: Scope; schemaVersion: string; streamId: string; batchId: string;
  predecessor: string | null; checkpoint: string;
  phase: { kind: 'incremental' } | { kind: 'snapshot'; snapshotId: string; stage: 'begin' | 'chunk' | 'end'; coveredScopes: readonly string[] };
  changes: readonly RowChange<Row>[];
}
export type LiveFrame = ConversationRef & {
  scope: Scope; turnId: string; messageId: string; itemId: string;
  liveEpoch: string; epochRevision: Int64; sequence: Int64; baseEntityVersion: Int64;
  /** Validated source metadata for a not-yet-persisted message; never synthesized from delta text. */
  messageBase?: Message;
  /** Required for rendering an item absent from store; provides source position and typed metadata. */
  itemBase?: Item;
} & ({ kind: 'text.delta'; text: string } | { kind: 'text.replace'; text: string } | { kind: 'end' });
export interface PushIngress<Row> {
  /** Resolves only after durable application/staging. Transport confirmation follows resolution. */
  acceptStore(batch: StoreBatch<Row>): Promise<void>;
  acceptLive(frame: LiveFrame): Promise<void>;
  setStatus(scope: Scope, state: { phase: 'initializing' | 'ready' | 'stale' | 'resyncing' | 'unavailable'; coverage: 'partial' | 'complete' }): Promise<void>;
  revoke(scope: Scope): Promise<void>;
}
export interface SyncControl {
  resume(scope: Scope, streamId: string, checkpoint: string | null): Promise<void>;
  requestSnapshot(scope: Scope, scopes: readonly string[]): Promise<void>;
  requestReplacement(scope: Scope, ref: ConversationRef, itemId: string): Promise<void>;
}
export interface PushWireAdapter<Row> {
  start(ingress: PushIngress<Row>, signal: AbortSignal): Promise<void>;
  readonly control: SyncControl;
  close(): Promise<void>;
}
