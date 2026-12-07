/**
 * Internal type surface of the Agent IM message transport (agmsg/v1).
 *
 * Web only: this module must stay free of node builtins, the legacy OpenIM
 * client and the package root entry. Field names and closed value sets follow
 * the frozen wire contract `test/agmsg/protocol/CONTRACT.md`.
 */

/** Any legal JSON value. `false`, `0`, `""` and `null` are real values, never "missing". */
export type JSONValue = null | boolean | number | string | JSONValue[] | { [key: string]: JSONValue };

/** The two independent long connections owned by one client. */
export type AgMessageLink = 'group_message' | 'control_relay';

/**
 * Observable lifecycle state of one link. The two links transition
 * independently: a control relay that never comes up leaves the group message
 * link unaffected.
 *
 * `connecting` -> socket opening / handshake not finished
 * `authenticated` -> welcome accepted, history/backfill not finished
 * `syncing` -> initial visible-group refresh and backfill running
 * `ready` -> link usable
 * `degraded` -> the link was up and is reconnecting, or its group storage is blocked
 * `closed` -> close() ran; terminal
 */
export type AgMessageLinkState =
  | 'connecting'
  | 'authenticated'
  | 'syncing'
  | 'ready'
  | 'degraded'
  | 'closed';

export interface AgMessageLinkStatus {
  link: AgMessageLink;
  state: AgMessageLinkState;
}

/** Closed error code set of CONTRACT.md §4. The SDK never invents a code. */
export const AGMSG_ERROR_CODES = [
  'INVALID_ARGUMENT',
  'DATA_TOO_LARGE',
  'NOT_VIRTUAL_GROUP_MEMBER',
  'VIRTUAL_GROUP_CLOSED',
  'MESSAGE_CONFLICT',
  'STALE_MEMBER_REVISION',
  'PERSISTENCE_UNKNOWN',
  'NOT_FOUND',
  'UNAUTHORIZED',
  'CONFLICT',
  'UNSUPPORTED_VERSION',
  // OVERLOADED is a definite rejection of a transient publish (bounded queue
  // full), not an unknown outcome.
  'OVERLOADED',
  'INTERNAL',
] as const;

export type AgMessageErrorCode = typeof AGMSG_ERROR_CODES[number];

export type DeliveryClass = 'durable' | 'transient';

/** Phase of one stream packet. `seq` 1 must be `start`; `end` closes the stream. */
export type StreamPhase = 'start' | 'delta' | 'end';

/** Outcome fact of one publish / publish-state query. */
export type PublishState =
  | 'not_accepted'
  | 'accepted'
  | 'persisted'
  | 'unknown'
  | 'internal';

/** Frozen identity of a retryable publish; retrying re-sends the SAME clientMessageId. */
export interface PublishRetryHandle {
  clientMessageId: string;
  groupId: string;
  conversationId: string;
  deliveryClass: DeliveryClass;
  dataHash: string;
}

export interface PublishReceipt {
  groupId: string;
  conversationId: string;
  clientMessageId: string;
  serverMessageId: string;
  deliveryClass: DeliveryClass;
  /** Decimal string; null for transient and for durable publishes not yet proven persisted. */
  seq: string | null;
  persisted: boolean;
  state: PublishState;
}

export interface PublishOptions {
  /** 仅transient可用；序号和包时间由SDK冻结，调用方只提供流ID/阶段。 */
  stream?: { id: string; phase: StreamPhase };
  data: JSONValue;
  groupId?: string;
  conversationId?: string;
  /** Optional caller id (1..128 bytes). Generated when absent and then frozen locally. */
  clientMessageId?: string;
  /** Defaults to `durable`; `transient` must be requested explicitly. */
  deliveryClass?: DeliveryClass;
  /**
   * 仅durableBatch机器队列使用：封批前取消会原子移除该条并明确失败；
   * 已封批/已发出后只结束本次等待，SDK仍按队列生命周期恢复，不能撤回。
   */
  signal?: AbortSignal;
  /** 仅durableBatch机器队列使用；语义同 signal 超时。 */
  timeoutMs?: number;
}

/**
 * 机器durable动态合批配置。identityRole='machine'时缺省开启，显式false关闭；人端不启用。
 * 条数/请求字节是整个协议硬边界，配置只能收紧不能放宽。
 */
export interface DurableBatchOptions {
  /** 首条消息的短等待；0..5ms，默认2ms。有积压时不二次等待。 */
  waitMs?: number;
  /** 每批最多条数，1..32，默认32。 */
  maxItems?: number;
  /** 批次 request 的规范JSON字节上限，1..196608，默认192KiB。 */
  maxRequestBytes?: number;
  /** 本地待发条数上限，1..1024，默认1024。 */
  maxQueuedItems?: number;
  /** 本地待发规范数据字节上限，1..33554432，默认32MiB。 */
  maxQueuedBytes?: number;
  /** 本地活动群上限，1..128，默认128。 */
  maxGroups?: number;
  /** 跨群并行在途批次数上限，1..maxGroups，默认4。 */
  maxInFlightGroups?: number;
  /** 每条连接对同一未决批次最多重试次数，0..5，默认5。 */
  maxRetriesPerConnection?: number;
  /** 自动重试初始/最大退避毫秒。 */
  retryInitialBackoffMs?: number;
  retryMaxBackoffMs?: number;
  /** 本地单写租约；过期后允许另一实例以更高代际接管。 */
  claimLeaseMs?: number;
}

/** 规范化后的完整配置；所有字段都是确定值。 */
export interface NormalizedDurableBatchOptions {
  waitMs: number;
  maxItems: number;
  maxRequestBytes: number;
  maxQueuedItems: number;
  maxQueuedBytes: number;
  maxGroups: number;
  maxInFlightGroups: number;
  maxRetriesPerConnection: number;
  retryInitialBackoffMs: number;
  retryMaxBackoffMs: number;
  claimLeaseMs: number;
}

/** One durable record as delivered to the app. */
export interface DurableMessage {
  groupId: string;
  /** Decimal string, monotonically increasing per group. */
  seq: string;
  messageId: string;
  clientMessageId: string;
  senderUserId: string;
  data: JSONValue;
  /**
   * True when this record is a self-published durable message merged from its
   * persisted receipt. No remote delivery is faked and the handler is not
   * invoked for local-origin records.
   */
  localOrigin: boolean;
}

/** One transient record as delivered to the app. Never written to the durable inbox. */
export interface TransientMessage {
  groupId: string;
  messageId: string;
  clientMessageId: string;
  senderUserId: string;
  data: JSONValue;
}

export type DurableHandler = (message: DurableMessage) => void | Promise<void>;
export type TransientHandler = (message: TransientMessage) => void | Promise<void>;

/** A delivery dispatched by `onDelivery`. */
export interface DeliveryMessage {
  deliveryClass: DeliveryClass;
  groupId: string;
  messageId: string;
  clientMessageId: string;
  senderUserId: string;
  /** Decimal string for durable, null for transient. */
  seq: string | null;
  data: JSONValue;
  /** Only meaningful for durable local-origin merges. */
  localOrigin: boolean;
  /** Present on a newly received durable frame after local visible-group verification. */
  verifiedConversationId?: string;
  /** Present on transient frames carrying stream replay metadata. */
  stream?: StreamMetadata;
}

export type DeliveryHandler = (message: DeliveryMessage) => void | Promise<void>;

/** Wire stream metadata of one publish/delivery. `seq`/`issuedAtMs` are SDK-filled. */
export interface StreamMetadata {
  id: string;
  phase: StreamPhase;
  /** Decimal string from 1, contiguous per stream; nothing durable is derived from it. */
  seq: string;
  issuedAtMs: number;
}

/* -------------------------------------------------------------------------- */
/* Stream replay events (opaque payloads; the SDK never parses them)           */
/* -------------------------------------------------------------------------- */

/** One opaque stream packet as delivered to the app. `data` is never parsed. */
export interface StreamDeliveryPacket {
  groupId: string;
  senderUserId: string;
  streamId: string;
  seq: string;
  phase?: StreamPhase;
  issuedAtMs?: number;
  messageId: string;
  clientMessageId: string;
  data: JSONValue;
  /** True when the packet was served from a `stream_history` replay, not a live delivery. */
  replayed: boolean;
}

/** closed 表示接收端已补齐已知结束水位；truncated 明确表示 minSeq 之前的数据已丢失。 */
export type StreamLifecycleStatus = 'closed' | 'truncated' | 'not_found';

export type StreamEvent =
  | { type: 'packet'; packet: StreamDeliveryPacket }
  | { type: 'lifecycle'; groupId: string; senderUserId: string; streamId: string; status: StreamLifecycleStatus };

export type StreamEventHandler = (event: StreamEvent) => void;

/** One stream state as reported by `stream_list`/`stream_state`/`stream_history`. */
export interface StreamState {
  groupId: string;
  senderUserId: string;
  streamId: string;
  status: 'active' | 'closing' | 'closed' | 'truncated' | 'not_found';
  minSeq: string;
  maxSeq: string;
  updatedAtMs: number;
  expiresAtMs: number;
}

export interface StreamListResult {
  streams: StreamState[];
  nextCursor: string;
}

export interface StreamHistoryPage {
  state: StreamState;
  records: StreamDeliveryPacket[];
  nextAfterSeq: string;
  more: boolean;
}

export interface StreamPublishOptions {
  groupId: string;
  streamId: string;
  phase: StreamPhase;
  /** Opaque payload; canonical JSON object, ≤ 32 KiB, never inspected by the SDK. */
  data: JSONValue;
  /** Optional caller id; a retry with the same id must repeat identical metadata/data. */
  clientMessageId?: string;
}

export interface HistoryQuery {
  groupId: string;
  /** Decimal string; exclusive lower bound. Defaults to the local received watermark. */
  afterSeq?: string;
  /** 1..500, default 20. */
  limit?: number;
}

export interface HistoryRecord {
  seq: string;
  messageId: string;
  clientMessageId: string;
  senderUserId: string;
  data: JSONValue;
}

export interface HistoryPage {
  groupId: string;
  records: HistoryRecord[];
  snapshotMaxSeq: string;
  nextAfterSeq: string;
  more: boolean;
}

/** One visible virtual group projection. `localState` is a local storage fact. */
export interface VisibleGroup {
  /** 权威AG用户归属，不由业务conversationId推断。 */
  controllerUserId?: string;
  createdAtMs?: number;
  lastMessageAtMs?: number;
  activityAtMs?: number;
  /** 首次加入该成员代际的服务端时间，用于首次基线判定。 */
  joinedAtMs?: number;
  groupId: string;
  conversationId: string;
  conversationIdIm: string;
  /** preparing | ready | closing | closed */
  status: string;
  memberRevision: number;
  membershipGeneration: number;
  joinedAfterSeq: string;
  persistedSeq: string;
  groupName: string;
  faceURL: string;
  /**
   * `store_blocked` means the local identity/inbox storage for this group is
   * unavailable or over quota; its cursors are frozen and the link is not
   * reported ready. `ok` otherwise.
   */
  localState: 'ok' | 'store_blocked';
}

/** 一页远端群目录；hasMore 为 true 时即使本页为空也不能当作范围结束。 */
export interface DirectoryPage {
  groups: VisibleGroup[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface DirectoryBatchGroup {
  groupId: string;
  code: string;
}

export interface DirectoryBatchResult {
  groups: VisibleGroup[];
  unavailable: DirectoryBatchGroup[];
}

export interface DirectoryChange {
  t: 'group_changed';
  groupId: string;
  event: 'joined' | 'removed' | 'closed';
  membershipGeneration: number;
  memberRevision: number;
  joinedAtMs: number;
}

export interface DirectoryChangesPage {
  changes: DirectoryChange[];
  nextCursor: string;
  hasMore: boolean;
  resetRequired: boolean;
  serverTimeMs: number;
}

/** Minimal credential snapshot. Identity is derived from the verified token server-side. */
export interface AgMessageCredential {
  token: string;
  /** Optional declaration, checked against the verified welcome when supplied. */
  userId?: string;
  platformId?: number;
}

/** Async token source. A failure makes the handshake fail; there is no anonymous fallback. */
export type CredentialsProvider = (signal?: AbortSignal) => Promise<AgMessageCredential> | AgMessageCredential;

/** A human-owned AI device's control-relay reachability, never ordinary IM online status. */
export interface DevicePresence {
  userId: string;
  state: 'online' | 'offline' | 'unknown';
  /** Null when the SDK has no successful server-side check (for example on disconnect). */
  checkedAtMs: number | null;
}

/** Timing/behaviour overrides. Production code should not need any of these. */
export interface AgMessageTiming {
  heartbeatMs: number;
  presenceLeaseMs: number;
  writeTimeoutMs: number;
  helloWaitMs: number;
  reconnectInitialBackoffMs: number;
  reconnectMaxBackoffMs: number;
  outboundQueueFrames: number;
  outboundQueueBytes: number;
  /** Bound for one publish/history/call exchange. */
  acceptTimeoutMs: number;
  /** Bound for the initial visible-group refresh and backfill pass. */
  syncTimeoutMs: number;
  /** Periodic reconcile period; <= 0 disables the periodic pass. */
  reconcileIntervalMs: number;
  /** First and maximum delay between durable handler retries. */
  applyRetryMinMs: number;
  applyRetryMaxMs: number;
}

/**
 * Test/advanced injection points, deliberately outside the documented
 * constructor contract. `controlRelayUrl`/`groupMessageUrl` override the split
 * URLs only when an external proxy puts the two paths on different domains.
 */
export interface AgMessageAdvancedOptions {
  /** 中继专用诊断，异步有界投递；不影响消息同步链路。 */
  relayDiagnostics?: (event: import('../relay/request-diagnostics').RelayRequestDiagnostic) => void;
  webSocketFactory?: (url: string) => unknown;
  /** Wall-clock milliseconds. */
  now?: () => number;
  /** Monotonic milliseconds used for retry/lease math. */
  monotonicNow?: () => number;
  newId?: () => string;
  random?: () => number;
  indexedDBFactory?: unknown;
  /** Optional storage namespace; the SDK isolates business state further by verified user. */
  storageDatabaseName?: string;
  timing?: Partial<AgMessageTiming>;
  controlRelayUrl?: string;
  groupMessageUrl?: string;
}

export interface AgMessageOptions {
	/** 仅控制中继发送大小，不改变虚拟群消息/历史分页限制；默认 10 MiB。 */
	relayMaxDataBytes?: number;
	/** 可选接入方标识；未配置为 unknown，不替代 SDK 持久化的实例 ID。 */
	clientId?: string;
  /** MsgGateway address, e.g. `gateway.example.com` or `https://gateway.example.com`. */
  gateway: string;
  credentials: CredentialsProvider;
  /** 默认预加载最近5群，首群完整应用后Ready，其余群按需同步；0同默认，waitForAllGroups沿用全量等待。 */
  initialSync?: { readyGroupLimit?: number; waitForAllGroups?: boolean };
  /** 目录元数据低频对账；默认30分钟，显式非正数拒绝。 */
  directory?: { reconcileIntervalMs?: number };
  /** 显式启用stream replay_v1；缺省关闭，缺省行为与启用前完全一致。 */
  streaming?: boolean;
  /**
   * 可选身份角色；缺省human，hello/welcome与存量行为完全不变。
   * machine使用独立本地namespace、identityKind='desktop'并按需协商durableBatchMode。
   */
  identityRole?: 'human' | 'machine';
  /** 仅machine可用；不接收群消息、不做目录/热点同步，只发布。 */
  publishOnly?: boolean;
  /**
   * 仅machine可用，机器端缺省开启；durableBatch:false显式关闭。
   * 启用后durable publish进入持久有序队列，
   * 服务端未协商 ordered_v1 时在写任何批次前明确失败。
   */
  durableBatch?: boolean | DurableBatchOptions;
  advanced?: AgMessageAdvancedOptions;
}

/** 当前连接的同步进度。complete是Inbox固定快照完成，不是业务handler或UI渲染完成。 */
export interface InitialSyncProgress {
  phase: 'idle' | 'priority' | 'background' | 'complete';
  /** 冻结优先集合的群数及已满足条件的群数，不会用其他群替换失败项。 */
  priorityTotal: number;
  priorityCompleted: number;
  discoveredGroups: number;
  syncedGroups: number;
  /** 是否已完成一轮权威全量列群，与所有群消息补齐分开。 */
  discoveryComplete: boolean;
  failedGroups: string[];
  generation: number;
}

export type Unsubscribe = () => void;

export type LinkStatusHandler = (status: AgMessageLinkStatus) => void;
