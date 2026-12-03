/** DESIGN ONLY — new API, no legacy compatibility promise, not exported by the package. */
export type Int64 = string;
/** timeout is milliseconds: ordinary call 1_000..120_000; stream lifetime 1_000..3_600_000. */
export interface Context { signal?: AbortSignal; timeout?: number; traceId?: string }
export interface RuntimeRef { runtimeId: string }
export interface ConversationRef extends RuntimeRef { conversationId: string }
export interface AgentRef extends RuntimeRef { agentId: string }
export interface Subscription { unsubscribe(): void }
export interface Capability { supported: boolean; reasonCode?: string }
export interface Projection {
  phase: 'initializing' | 'ready' | 'stale' | 'resyncing' | 'unavailable';
  coverage: 'partial' | 'complete'; generation: string; commitId?: string; viewVersion: string; statusVersion: string; lastSyncedAt?: Int64;
}
export interface Snapshot<T> { data: T; projection: Projection }
export interface Page<T> { items: T[]; nextCursor: string | null }
export interface SubscriptionListener<T> { onSnapshot(value: Snapshot<T>): void; onError(error: BusinessError): void }
export type ErrorCode = 'INVALID_ARGUMENT' | 'UNAUTHENTICATED' | 'FORBIDDEN' | 'UNSUPPORTED' |
  'SYNC_NOT_READY' | 'STORAGE_UNAVAILABLE' | 'CURSOR_EXPIRED' | 'CONFLICT' | 'NOT_FOUND' |
  'RUNTIME_OFFLINE' | 'BUSINESS_REJECTED' | 'OUTCOME_UNKNOWN' |
  'CANCELLED' | 'TIMEOUT' | 'PROTOCOL_ERROR' | 'CLIENT_CLOSED';
export interface BusinessError extends Error {
  code: ErrorCode; outcome: 'not_started' | 'confirmed' | 'unknown'; retryable: boolean;
  traceId?: string;
}
export interface Runtime extends RuntimeRef {
  name: string; state: 'online' | 'offline' | 'unknown';
  capabilities: { agentQuery: Capability; conversationCreate: Capability };
}
export interface Agent extends AgentRef {
  name: string; enabled: boolean; availability: 'available' | 'unavailable' | 'unknown';
  capabilities: { group: Capability; modelConfig: Capability; cancel: Capability };
  revision: Int64;
}
export interface Model { modelId: string; name: string; available: boolean; revision: Int64 }
export type Actor = { kind: 'user'; userId: string } | ({ kind: 'agent' } & AgentRef) |
  { kind: 'system' } | { kind: 'unresolved' };
export interface Sender { actor: Actor; memberId?: string; displayName?: string }
export interface Config { permissionPreset?: 'ask' | 'approve-for-me' | 'full-access'; modelId?: string }
export interface EffectiveConfig {
  desired: Config; applied?: Config; revision: Int64; writeVersion?: string;
  application: 'applied' | 'pending' | 'partial' | 'failed' | 'unknown';
  errors?: { field: keyof Config; code: ErrorCode }[];
}
export interface CreateBase extends RuntimeRef { name: string; config?: Config }
export type CreateRequest =
  (CreateBase & { mode: 'single'; agentId: string }) |
  (CreateBase & { mode: 'group'; coordinatorAgentId?: string; members: { agentId: string; displayName?: string }[] });
export interface Conversation extends ConversationRef {
  name: string; mode: 'single' | 'group'; agentId?: string; revision: Int64;
  executionState: 'idle' | 'running' | 'error' | 'unknown';
  availability: 'available' | 'unavailable' | 'unknown';
  archived: boolean; pinned: boolean; lastActivityAt: Int64;
  capabilities: { send: Capability; configure: Capability; members: Capability };
}
export interface ConversationQuery extends RuntimeRef {
  archive?: 'active' | 'archived' | 'all'; agentId?: string; limit?: number; cursor?: string;
}
export interface Member {
  memberId: string; actor: Actor; displayName: string; role: 'coordinator' | 'participant';
  status: 'active' | 'muted' | 'suspended' | 'removed'; modelId?: string; revision: Int64; writeVersion?: string;
}
export type Block = { kind: 'text'; text: string } |
  { kind: 'attachment'; attachmentId: string; name: string; mime?: string } |
  { kind: 'tool'; toolCallId: string; name: string; status: 'running' | 'completed' | 'failed'; summary?: string } |
  { kind: 'interaction'; interactionId: string } |
  { kind: 'unsupported'; typeName: string };
export interface Message extends ConversationRef {
  messageId: string; clientMessageId?: string; turnId?: string; sender: Sender; blocks: Block[];
  state: 'pending' | 'streaming' | 'folded' | 'completed' | 'cancelled' | 'failed' | 'interrupted' | 'unknown';
  position: Int64; createdAt: Int64; revision: Int64;
}
export interface MessageQuery extends ConversationRef { cursor?: string; limit?: number }
export interface Item {
  itemId: string; turnId: string; messageId: string; blocks: Block[];
  state: 'pending' | 'streaming' | 'completed' | 'failed' | 'cancelled' | 'resolving' | 'resolved' | 'expired' | 'orphaned' | 'unknown';
  outcome?: InteractionOutcome; position: Int64; revision: Int64;
}
export interface MessageDetail { message: Message; items: Item[]; complete: boolean; nextItemCursor: string | null }
export interface SendRequest extends ConversationRef {
  text: string; targetMemberId?: string; attachmentIds?: string[];
}
export interface MessageAccepted extends ConversationRef { clientMessageId: string; messageId: string; turnId: string }
export interface Turn extends ConversationRef {
  turnId: string; messageIds: string[]; state: 'active' | 'completed' | 'cancelled' | 'failed' | 'interrupted' | 'unknown';
  errorCode?: string; revision: Int64;
}
export type StreamChunk =
  { kind: 'message'; message: Message } |
  { kind: 'text.delta'; messageId: string; turnId: string; itemId: string; sequence: Int64; delta: string } |
  { kind: 'text.replace'; messageId: string; turnId: string; itemId: string; content: string; sequence: Int64 } |
  { kind: 'turn'; turn: Turn };
export interface MessageStream extends AsyncIterable<StreamChunk> {
  readonly accepted: Promise<MessageAccepted>;
  readonly result: Promise<Turn & { state: 'completed' | 'cancelled' | 'interrupted' }>;
  cancel(ctx?: Context): Promise<{ state: 'requested' | 'cancelled' | 'already_finished' }>;
}
export type InteractionOutcome = 'approved' | 'denied' | 'replied' | 'dismissed' | 'expired' | 'cancelled' | 'auto_approved' | 'auto_denied';
export interface Question { questionId: string; title: string; options: { optionId: string; label: string }[]; allowText: boolean; allowMultiple: boolean; required: boolean }
export type Interaction = ConversationRef & {
  interactionId: string; turnId: string; state: 'pending' | 'resolving' | 'resolved' | 'expired' | 'orphaned' | 'unknown';
  outcome?: InteractionOutcome; deliveryState: 'dispatching' | 'provider_accepted' | 'delivered' | 'outcome_unknown' | 'unknown';
  title: string; revision: Int64; writeVersion?: string;
} & ({ kind: 'permission'; options: { optionId: string; label: string }[] } |
     { kind: 'question'; questions: Question[]; allowSkip: boolean });
export interface StagedAttachment { attachmentId: string; name: string; mime: string; size: Int64; expiresAt?: Int64 }
export interface AgentManager {
  listRuntimes(ctx: Context): Promise<Runtime[]>;
  subscribeRuntimes(ctx: Context, observer: SubscriptionListener<Runtime[]>): Promise<Subscription>;
  listAgents(ctx: Context, req: RuntimeRef): Promise<Snapshot<Agent[]>>;
  subscribeAgents(ctx: Context, req: RuntimeRef, observer: SubscriptionListener<Agent[]>): Promise<Subscription>;
  listAgentModels(ctx: Context, req: AgentRef): Promise<Snapshot<Model[]>>;
}
export interface ConversationManager {
  createConversation(ctx: Context, req: CreateRequest): Promise<ConversationRef>;
  listConversations(ctx: Context, req: ConversationQuery): Promise<Snapshot<Page<Conversation>>>;
  getConversation(ctx: Context, req: ConversationRef): Promise<Snapshot<Conversation | undefined>>;
  subscribeConversations(ctx: Context, req: ConversationQuery, observer: SubscriptionListener<Page<Conversation>>): Promise<Subscription>;
  renameConversation(ctx: Context, req: ConversationRef & { name: string }): Promise<ConversationRef>;
  updateConversationConfig(ctx: Context, req: ConversationRef & { config: Config; expectedVersion: string }): Promise<ConversationRef>;
  subscribeConversationConfig(ctx: Context, req: ConversationRef, observer: SubscriptionListener<EffectiveConfig>): Promise<Subscription>;
  getConversationConfig(ctx: Context, req: ConversationRef): Promise<Snapshot<EffectiveConfig>>;
  archiveConversation(ctx: Context, req: ConversationRef): Promise<ConversationRef>;
  unarchiveConversation(ctx: Context, req: ConversationRef): Promise<ConversationRef>;
  listMembers(ctx: Context, req: ConversationRef & { includeRemoved?: boolean }): Promise<Snapshot<Member[]>>;
  subscribeMembers(ctx: Context, req: ConversationRef & { includeRemoved?: boolean }, observer: SubscriptionListener<Member[]>): Promise<Subscription>;
  addMember(ctx: Context, req: ConversationRef & { agentId: string; displayName?: string; modelId?: string }): Promise<ConversationRef & { memberId: string }>;
  updateMember(ctx: Context, req: ConversationRef & { memberId: string; expectedVersion: string; displayName?: string; modelId?: string }): Promise<ConversationRef & { memberId: string }>;
  removeMember(ctx: Context, req: ConversationRef & { memberId: string; expectedVersion: string }): Promise<ConversationRef & { memberId: string }>;
  sendMessage(ctx: Context, req: SendRequest): Promise<MessageAccepted>;
  sendMessageStream(ctx: Context, req: SendRequest): MessageStream;
  listMessages(ctx: Context, req: MessageQuery): Promise<Snapshot<Page<Message>>>;
  getMessageDetail(ctx: Context, req: ConversationRef & { messageId: string; itemCursor?: string; limit?: number }): Promise<Snapshot<MessageDetail | undefined>>;
  subscribeMessages(ctx: Context, req: MessageQuery, observer: SubscriptionListener<Page<Message>>): Promise<Subscription>;
  subscribeTurn(ctx: Context, req: ConversationRef & { turnId: string }, observer: SubscriptionListener<Turn | undefined>): Promise<Subscription>;
  getTurn(ctx: Context, req: ConversationRef & { turnId: string }): Promise<Snapshot<Turn | undefined>>;
  cancelTurn(ctx: Context, req: ConversationRef & { turnId: string }): Promise<{ state: 'requested' | 'cancelled' | 'already_finished' }>;
  subscribeInteractions(ctx: Context, req: ConversationRef & { state?: 'pending' | 'all' }, observer: SubscriptionListener<Interaction[]>): Promise<Subscription>;
  listInteractions(ctx: Context, req: ConversationRef & { state?: 'pending' | 'all' }): Promise<Snapshot<Interaction[]>>;
  respondPermission(ctx: Context, req: ConversationRef & { interactionId: string; optionId: string; expectedVersion: string }): Promise<{ interactionId: string; state: 'applied' | 'pending' }>;
  respondQuestion(ctx: Context, req: ConversationRef & { interactionId: string; expectedVersion: string; answer: { answers: { questionId: string; optionIds: string[]; text?: string }[] } | { skip: true } }): Promise<{ interactionId: string; state: 'applied' | 'pending' }>;
}
export interface ResourceManager {
  stageAttachment(ctx: Context, req: ConversationRef & { file: Blob; name: string }): Promise<StagedAttachment>;
  getAttachmentAccess(ctx: Context, req: ConversationRef & { attachmentId: string; purpose: 'preview' | 'download' }): Promise<{ url: string; expiresAt: Int64 }>;
}
export interface Client {
  buildAgentManager(ctx: Context): Promise<AgentManager>;
  buildConversationManager(ctx: Context): Promise<ConversationManager>;
  buildResourceManager(ctx: Context): Promise<ResourceManager>;
  close(): Promise<void>;
}
export type ClientOptions =
  { authCode: string; loginToken?: never; sessionId?: never; endUserId?: never } |
  { loginToken: string; sessionId: string; endUserId: string; authCode?: never };
export interface ClientConfig { clientId: string }
export declare const Client: { create(options: ClientOptions, config: ClientConfig): Client };
