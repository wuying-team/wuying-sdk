/**
 * Public type surface of the relay link (中继链路) SDK.
 *
 * This module is dependency-free on purpose: it must stay usable from a browser
 * bundle (no node:crypto / node:fs / legacy IM imports) and it is the shape that
 * `src/internal/integrate/agentim/relay/index.ts` re-exports.
 *
 * Field names and closed value sets follow the frozen wire contract in
 * `testdata/protocol/schema/*.json` (relay/v1).
 */

/** Any legal JSON value. `false`, `0`, `""` and `null` are all real values, never "missing". */
export type JSONValue = null | boolean | number | string | JSONValue[] | { [key: string]: JSONValue };

export type PeerKind = 'human' | 'desktop';
export type RelayMode = 'sync' | 'async';
export type TimeoutPolicy = 'continue' | 'cancel';

/** External admission fact. Never derived from a transport write or a missing ACK. */
export type Acceptance = 'not_accepted' | 'accepted' | 'unknown';
/** External execution fact. Async acceptance never implies `succeeded`. */
export type Execution = 'not_started' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';
export type WaiterState = 'waiting' | 'completed' | 'failed' | 'timed_out' | 'cancelled' | 'disconnected';
/** Published cancel fact. `requested` is an intent, not a confirmed cancellation. */
export type CancelState = 'none' | 'requested' | 'confirmed' | 'too_late' | 'unknown';
/** Reply to a cancel intent, correlated by frameId. */
export type CancelAckState = 'requested' | 'not_started' | 'already_finished' | 'unknown';
/** Execution fact reported by the receiving SDK for a cancel. */
export type CancelResultState = 'cancelled' | 'too_late' | 'unknown';

export type ConnectionState = 'idle' | 'connecting' | 'authenticating' | 'connected' | 'reconnecting' | 'closed';

export const RELAY_ERROR_CODES = [
  'LOCAL_OFFLINE',
  'PEER_OFFLINE',
  'UNAUTHORIZED',
  'INVALID_ARGUMENT',
  'DATA_TOO_LARGE',
  'REQUEST_CONFLICT',
  'BUSY',
  'ACCEPT_TIMEOUT',
  'RESPONSE_TIMEOUT',
  'CONNECTION_LOST',
  'REMOTE_HANDLER_NOT_FOUND',
  'REMOTE_ERROR',
  'INTERNAL_ERROR',
  'UNSUPPORTED_VERSION',
  'PROTOCOL_ERROR',
  'TARGET_NOT_FOUND',
  'FORBIDDEN',
  'REQUEST_EXPIRED',
  'REQUEST_STATE_LOST',
  'REQUEST_IN_PROGRESS',
  'CANCELLED',
  'CLIENT_CLOSED',
  'STORAGE_UNAVAILABLE',
] as const;

/** Closed error code set of `schema/common.json#/$defs/ErrorCode`. */
export type RelayErrorCode = typeof RELAY_ERROR_CODES[number];

/** Normalized wire error object (`error` inside a response / error frame / query result). */
export interface RelayErrorData {
  code: RelayErrorCode;
  message: string | null;
  remoteCode: string | null;
  acceptance: Acceptance;
  execution: Execution;
  data: JSONValue;
}

/** Snapshot handed to the SDK on every connect / reconnect. The SDK never stores it beyond the handshake. */
export interface IMCredential {
  /** Optional legacy declaration. IM derives the identity from the verified token. */
  userId?: string;
  /** Optional legacy declaration, checked against the verified token when supplied. */
  platformId?: number;
  token: string;
}

/** Async (cancellable) credential source. Failure makes the connection fail; there is no anonymous fallback. */
export type CredentialsProvider = (signal: AbortSignal) => Promise<IMCredential> | IMCredential;

/** Timing/behaviour overrides. Production code should not need any of these. */
export interface RelayTiming {
  heartbeatMs: number;
  presenceLeaseMs: number;
  writeTimeoutMs: number;
  initialBackoffMs: number;
  maxBackoffMs: number;
  helloWaitMs: number;
  outboundQueueFrames: number;
  outboundQueueBytes: number;
  /** Bound for waiting on `response_ack` before an inbound slot is released. */
  responseAckTimeoutMs: number;
  /**
   * Bounded retransmissions of the identical response when `response_ack` does
   * not arrive. Mirrors the Go client budget (2 extra attempts). Exhausting it
   * is reported as a local error, never as a business outcome.
   */
  responseAckRetries: number;
  /** Delay between identical-response retransmissions. */
  responseRetryBackoffMs: number;
  /** Local network bound for control calls (`cancel`, `getRequest`, `getHistory`). */
  controlTimeoutMs: number;
}

/** Test/advanced injection points (kept out of the documented constructor contract). */
export interface RelayAdvancedOptions {
  /** 默认自动协商内存投递；false 用于保留旧链路的受控对照。 */
  memoryDelivery?: boolean;
  /** 可选异步中继诊断；回调必须非阻塞，不包含消息正文。 */
  relayDiagnostics?: (event: import('./request-diagnostics').RelayRequestDiagnostic) => void;
  /** WebSocket implementation factory. Defaults to `globalThis.WebSocket`. */
  webSocketFactory?: (url: string) => unknown;
  now?: () => number;
  monotonicNow?: () => number;
  newId?: () => string;
  random?: () => number;
  timing?: Partial<RelayTiming>;
  /** Total inbound capacity announced in `hello.inboundCapacity` (default 64, max 256). */
  inboundCapacity?: number;
  /** 旧协议或无源凭据投递的本地防重上限（默认1024），不限制已保护来源的累计完成数。 */
  inboundDedupMax?: number;
  /** Local dedup lifetime, must match the request `dedupExpiresAt` lifetime (default 24h). */
  dedupTtlMs?: number;
}

export interface RelayOptions {
	/** 本 Client 请求及 handler 结果的发送上限；默认 10 MiB，只能调小。落库仍限 1 MiB。 */
	maxDataBytes?: number;
	/** 可选产品接入方；不用于生成实例 ID 或鉴权。 */
	clientId?: string;
  /** `wss://<relay-host>/relay/v1/ws`. Plain `ws://` is only accepted for loopback with `allowInsecureLoopback`. */
  url: string;
  peerKind: PeerKind;
  credentials: CredentialsProvider;
  /** Stable per client instance, reused across reconnects. Defaults to one generated id per instance. */
  clientInstanceId?: string;
  /** 初始网络确认（queued 或 ACK）的等待上限，同步/异步均默认 10000ms。 */
  acceptTimeoutMs?: number;
  /** Bounded concurrent business handlers. Default 8, max 64. */
  handlerConcurrency?: number;
  allowInsecureLoopback?: boolean;
  advanced?: RelayAdvancedOptions;
}

export interface SendOptions {
  /** Optional caller supplied id: 1..128 bytes of `[A-Za-z0-9._:-]`. Generated as UUID v4 when absent. */
  requestId?: string;
  targetUserId: string;
  data: JSONValue;
  persist?: boolean;
  allowHistoryPull?: boolean;
}

export interface RequestOptions extends SendOptions {
  /** Total sync business deadline, 1000..120000. Default 30000. Measured by IM from first receipt. */
  timeoutMs?: number;
  /** `cancel` (default) stops the not-yet-started delivery; `continue` lets the target finish. */
  timeoutPolicy?: TimeoutPolicy;
}

export interface CallOptions {
  signal?: AbortSignal;
}

export type RelayPresenceState = 'online' | 'offline' | 'unknown';
export interface RelayPresenceSnapshot {
  checkedAtMs: number;
  states: { userId: string; state: RelayPresenceState }[];
}

/** Synchronous business result. `persisted` describes this response only; admission is a separate fact. */
export interface RelayResult {
  requestId: string;
  groupId: string | null;
  senderUserId: string | null;
  deliveryId: string | null;
  status: 'completed' | 'failed';
  persisted: boolean;
  acceptedAt: number | null;
  data: JSONValue;
  error: RelayErrorData | null;
}

/** Async admission receipt. `accepted` proves admission only; it never means executed. */
export interface SendReceipt {
  requestId: string;
  groupId: string | null;
  acceptedAt: number;
  dedupExpiresAt: number;
  persisted: boolean;
}

export interface RequestState {
  requestId: string;
  groupId: string | null;
  lookup: 'found' | 'unknown_or_expired';
  acceptance: Acceptance;
  execution: Execution;
  waiterState: WaiterState;
  cancelState: CancelState;
  dedupExpiresAt: number | null;
  /** 原链路/持久化请求可返回已保存正文；内存模式只保存摘要，不能据此恢复正文或补执行业务。 */
  result: RequestStateResult | null;
}

/** A recorded business response as returned by a state query. */
export interface RequestStateResult {
  requestId: string;
  deliveryId: string;
  groupId: string;
  senderUserId: string;
  status: 'completed' | 'failed';
  persisted: boolean;
  acceptedAt?: number;
  data: JSONValue;
  error: RelayErrorData | null;
}

/** Answer to a cancel intent. `cancelled` is never reported here: proof travels in `cancel_result`. */
export interface CancelAck {
  requestId: string;
  cancelState: CancelAckState;
}

export interface HistoryRecord {
  seq: string;
  direction: 'outgoing' | 'incoming';
  recordType: 'request' | 'response';
  requestId: string;
  senderUserId: string | null;
  createdAt: number;
  expiresAt: number | null;
  allowHistoryPull: boolean;
  persisted: boolean | null;
  status: 'completed' | 'failed' | null;
  error: RelayErrorData | null;
  data: JSONValue;
}

export interface HistoryPage {
  groupId: string;
  records: HistoryRecord[];
  /**
   * `null` ends the scan. A non-null cursor with an empty `records` array means the page
   * budget was consumed and the caller must keep paging.
   */
  nextCursor: string | null;
  snapshotMaxSeq: string;
}

export interface HistoryQuery {
  groupId: string;
  /** `null`/absent starts a new scan and freezes the snapshot. */
  cursor?: string | null;
  /** 1..100, default 20. */
  limit?: number;
}

/** SDK 内部中继受理凭据；随原重试信封保存，业务方无须生成或修改。 */
export interface RelayRequestFence {
  sessionId: string;
  sequence: number;
}

/** Immutable request content needed to replay a request idempotently. Never contains the token. */
export interface RetryEnvelope {
  /** 内部原始路由身份，不包含恢复凭据；禁止跨模式或跨回包端点补投。 */
  deliveryMode?: 'legacy' | 'memory_wait_v1';
  returnEndpointId?: string;
  /** 内部恢复元数据；重试必须保留原值，缺省的旧信封不可补造新凭据。 */
  requestFence?: RelayRequestFence;
  requestId: string;
  issuedAt: number;
  dedupEpoch: string;
  targetUserId: string;
  mode: RelayMode;
  timeoutMs: number | null;
  timeoutPolicy: TimeoutPolicy | null;
  persist: boolean;
  allowHistoryPull: boolean;
  data: JSONValue;
}

/** Inbound synchronous request handed to `onRequest`. */
export interface RelayInboundRequest {
  requestId: string;
  deliveryId: string;
  groupId: string;
  senderUserId: string;
  targetUserId: string;
  mode: RelayMode;
  persist: boolean;
  allowHistoryPull: boolean;
  acceptedAt: number;
  /** Frozen by IM for sync deliveries; null for async. */
  deadlineAt: number | null;
  issuedAt: number;
  dedupEpoch: string;
  data: JSONValue;
}

/** Inbound asynchronous message handed to `onMessage`. */
export interface RelayInboundMessage {
  requestId: string;
  deliveryId: string;
  groupId: string;
  senderUserId: string;
  targetUserId: string;
  persist: boolean;
  allowHistoryPull: boolean;
  acceptedAt: number;
  issuedAt: number;
  dedupEpoch: string;
  data: JSONValue;
}

export interface RelayRequestContext {
  /** Cooperative cancellation. Aborted by a cancel intent or by the frozen deadline for `cancel` policy. */
  signal: AbortSignal;
  requestId: string;
  deliveryId: string;
  groupId: string;
  /** Authenticated sender of the request (the peer). */
  requesterUserId: string;
}

export type RelayRequestHandler = (
  request: RelayInboundRequest,
  context: RelayRequestContext,
) => JSONValue | Promise<JSONValue>;

export type RelayMessageHandler = (message: RelayInboundMessage) => void | Promise<void>;

/** A result that arrived after the local waiter already ended. It never re-completes the original call. */
export interface LateResponse {
  requestId: string;
  groupId: string | null;
  senderUserId: string | null;
  deliveryId: string | null;
  status: 'completed' | 'failed';
  persisted: boolean;
  data: JSONValue;
  error: RelayErrorData | null;
}

export type Unsubscribe = () => void;

/** Limits announced by the server in `welcome.limits`. */
export interface RelayLimits {
  dataBytes: number;
  frameBytes: number;
  maxSyncTimeoutMs: number;
}

export interface ConnectionInfo {
  /** 仅公开协商结果；恢复 Token 永不通过此接口返回。 */
  deliveryMode?: 'memory_wait_v1';
  returnEndpointId?: string;
  returnEndpointExpiresAt?: number;
  sessionId: string;
  userId: string;
  serverTime: number;
  dedupEpoch: string;
  limits: RelayLimits;
}
