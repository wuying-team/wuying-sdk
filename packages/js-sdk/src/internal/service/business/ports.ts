import type * as M from '../../../model/business';
export interface Scope { tenantId: string; userId: string; runtimeId: string; installationId: string; authGeneration: string }
export const accountKey = (s: Pick<Scope, 'tenantId' | 'userId'>): string => JSON.stringify([s.tenantId, s.userId]);
// Transport source identity, not a user visibility boundary.
export const scopeKey = (s: Scope): string => JSON.stringify([s.tenantId, s.userId, s.runtimeId, s.installationId]);
export interface LiveCoverage { conversationId: string; messageId: string; itemId: string; epoch: string; epochRevision: string; through: string; baseline?: { table: string; key: string; version: string; data: Record<string, unknown> } }
export interface ReplicaRow { table: string; key: string; version: string; data: Record<string, unknown>; deleted?: boolean; liveCoverage?: LiveCoverage[] }
export type Change = { op: 'upsert'; row: ReplicaRow; coverage?: LiveCoverage[] } | { op: 'delete'; table: string; key: string; version: string };
export interface StoreBatch {
  scope: Scope; streamId: string; checkpoint: string; predecessor: string | null;
  /** Internal source-complete v2 Store baseline; never a user-supplied cursor. */
  rootReplacement?: { root: string; sourceGeneration: string; storeStream: string; coveredThrough: string; staged: {group:string;recovery:string} };
  /** Discard only superseded recovery staging inside the begin transaction. */
  recoveryResetGroup?: string;
  phase: { kind: 'incremental' } | { kind: 'snapshot'; id: string; stage: 'begin' | 'chunk' | 'end'; cutoverCheckpoint?: string | null };
  changes: Change[];
}
export interface LiveFrame extends M.ConversationRef {
  scope: Scope; turnId: string; messageId: string; itemId: string; epoch: string; epochRevision: string;
  sequence: string; baseVersion: string; kind: 'replace' | 'delta' | 'end'; text?: string;
  messageBase?: M.Message; itemBase?: M.Item;
}
/** A trusted integration adapter, never supplied through the public Client configuration. */
export type ReadKind = 'conversationSummary' | 'sidebarGroups' | 'sidebarRows' | 'messageFiles' | 'storageContext' | 'composer' | 'members' | 'executions' | 'experts' | 'expertDirectory' | 'modelCatalog' | 'presentation' | 'workspaces' | 'draft.list' | 'draft.preview';
export interface Integration {
  /** Opaque current authorization identity; never expose the relay session nonce. */
  scopeGeneration?(scope:Scope):string;
  scopedProjection?(scope:Scope, projection:M.Projection, domain:'agents'|'models'|'conversation', conversationId?:string):M.Projection;
  readonly scopedReadiness?: boolean;
  /** Current visible membership admission for cached live-process hints. */
  processAccess?(scope:Scope,conversationId:string):Promise<{membershipGeneration:number}|undefined>;
  imGroupAttachment?(scope: Scope, action: 'prepare'|'attach'|'query', params: Record<string,unknown>, deadlineAt?: number): Promise<unknown>;
  groupSync?: {
    activate?(scope: Scope, conversationId: string): Promise<void>;
    list(scope: Scope): Promise<M.GroupSyncState[]>;
    sync(scope: Scope, conversationId: string): Promise<M.GroupSyncState>;
    syncGroup?(scope: Scope, groupId: string): Promise<M.GroupSyncState>;
    observe(scope: Scope, handler: (state: M.GroupSyncState) => void): () => void;
  };
  /** 只读AG目录分页；不得视为Runtime授权或触发历史下载。 */
  groupDirectory?: {
    list(runtimeId: string | undefined, query: M.GroupDirectoryQuery, signal: AbortSignal): Promise<M.GroupDirectoryPage>;
    recent?(limit: number, signal: AbortSignal): Promise<M.RecentGroup[]>;
  };
  read?(scope: Scope, kind: ReadKind, params: Record<string, unknown>, signal: AbortSignal, deadlineAt?: number): Promise<unknown>;
  conversationHistory?: {
    resolve(req:M.ConversationReadQuery,signal:AbortSignal):Promise<M.ConversationReadBinding>;
    list(req:M.ConversationHistoryQuery,signal:AbortSignal):Promise<M.Snapshot<M.ConversationHistory>>;
    observe(req:M.ConversationHistoryQuery,changed:()=>void,signal:AbortSignal):Promise<()=>void>;
  };
  directory?: import('./runtime-directory').RuntimeDirectory;
  connectRuntime?(runtimeId: string, signal: AbortSignal): Promise<Scope>;
  initializeRuntime?(scope: Scope): Promise<void>;
  recipe: import('./view').ProjectionRecipe;
  ready(signal: AbortSignal): Promise<{ principal: { tenantId: string; userId: string }; scopes: Scope[] }>;
  start(sink: PushSink, signal: AbortSignal): Promise<void>;
  command: CommandPort;
  close(): Promise<void>;
}
export interface PushSink {
  /** 已知会话只唤醒该会话；缺省仍是 Runtime 全域失效，保留权限/目录变更边界。 */
  invalidate?(scope:Scope, conversationIds?:readonly string[]):void;
  summaryInvalidated?(scope:Scope):void;
  /** Authorized public execution hints only; never participate in durable receipt/checkpoint apply. */
  process?(scope: Scope, input: import('./live-process').ProcessInput): void;
  reactivate(runtimeId: string): Promise<void>;
  checkpoint(scope: Scope, streamId: string): Promise<string | null>;
  rows(scope: Scope, table: string, conversationId?:string): Promise<ReplicaRow[]>;
  /** 只读取当前账户/Runtime/根会话内的消息锚点，不加载整个历史归档。 */
  presentationMessage?(scope:Scope,conversationId:string,messageId:string):Promise<M.Message|undefined>;
  store(batch: StoreBatch): Promise<void>;
  /** Bounded Hub/recovered interaction display hints; never advance durable checkpoints. */
  preview?(scope: Scope, rows: ReplicaRow[]): void;
  /** Read the same authorized, unexpired hints used by the display projection. */
  previewRows?(scope: Scope, table: string): ReplicaRow[];
  live(frame: LiveFrame): Promise<void>;
  status(scope: Scope, status: Pick<M.Projection, 'phase' | 'coverage'>): void;
  revoke(scope: Scope): void;
}
export interface CommandRequest { key: string; traceId: string; scope: Scope; kind: CommandKind; params: Record<string, unknown>; /** Ephemeral effective call deadline; never part of the RPC body or durable intent. */ deadlineAt?: number }
export type CommandKind = 'conversation.create' | 'conversation.pin' | 'conversation.rename' | 'conversation.configure' | 'conversation.setOption' | 'conversation.archive' | 'conversation.unarchive' |
  'member.add' | 'member.update' | 'member.remove' | 'message.send' | 'workspace.create' | 'turn.cancel' | 'turn.steer' | 'execution.cancel' | 'interaction.permission' | 'interaction.question' | 'interaction.refresh' | 'attachment.stage' | 'attachment.discard' | 'attachment.access' | 'draft.stage' | 'draft.commit' | 'draft.discard';
export type CommandResult = { state: 'accepted' | 'unknown' } | { state: 'succeeded'; result: unknown } | { state: 'failed'; code: M.ErrorCode; failureEffect?: M.CommandReceipt['failureEffect']; retryable?: boolean };
export interface CommandPort {
  /** Trusted admission metadata for durable question receipt lookup. No answer bodies. */
  prepareQuestion?(scope: Scope, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  execute(req: CommandRequest, signal: AbortSignal): Promise<CommandResult>;
  query(scope: Scope, key: string, signal: AbortSignal, recovery?: { kind: string; params: Record<string, unknown> }): Promise<CommandResult>;
}
export class PendingIntegration implements Integration {
  recipe = { decode: (): never => { throw new Error("Production export recipe is not installed"); } };
  command: CommandPort;
  constructor() {
    const unavailable = async (): Promise<never> => { const { BusinessError } = await import('./common'); throw new BusinessError('SYNC_NOT_READY', 'The production AG push and command adapters have not been connected'); };
    this.command = { execute: unavailable, query: unavailable }; this.ready = unavailable;
  }
  ready: Integration['ready'];
  async start() {}
  async close() {}
}
