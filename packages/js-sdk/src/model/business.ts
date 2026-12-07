import type * as W from './web-workspace';
export type * from './web-workspace';
/** Public AG business API. Transport, storage and recovery remain internal. */
export type Int64 = string;
/** timeout is milliseconds: ordinary call 1_000..120_000; stream lifetime 1_000..3_600_000. */
export interface Context { signal?: AbortSignal; timeout?: number; traceId?: string }
export interface RuntimeRef { runtimeId: string }
export interface ConversationRef extends RuntimeRef { conversationId: string }
export interface AgentRef extends RuntimeRef { agentId: string }
/** IM-only read locator. runtimeId is an authorized disambiguation hint, never an execution switch. */
export interface ConversationReadQuery { conversationId: string; runtimeId?: string }
export interface ConversationReadBinding extends ConversationReadQuery {
  groupId: string; controllerUserId: string; membershipGeneration: number; joinedAfterSeq?: string; name?: string;
}
export interface ConversationHistoryQuery extends ConversationReadQuery { groupId?: string; cursor?: string; limit?: number }
/** Full group facts are materialized before paging visible messages; all fields are read-only. */
export interface ConversationHistory extends Page<Message> {
  conversation?: Conversation; members: Member[]; turnItems: Item[]; turns: Turn[]; activities: ExecutionActivity[];
  presentations: W.MessagePresentation[];
}

export interface Subscription { unsubscribe(): void }
export interface Capability { supported: boolean; reasonCode?: string }
export interface Projection {
  /** Scoped mode only: authorized control/protocol availability, independent of catalogs/history. */
  controlReady?: boolean;
  /** Present only with explicit scoped readiness; coverage refers to this domain. */
  readinessDomain?: 'agents' | 'models' | 'conversation' | 'summaries';
  phase: 'initializing' | 'ready' | 'stale' | 'resyncing' | 'unavailable';
  coverage: 'partial' | 'complete'; generation: string; commitId?: string; viewVersion: string; statusVersion: string; lastSyncedAt?: Int64;
}
export interface Snapshot<T> { data: T; projection: Projection }
/** Shared by every public list query. Defaults to 50; valid limit is 1..100. */
export interface ReadOptions { consistency?: 'cache' | 'refresh' }
export interface ListOptions { limit?: number; cursor?: string }
export interface Page<T> { items: T[]; nextCursor: string | null; projection?: Projection }
export interface SubscriptionListener<T> { onSnapshot(value: Snapshot<T>): void; onError(error: BusinessError): void }
export type ErrorCode = 'INVALID_ARGUMENT' | 'UNAUTHENTICATED' | 'LOGIN_CHALLENGE_REQUIRED' | 'FORBIDDEN' | 'UNSUPPORTED' |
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
  /** Product role from the selected Gateway route, not inferred from its name. */
  category?: 'primary' | 'agent';
  /** Original probe reason; preserves not_installed separately from unavailable. */
  probeStatus?: string;
  capabilities: { group: Capability; modelConfig: Capability; cancel: Capability };
  presentation?: W.AgentPresentation;
  revision: Int64;
}
export interface Model extends W.ModelCapabilities { modelId: string; name: string; available: boolean; revision: Int64; providerName?: string; isDefault?: boolean }
export type Actor = { kind: 'user'; userId: string } | ({ kind: 'agent' } & AgentRef) |
  { kind: 'system' } | { kind: 'unresolved' };
export interface Sender { actor: Actor; memberId?: string; displayName?: string }
export interface Config { permissionPreset?: 'ask' | 'approve-for-me' | 'full-access'; modelId?: string; thinkingLevel?: string }
export interface EffectiveConfig {
  desired: Config; applied?: Config; revision: Int64; writeVersion?: string;
  application: 'applied' | 'pending' | 'partial' | 'failed' | 'unknown';
  errors?: { field: keyof Config; code: ErrorCode }[];
}
export interface CreateBase extends RuntimeRef { name: string; config?: Config; workspaceId?:string }
export type CreateRequest =
  (CreateBase & { mode: 'single'; agentId: string; subAgentId?: string }) |
  (CreateBase & { mode: 'group'; coordinatorAgentId?: string; members: { agentId: string; displayName?: string; modelId?: string; responsibility?: ResponsibilityPatch; clientMemberKey?: string }[] });
export interface Conversation extends ConversationRef {
  name: string; mode: 'single' | 'group'; agentId?: string; revision: Int64;
  executionState: 'idle' | 'running' | 'error' | 'unknown';
  availability: 'available' | 'unavailable' | 'unknown';
  archived: boolean; pinned: boolean; lastActivityAt: Int64;
  header?: ConversationHeaderMetadata;
  presentation?: W.ConversationPresentation;
  capabilities: { send: Capability; configure: Capability; members: Capability };
}
export interface ConversationQuery {
  /** Omit to query all cached Runtime sources of the authenticated account. */
  runtimeId?: string; search?: string;
  archive?: 'active' | 'archived' | 'all'; pin?: 'all' | 'pinned' | 'unpinned'; order?: 'activity' | 'pinned'; agentId?: string; limit?: number; cursor?: string;
}
export interface Member {
  memberId: string; actor: Actor; displayName: string; role: 'coordinator' | 'participant';
  status: 'active' | 'muted' | 'suspended' | 'removed'; modelId?: string; revision: Int64; writeVersion?: string;
  configuration?: MemberConfigurationView;
  capabilities?: { editName: Capability; editModel: Capability; editResponsibility: Capability; remove: Capability };
}
export type Block = { kind: 'text'; text: string } |
  { kind: 'attachment'; attachmentId: string; name: string; mime?: string; size?: Int64; attachmentKind?: 'image' | 'text' | 'file' | 'folder' } |
  { kind: 'tool'; toolCallId: string; name: string; status: 'running' | 'completed' | 'failed'; summary?: string } |
  { kind: 'interaction'; interactionId: string } |
  { kind: 'unsupported'; typeName: string };
export interface Message extends ConversationRef {
  messageId: string; clientMessageId?: string; turnId?: string; sender: Sender; blocks: Block[];
  state: 'pending' | 'streaming' | 'folded' | 'completed' | 'cancelled' | 'failed' | 'interrupted' | 'unknown';
  position: Int64; createdAt: Int64; revision: Int64; timing?: W.ExecutionTiming;
}
/** Public Hub execution content, grouped and deduplicated; separate from Store messages. */
export interface ExecutionActivity extends ConversationRef {
  activityId: string; turnId: string; kind: 'reasoning' | 'text' | 'tool' | 'status' | 'error';
  name: string; text: string; result?: string; state: 'running' | 'completed' | 'failed';
  scope?: 'message' | 'turn' | 'unknown'; messageId?: string; memberId?: string; canonicalItemId?: string; toolCallId?: string;
  sequence: Int64; revision: Int64; frameCount: number;
}
/** Read-only live process, independent of durable Message/Turn lifecycle. */
export interface LiveProcessItem {
  processId: string;
  /** Accepted live tool/text stream progress only; durable/recovered content cannot advance it. */
  liveProgress?: {generation:string;revision:Int64};
  sourceConversationId: string;
  /** Public execution identity. A canonical Turn is supplied only after an exact binding. */
  runId?: string;
  turnId?: string;
  scope: 'message' | 'turn' | 'unknown';
  messageId?: string;
  memberId?: string;
  canonicalItemId?: string;
  canonicalRevision?: Int64;
  /** Exact legacy public Activity identity replaced by this item, when one exists. */
  legacyActivityId?: string;
  toolCallId?: string;
  order: Int64;
  orderDomain: 'hub' | 'canonical' | 'observed';
  revision: Int64;
  state: W.PresentationItem['state'];
  kind: 'reasoning' | 'tool' | 'progress_text' | 'error';
  payload: Extract<W.ProcessPayload, {kind:'reasoning'|'tool'|'progress_text'}> | {kind:'error';text?:string};
  timing?: W.ExecutionTiming;
  coverage: W.Coverage;
}
export interface LiveProcessSnapshot extends ConversationRef {
  /** In-memory root observation epoch/watermark; not execution state or a durable cursor. */
  liveProgress?: {generation:string;revision:Int64};
  schemaVersion: '1';
  revision: Int64;
  items: readonly LiveProcessItem[];
  /** Live observation is partial; complete message ranges remain owned by MessagePresentation. */
  coverage: W.Coverage;
  /** Bounded counters only, never raw frames, parameters, output or credentials. */
  diagnostics: {received:number;accepted:number;duplicates:number;rejected:number;gaps:number;reasoning:number;tools:number;recoveries:number;limited:boolean};
}
export interface MessageQuery extends ConversationRef { cursor?: string; limit?: number }
export interface Item {
  itemId: string; turnId: string; messageId: string; blocks: Block[];
  state: 'pending' | 'streaming' | 'completed' | 'failed' | 'cancelled' | 'resolving' | 'resolved' | 'expired' | 'orphaned' | 'unknown';
  outcome?: InteractionOutcome; position: Int64; revision: Int64;
}
export interface MessageDetail { message: Message; items: Item[]; complete: boolean; nextItemCursor: string | null }
export interface SendRequest extends ConversationRef {
  text: string; clientCommandId?: string; inputParts?: W.InputPart[]; targetMemberId?: string; attachmentIds?: string[];
  /** Structured references, routed by the existing Gateway group mention contract. */
  mentions?: { memberId: string }[];
}
/** A single accepted request followed by its authoritative Turn terminal. Failed execution rejects. */
export interface MessageCompletion {
  accepted: MessageAccepted;
  turn: Turn & { state: 'completed' | 'cancelled' | 'interrupted' };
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
export interface Question { isSecret?: boolean; placeholder?: string; maxSelections?: number; allowTextWithSelection?: boolean; questionId: string; title: string; options: { optionId: string; label: string; description?: string }[]; allowText: boolean; allowMultiple: boolean; required: boolean }
export type Interaction = ConversationRef & {
  /** Store identity for stable presentation binding; interactionId remains the response ID. */
  canonicalInteractionId?: string;
  /** Equivalent response IDs, authoritative only within this exact owner/Turn/kind. */
  identityAliases?: string[];
  interactionId: string; turnId: string; state: 'pending' | 'resolving' | 'resolved' | 'expired' | 'orphaned' | 'unknown';
  outcome?: InteractionOutcome; deliveryState: 'dispatching' | 'provider_accepted' | 'delivered' | 'outcome_unknown' | 'unknown';
  title: string; revision: Int64; writeVersion?: string;
  agentId?: string; ownerConversationId?: string; expiresAt?: Int64;
  /** An explicit malformed deadline is never treated as unlimited validity. */
  validity?: 'unknown';
  unavailableReason?: 'IDENTITY_CONFLICT' | 'MISSING_AGENT' | 'EXECUTION_UNAVAILABLE' | 'DETAIL_NOT_SYNCHRONIZED' | 'AMBIGUOUS_REQUEST';
} & ({ kind: 'permission'; options: { optionId: string; label: string; kind?: string }[] } |
     { kind: 'question'; questions: Question[]; allowSkip: boolean });
export interface StagedAttachment { attachmentId: string; name: string; mime: string; size: Int64; expiresAt?: Int64 }
/** Acknowledged interaction status; pending means the final outcome still needs synchronization. */
/** Stable response identity, without question text or answers. */
export interface QuestionResponseRef extends ConversationRef {
  interactionId: string; ownerConversationId: string; turnId: string; expectedVersion: string; clientCommandId: string;
}
export interface InteractionResponse {
  interactionId: string; state: 'applied' | 'pending';
  status?: string; outcome?: InteractionOutcome; selectedOptionId?: string; resolvedAt?: Int64; isAuto?: boolean;
}
export interface AgentManager extends Pick<import('../internal/service/cloud-resources').CloudResources,
  'describeWyDrives' | 'describeWyDriveFiles' | 'getDownloadUrl' | 'deleteWyDriveFile' |
  'listAgentKnowledgeSpaces' | 'listKnowledgeFiles' | 'downloadKnowledgeFiles'> {
  listAgents: import('../manager/agent-manager').AgentManager['listAgents'];
  subscribeAgents(ctx: Context, req: RuntimeRef, observer: SubscriptionListener<Agent[]>): Promise<Subscription>;
  listAgentModels: import('../manager/agent-manager').AgentManager['listAgentModels'];
  getExpertDirectory(ctx: Context, req: RuntimeRef & { primaryAgentId: string }): Promise<Snapshot<W.ExpertDirectory>>;
  listExperts: import('../manager/agent-manager').AgentManager['listExperts'];
  getAgentModelCatalog(ctx: Context, req: AgentRef & {consistency?:'cache'|'refresh'}): Promise<Snapshot<AgentModelCatalog>>;
}
export type ResponsibilityPatch = { mode: 'override'; text: string } | { mode: 'inherit' };
export interface MemberConfigurationView {
  responsibility: { source: 'group' | 'profile' | 'none'; text?: string };
  desired: { modelId?: string; responsibility?: ResponsibilityPatch };
  applied?: { modelId?: string; responsibility?: ResponsibilityPatch };
  application: 'applied' | 'pending' | 'partial' | 'failed' | 'unknown';
}
export interface ConversationHeaderMetadata {
  workspace?: { displayPath: string; copyPath?: string; platform: 'windows' | 'macos' | 'linux' | 'unknown' };
  actions: { pin: Capability; rename: Capability; archive: Capability; copyWorkspace: Capability };
}
export interface MemberCandidate extends AgentRef {
  add: Capability; multipleIdentities: Capability;
  configurable: { displayName: Capability; model: Capability; responsibility: Capability };
}
export interface MutationOptions { mutationId: string }
export interface AgentModelCatalog { models: Model[]; defaultModelId?: string }
export interface MemberSnapshot { members: Member[]; complete: boolean; knownTotal?: number }
export interface ConversationManager {
  /** Shared per authorization/root; 50ms notifications, no durable writes or execution control. */
  subscribeLiveProcess(ctx: Context, req: ConversationRef, observer: SubscriptionListener<LiveProcessSnapshot>): Promise<Subscription>;
  prepareConversationAttachmentTarget(ctx: Context, req: ConversationRef): Promise<ConversationAttachmentTarget>;
  getMessageFiles(ctx: Context, req: MessageFilesQuery): Promise<Snapshot<MessageFilesResult>>;
  createConversation(ctx: Context, req: CreateRequest, options?: MutationOptions): Promise<W.CreatedConversation>;
  listConversationGroups: import('../manager/conversation-manager').ConversationManager['listConversationGroups'];
  subscribeConversationGroups(ctx: Context, req: W.ConversationGroupQuery, observer: SubscriptionListener<Page<W.SidebarGroup>>): Promise<Subscription>;
  listSidebarConversations: import('../manager/conversation-manager').ConversationManager['listSidebarConversations'];
  subscribeSidebarConversations(ctx: Context, req: W.SidebarRowsQuery, observer: SubscriptionListener<Page<Conversation>>): Promise<Subscription>;
  /** Metadata only; never activates or grants write authority to a cold conversation. */
  subscribeConversation(ctx:Context,req:ConversationRef,observer:SubscriptionListener<Conversation>):Promise<Subscription>;
  getMessagePresentation(ctx: Context, req: W.PresentationQuery): Promise<Snapshot<W.MessagePresentation | undefined>>;
  listActiveExecutions: import('../manager/conversation-manager').ConversationManager['listActiveExecutions'];
  subscribeActiveExecutions(ctx: Context, req: ConversationRef, observer: SubscriptionListener<W.ActiveExecutionSnapshot>): Promise<Subscription>;
  cancelExecution(ctx: Context, req: ConversationRef & { executionId: string; expectedVersion: string }): Promise<{ state: 'requested' | 'cancelled' | 'already_finished' }>;
  getComposerCapabilities(ctx: Context, req: ConversationRef & { memberId?: string }): Promise<Snapshot<W.ComposerCapabilities>>;
  getCommandReceipt(ctx: Context, req: W.CommandReceiptRef): Promise<Snapshot<W.CommandReceipt>>;
  subscribeCommandReceipt(ctx: Context, req: W.CommandReceiptRef, observer: SubscriptionListener<W.CommandReceipt>): Promise<Subscription>;
  steerTurn(ctx: Context, req: ConversationRef & { turnId: string; text: string; clientCommandId: string }): Promise<{ state: 'accepted'; turnId: string; messageId: string }>;

  setConversationPinned(ctx: Context, req: ConversationRef & { pinned: boolean }, options?: MutationOptions): Promise<ConversationRef>;
  getConversationHeaderMetadata(ctx: Context, req: ConversationRef): Promise<Snapshot<ConversationHeaderMetadata>>;
  listMemberCandidates: import('../manager/conversation-manager').ConversationManager['listMemberCandidates'];
  getMemberSnapshot(ctx: Context, req: ConversationRef & {consistency?:'cache'|'refresh'}): Promise<Snapshot<MemberSnapshot>>;
  listConversations: import('../manager/conversation-manager').ConversationManager['listConversations'];
  getConversation(ctx: Context, req: ConversationRef & ReadOptions): Promise<Snapshot<Conversation | undefined>>;
  subscribeConversations(ctx: Context, req: ConversationQuery, observer: SubscriptionListener<Page<Conversation>>): Promise<Subscription>;
  renameConversation(ctx: Context, req: ConversationRef & { name: string }, options?: MutationOptions): Promise<ConversationRef>;
  updateConversationConfig(ctx: Context, req: ConversationRef & { config: Config; expectedVersion: string }): Promise<ConversationRef>;
  /** Shell-aligned single-option command. No CAS or multi-option transaction. Read back state separately. */
  setConversationConfigOption(ctx: Context, req: ConversationRef & { optionId: 'model' | 'runtime.permissionPreset' | 'runtime.thinkingLevel'; value: string }): Promise<ConversationRef>;
  subscribeConversationConfig(ctx: Context, req: ConversationRef, observer: SubscriptionListener<EffectiveConfig>): Promise<Subscription>;
  getConversationConfig(ctx: Context, req: ConversationRef): Promise<Snapshot<EffectiveConfig>>;
  archiveConversation(ctx: Context, req: ConversationRef): Promise<ConversationRef>;
  unarchiveConversation(ctx: Context, req: ConversationRef): Promise<ConversationRef>;
  listMembers: import('../manager/conversation-manager').ConversationManager['listMembers'];
  subscribeMembers(ctx: Context, req: ConversationRef & { includeRemoved?: boolean }, observer: SubscriptionListener<Member[]>): Promise<Subscription>;
  addMember(ctx: Context, req: ConversationRef & { agentId: string; displayName?: string; modelId?: string; responsibility?: ResponsibilityPatch }, options?: MutationOptions): Promise<ConversationRef & { memberId: string }>;
  updateMember(ctx: Context, req: ConversationRef & { memberId: string; expectedVersion: string; displayName?: string; modelId?: string; responsibility?: ResponsibilityPatch }, options?: MutationOptions): Promise<ConversationRef & { memberId: string }>;
  removeMember(ctx: Context, req: ConversationRef & { memberId: string; expectedVersion: string }, options?: MutationOptions): Promise<ConversationRef & { memberId: string }>;
  sendMessage(ctx: Context, req: SendRequest): Promise<MessageAccepted>;
  sendMessageStream(ctx: Context, req: SendRequest): MessageStream;
  sendMessageAndWait(ctx: Context, req: SendRequest): Promise<MessageCompletion>;
  resolveConversationRead(ctx: Context, req: ConversationReadQuery): Promise<ConversationReadBinding>;
  listConversationHistory: import('../manager/conversation-manager').ConversationManager['listConversationHistory'];
  subscribeConversationHistory(ctx: Context, req: ConversationHistoryQuery, observer: SubscriptionListener<ConversationHistory>): Promise<Subscription>;
  listMessages: import('../manager/conversation-manager').ConversationManager['listMessages'];
  getMessageDetail(ctx: Context, req: ConversationRef & { messageId: string; itemCursor?: string; limit?: number }): Promise<Snapshot<MessageDetail | undefined>>;
  subscribeMessages(ctx: Context, req: MessageQuery, observer: SubscriptionListener<Page<Message>>): Promise<Subscription>;
  listExecutionActivity: import('../manager/conversation-manager').ConversationManager['listExecutionActivity'];
  subscribeExecutionActivity(ctx: Context, req: ConversationRef, observer: SubscriptionListener<ExecutionActivity[]>): Promise<Subscription>;
  subscribeTurn(ctx: Context, req: ConversationRef & { turnId: string }, observer: SubscriptionListener<Turn | undefined>): Promise<Subscription>;
  getTurn(ctx: Context, req: ConversationRef & { turnId: string }): Promise<Snapshot<Turn | undefined>>;
  cancelTurn(ctx: Context, req: ConversationRef & { turnId: string }): Promise<{ state: 'requested' | 'cancelled' | 'already_finished' }>;
  subscribeInteractions(ctx: Context, req: ConversationRef & { state?: 'pending' | 'all' }, observer: SubscriptionListener<Interaction[]>): Promise<Subscription>;
  refreshPendingInteractions(ctx: Context, req: ConversationRef): Promise<ConversationRef & { recovered: number }>;
  listInteractions: import('../manager/conversation-manager').ConversationManager['listInteractions'];
  /** expectedVersion fences the SDK snapshot; Gateway checks ownership and lifecycle, without a CAS field. */
  respondPermission(ctx: Context, req: ConversationRef & { interactionId: string; optionId: string; expectedVersion: string }): Promise<InteractionResponse>;
  respondQuestion(ctx: Context, req: ConversationRef & { interactionId: string; expectedVersion: string; answer: { answers: { questionId: string; optionIds: string[]; text?: string }[] } | { skip: true } }, options?: MutationOptions): Promise<InteractionResponse>;
  /** Read only; never dispatches an answer. Available only for stable mutation attempts. */
  getQuestionResponseReceipt(ctx: Context, req: QuestionResponseRef): Promise<Snapshot<W.CommandReceipt>>;
}

/** 群目录查询：conversationId为AG原始业务ID，过滤需要controllerUserId作用域。 */
export interface GroupDirectoryQuery {
  runtimeId?: string;
  cursor?: string;
  /** 1..200；默认由服务端/接入层决定。 */
  limit?: number;
  conversationId?: string;
}
export interface Group {
  /** 仅在已授权Runtime目录中能唯一关联时提供；缺失时不能猜测AG。 */
  runtimeId?: string;
  groupId: string; conversationId: string; conversationIdIm: string;
  controllerUserId: string;
  status: string; groupName: string; faceURL?: string;
  memberRevision: number; membershipGeneration: number;
  joinedAtMs?: number;
}
export interface RecentGroup extends Group {
  activityAtMs: number;
}
export interface GroupDirectoryPage {
  groups: Group[]; nextCursor: string | null; hasMore: boolean;
}
export interface GroupRef extends RuntimeRef { groupId: string }

/** 群同步状态与Conversation生命周期分离；Ready不表示其他群已经同步。 */
export interface GroupSyncState {
  groupId: string; conversationId: string; controllerUserId: string; groupName: string;
  membershipGeneration: number;
  state: 'deferred' | 'syncing' | 'ready' | 'failed' | 'revoked';
  targetSeq: string; receivedSeq: string; appliedSeq: string;
  hasUpdates: boolean; errorCode?: string;
}
export interface AttachmentManager {
  attachCloudFile(ctx: Context, req: AttachCloudFileRequest): Promise<Attachment>;
  stageDraftAttachment(ctx:Context,req:W.DraftRef & {file:Blob;name:string;uploadId:string}):Promise<StagedAttachment>;
  listDraftAttachments: import('../manager/attachment-manager').AttachmentManager['listDraftAttachments'];
  commitDraftAttachments(ctx:Context,req:W.DraftRef & {conversationId:string;attachmentIds:string[]}):Promise<W.CommittedAttachment[]>;
  discardDraftAttachments(ctx:Context,req:W.DraftRef & {attachmentIds:string[]}):Promise<{state:'discarded'}>;
  getDraftAttachmentPreview(ctx:Context,req:W.DraftRef & {attachmentId:string}):Promise<Snapshot<W.AttachmentPreview>>;
  stageAttachment(ctx: Context, req: ConversationRef & { file: Blob; name: string }): Promise<StagedAttachment>;
  /** Discard a not-yet-committed upload. Does not delete conversation history or cloud files. */
  discardAttachment(ctx: Context, req: ConversationRef & { attachmentId: string }): Promise<{ state: 'discarded' }>;
  getAttachmentAccess(ctx: Context, req: ConversationRef & { attachmentId: string; purpose: 'preview' | 'download' }): Promise<{ url: string; expiresAt: Int64 }>;
}
export interface WorkspaceManager {
  listWorkspaces: import('../manager/workspace-manager').WorkspaceManager['listWorkspaces'];
  createWorkspace(ctx:Context, req:RuntimeRef & {name:string}):Promise<W.Workspace>;
}
export interface Client {
  buildRuntimeManager(ctx: Context): Promise<import('../manager/runtime-manager').RuntimeManager>;
  buildAgentManager(ctx: Context): Promise<AgentManager>;
  buildConversationManager(ctx: Context): Promise<ConversationManager>;
  buildAttachmentManager(ctx: Context): Promise<AttachmentManager>;
  buildWorkspaceManager(ctx: Context): Promise<WorkspaceManager>;
  close(): Promise<void>;
}
export type ClientOptions =
  { authCode: string; loginToken?: never; sessionId?: never; endUserId?: never; loginRegionId?: string } |
  { loginToken: string; sessionId: string; endUserId: string; authCode?: never; loginRegionId?: string };
export interface ClientConfig {
	relayRequestDiagnostics?: boolean;
	/** 中继发送上限，默认 10 MiB，不影响群消息分页。 */
	relayMaxDataBytes?: number;
  clientId: string;
  /** 新消息链路的Ready策略：默认最近5群，显式全量等待不依赖活动索引。 */
  readinessMode?: 'legacy' | 'scoped';
  initialSync?: { readyGroupLimit?: number; waitForAllGroups?: boolean };
  /** 低频元数据对账周期，默认30分钟；不影响热点消息Ready。 */
  directory?: { reconcileIntervalMs?: number };
  /**
   * 流式回放（replay_v1）观察配置，纯附加：
   * enabled=true 才在 hello 协商 streamMode；onEvent 收到未解析的原始流事件
   * （packet 为 transient，永不进入 durable Inbox/业务解析）。
   */
  streaming?: { enabled?: boolean; onEvent?: (event: import('../internal/integrate/agentim/message/types').StreamEvent) => void };
}

/** Ordinary IM group storage coordinates; never an AGMessage virtual group. */
export type ConversationStorageContext = ConversationRef & { schemaVersion: 1 } & (
  { state: 'ready'; productType: 'AIStorage'; driveType: 'imGroup'; imGroupId: string; storageEnvironment?: 'online' | 'pre' } |
  { state: 'unbound' } |
  { state: 'unavailable'; reason: 'IM_CONTEXT_UNAVAILABLE' | 'ENVIRONMENT_UNVERIFIED' }
);

/** Explicit group preparation may create the existing ordinary IM group. */
export type ConversationAttachmentTarget = Extract<ConversationStorageContext,{state:'ready'}> & {storageConversationId:string;groupPlatform:string};
/** A completed file in the cloud drive associated with this conversation. */
export interface CloudFileRef { regionId:string; driveId:string; fileId:string; storageEnvironment?:'online'|'pre' }
/** Keep this UUID and the exact file/scope for retries after an unknown result. */
export interface AttachCloudFileRequest extends ConversationRef { clientCommandId:string; file:CloudFileRef }
export interface Attachment { attachmentId:string; name:string; mime:string; size:Int64; kind?:'image'|'text'|'file'|'folder' }

/** Web message files are loaded explicitly; old message readers perform no additional RPC. */
export interface MessageFilesQuery extends ConversationRef { messages: {messageId:string;cursor?:string}[] }
export interface MessageCloudFile { refId:string;sourceKind:'attachment'|'artifact';attachmentId?:string;name:string;size?:Int64;state:'ready'|'pending'|'unknown'|'unavailable';reason?:string;groupId?:string;regionId?:string;driveId?:string;fileId?:string }
export interface MessageFilesPage {messageId:string;files:MessageCloudFile[];resourceRevision:string;coverage:'complete';nextCursor?:string}
export interface MessageFilesResult extends ConversationRef {schemaVersion:1;messages:MessageFilesPage[]}
