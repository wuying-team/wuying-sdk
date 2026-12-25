/**
 * Durable local state of the ag-message entry, backed by IndexedDB through an
 * injectable factory (default `globalThis.indexedDB`).
 *
 * Atomicity rules encoded here:
 *  - `getOrCreateClientInstanceId` uses an `add`-if-absent primitive, so two
 *    tabs racing for the first start converge on one id and a restart reuses
 *    the stored id (never a fresh identity per process);
 *  - `appendDurable` writes the inbox record and advances `receivedSeq` over
 *    the contiguous chain in ONE transaction; re-appending the same seq with
 *    the same hash is an idempotent duplicate, a different hash conflicts;
 *  - `markApplied` advances `appliedSeq` in one transaction;
 *  - `cleanupGroup` atomically clears the group's inbox, both cursors and its
 *    outbound envelopes while keeping a `closed` tombstone, so an old
 *    generation can never be re-activated. No server-side business data is
 *    touched.
 *  - the installation id stays in the base database, while group/inbox/
 *    outbound state is stored under a verified-user-derived database name.
 *    Unscoped pre-release cache is left intact but never read as user data.
 */

import { canonicalHash } from './canonical';
import { AGMSG_DEFAULTS, STREAM_DEFAULTS, STREAM_SEQ_MAX } from './protocol';
import { AgMessageError, agMessageError, clientClosedError, isStorageError } from './errors';
import {
  DURABLE_BATCH_MAX_ITEMS, DURABLE_BATCH_MAX_REQUEST_BYTES, DURABLE_BATCH_VERSION,
  buildDurableBatchRequest, durableBatchRequestBytes,
  type DurableBatchEnqueueInput, type DurableBatchEnqueueResult, type DurableBatchGroupRecord,
  type DurableBatchItem, type DurableBatchLeaseRecord, type DurableBatchMetaRecord, type DurableBatchQueueRow,
  type DurableBatchRecord, type DurableBatchResultItem,
} from './durable-batch';
import type { DeliveryClass, DirectoryChange, JSONValue, StreamPhase } from './types';

/* -------------------------------------------------------------------------- */
/* Records                                                                     */
/* -------------------------------------------------------------------------- */

export interface GroupState {
  /** 活动时间是群发现元数据，不是receivedSeq/appliedSeq，不用于跳过历史。 */
  createdAtMs?: number;
  lastMessageAtMs?: number;
  activityAtMs?: number;
  groupId: string;
  conversationId: string;
  conversationIdIm: string;
  status: string;
  memberRevision: number;
  membershipGeneration: number;
  joinedAfterSeq: string;
  persistedSeq: string;
  groupRevision: number;
  profileRevision: number;
  groupName: string;
  faceURL: string;
  introduction: string;
  visible: boolean;
  updatedAtMs: number;
}

export interface GroupCursors {
  groupId: string;
  /** Highest contiguous durable seq written to the local inbox, decimal string. */
  receivedSeq: string;
  /** Highest contiguous durable seq whose handler succeeded, decimal string. */
  appliedSeq: string;
}

export interface DurableRecord {
  groupId: string;
  seq: string;
  messageId: string;
  clientMessageId: string;
  senderUserId: string;
  data: JSONValue;
  /** `sha256:<hex>` over the canonical data bytes. */
  dataHash: string;
  receivedAtMs: number;
  /** A self-published durable record merged from its persisted receipt. */
  localOrigin: boolean;
}

export interface AppendDurableResult {
  /** The seq was already present with the same hash. */
  duplicate: boolean;
  /** `receivedSeq` could not advance because the appended seq is not contiguous. */
  gap: boolean;
  /** Highest contiguous seq after the transaction. */
  receivedSeq: string;
}

export interface OutboundStreamMeta {
  id: string;
  phase: StreamPhase;
  seq: string;
  issuedAtMs: number;
}

export interface OutboundEnvelope {
  clientMessageId: string;
  groupId: string;
  conversationId: string;
  deliveryClass: DeliveryClass;
  data: JSONValue;
  dataHash: string;
  /** 原创建时间用于空群排序，不能在重连或补拉时改写成当前时间。 */
  createdAtMs: number;
  serverMessageId: string;
  /** Decimal string; null until a durable publish was confirmed persisted. */
  seq: string | null;
  persisted: boolean;
  accepted: boolean;
  state: string;
  /** Frozen stream metadata of a stream packet; a retry replays it verbatim. */
  stream?: OutboundStreamMeta;
  /** 机器durable批量本地序号；human旧记录没有该字段。 */
  durableBatchSeq?: string;
  /** 机器durable批量的本地生命周期；accepted后保留，failed允许重新入队。 */
  durableBatchState?: 'queued' | 'batched' | 'accepted' | 'failed';
}

/** Durable send state of one (groupId, streamId); stream packets never touch the inbox. */
export interface StreamSendState {
  /** `${groupId}\u0000${streamId}`; the store key. */
  key: string;
  groupId: string;
  streamId: string;
  /** Next decimal seq to allocate; `1` before the first packet. */
  nextSeq: string;
  /** `open` = accepting packets; `closed` = end accepted; `broken` = a packet failed definitively. */
  status: 'open' | 'closed' | 'broken';
  /** Allocated packet count so far; pure retention-window footprint, never blocks sending. */
  packets: number;
  /** Sum of canonical payload bytes of allocated packets; retention-window footprint only. */
  bytes: number;
  /** Set while an allocated packet awaits a definite outcome; blocks new seqs until retried. */
  unresolvedClientMessageId: string | null;
  /** Set while an ordered stream batch awaits a definite outcome (additive; keeps IndexedDB schema unchanged). */
  unresolvedClientMessageIds?: string[];
  lastClientMessageId: string;
  /** Last allocated decimal seq; `0` before the first packet. */
  lastSeq: string;
  updatedAtMs: number;
}

export interface BeginStreamPacketInput {
  groupId: string;
  streamId: string;
  phase: StreamPhase;
  /** Server-adjusted wall-clock ms frozen into the packet metadata. */
  issuedAtMs: number;
  nowMs: number;
  /** Canonical payload byte length; tracked as retention-window footprint only. */
  dataBytes: number;
  /** Envelope without the stream block; the store injects the allocated metadata. */
  envelope: OutboundEnvelope;
}

/** 增量确认后的待同步任务；重启后仍需激活并等到Ready/权威撤销才清除。 */
export interface DirectoryPendingSync {
  groupId: string;
  membershipGeneration: number;
  joinedAtMs: number;
}

/** 目录增量与低频对账的持久边界；pending 页必须在游标推进前落盘。 */
export interface DirectorySyncState {
  serverStartMs: number;
  changeCursor: string;
  reconcileCursor: string;
  reconcileStartedAtMs: number;
  lastReconcileAtMs: number;
  pending: DirectoryChange[];
  pendingCursor: string;
  /** 服务端要求重建游标；崩溃后仍须触发一次完整元数据对账。 */
  resetPending: boolean;
  /** Redis/游标长期不可用：元数据对账仍按低频运行，游标恢复后清空。 */
  rebuildRequired: boolean;
  resetAttempts: number;
  resetNotBeforeMs: number;
  /** 已确认但尚未完成消息同步/撤销的任务，跨重启恢复。 */
  pendingSync: DirectoryPendingSync[];
  /** 已完整应用过的成员代际；避免重启后把已完成的新群再次识别为首次入群。 */
  knownMemberships?: Record<string, number>;
}

export interface VisibleGroupRecord {
	controllerUserId?: string;
	joinedAtMs?: number;
  createdAtMs?: number;
  lastMessageAtMs?: number;
  activityAtMs?: number;
  groupId: string;
  conversationId: string;
  conversationIdIm: string;
  status: string;
  memberRevision: number;
  membershipGeneration: number;
  joinedAfterSeq: string;
  persistedSeq: string;
  groupName: string;
  faceURL: string;
}

export interface FreezeDurableBatchInput {
  groupId: string;
  batchId: string;
  nowMs: number;
  maxItems: number;
  maxRequestBytes: number;
}

export interface AcceptDurableBatchInput {
  groupId: string;
  batchId: string;
  batchHash: string;
  /** 已通过严格顺序/完整性校验的完整回执。 */
  items: DurableBatchResultItem[];
  nowMs: number;
}

export interface RejectDurableBatchInput {
  groupId: string;
  batchId: string;
  batchHash: string;
  nowMs: number;
}

export interface CancelDurableMessageResult {
  cancelled: boolean;
  /** 已封批/已发出，不能撤回；只结束本次等待。 */
  frozen: boolean;
  accepted: boolean;
}

/**
 * Durable ordered batch store capability. Implementations must provide all
 * mutations as one local transaction with a generation fence; missing methods
 * mean the strict batch mode cannot be negotiated.
 */
export interface DurableBatchStore extends AgMessageStore {
  claimDurableBatchWriter(ownerId: string, nowMs: number, leaseMs: number): Promise<DurableBatchLeaseRecord | null>;
  renewDurableBatchWriter(
    ownerId: string, generation: number, nowMs: number, leaseMs: number,
  ): Promise<DurableBatchLeaseRecord | null>;
  releaseDurableBatchWriter(ownerId: string, generation: number): Promise<void>;
  loadDurableBatchLease(): Promise<DurableBatchLeaseRecord | null>;
  enqueueDurableBatchMessage(
    ownerId: string, generation: number, input: DurableBatchEnqueueInput,
    limits: { maxQueuedItems: number; maxQueuedBytes: number; maxGroups: number },
    nowMs: number, leaseMs: number,
  ): Promise<DurableBatchEnqueueResult>;
  freezeDurableBatch(
    ownerId: string, generation: number, input: FreezeDurableBatchInput, nowMs: number, leaseMs: number,
  ): Promise<DurableBatchRecord | null>;
  loadDurableBatch(groupId: string): Promise<DurableBatchRecord | null>;
  listDurableBatches(): Promise<DurableBatchRecord[]>;
  listDurableBatchGroups(): Promise<DurableBatchGroupRecord[]>;
  acceptDurableBatch(
    ownerId: string, generation: number, input: AcceptDurableBatchInput, leaseMs: number,
  ): Promise<{ accepted: boolean; alreadyAccepted: boolean }>;
  rejectDurableBatch(
    ownerId: string, generation: number, input: RejectDurableBatchInput, leaseMs: number,
  ): Promise<boolean>;
  cancelQueuedDurableMessage(
    ownerId: string, generation: number, clientMessageId: string, nowMs: number, leaseMs: number,
  ): Promise<CancelDurableMessageResult>;
  pauseDurableBatchGroup(
    ownerId: string, generation: number, groupId: string, reason: string, nowMs: number, leaseMs: number,
  ): Promise<void>;
  resumeDurableBatchGroups(
    ownerId: string, generation: number, nowMs: number, leaseMs: number,
  ): Promise<string[]>;
}

export function supportsDurableBatchStore(store: AgMessageStore): store is DurableBatchStore {
  const candidate = store as Partial<DurableBatchStore>;
  // 可选Store不能只提供部分方法：握手前一次性验证完整原子能力，防止运行中才丢恢复入口。
  return [
    candidate.claimDurableBatchWriter, candidate.renewDurableBatchWriter,
    candidate.releaseDurableBatchWriter, candidate.loadDurableBatchLease,
    candidate.enqueueDurableBatchMessage, candidate.freezeDurableBatch,
    candidate.loadDurableBatch, candidate.listDurableBatches, candidate.listDurableBatchGroups,
    candidate.acceptDurableBatch, candidate.rejectDurableBatch, candidate.cancelQueuedDurableMessage,
    candidate.pauseDurableBatchGroup, candidate.resumeDurableBatchGroups,
  ].every(method => typeof method === 'function');
}

/** The full durable contract used by the client. */
export interface AgMessageStore {
	/** 完整目录基线独立于热点缓存。可选能力不破坏外部注入Store。 */
	loadDirectoryBaseline?(): Promise<VisibleGroupRecord[] | null>;
	saveDirectoryBaseline?(groups: VisibleGroupRecord[]): Promise<void>;
	/** 增量游标/待处理页/对账边界；缺失时仅当前进程可恢复。 */
	loadDirectorySyncState?(): Promise<DirectorySyncState | null>;
	saveDirectorySyncState?(state: DirectorySyncState): Promise<void>;
  getOrCreateClientInstanceId(): Promise<string>;
  /** Select durable business state only after the server verifies this user. */
  bindAuthenticatedUser(userId: string): void;
  close(): Promise<void>;
  loadGroupState(groupId: string): Promise<GroupState | null>;
  saveGroupState(state: GroupState): Promise<void>;
  cleanupGroup(groupId: string): Promise<void>;
  cleanupGroupIfGeneration?(groupId: string, generation: number): Promise<boolean>;
  loadCursors(groupId: string): Promise<GroupCursors>;
  appendDurable(record: DurableRecord): Promise<AppendDurableResult>;
  appendDurableBatch(records: DurableRecord[]): Promise<AppendDurableResult[]>;
  loadDurable(groupId: string, afterSeq: string, limit: number): Promise<DurableRecord[]>;
  markApplied(groupId: string, seq: string): Promise<void>;
  raiseCursors(groupId: string, seq: string): Promise<void>;
  saveOutbound(envelope: OutboundEnvelope): Promise<void>;
  loadOutbound(clientMessageId: string): Promise<OutboundEnvelope | null>;
  loadOutboundBatch(clientMessageIds: string[]): Promise<Map<string, OutboundEnvelope>>;
  saveVisibleGroups(groups: VisibleGroupRecord[]): Promise<void>;
  /** 新目录页原子合并，防止并发页面/标签页互相覆盖或降级成员代际。 */
  mergeDirectoryRecords?(groups: VisibleGroupRecord[]): Promise<VisibleGroupRecord[]>;
  loadVisibleGroups(): Promise<VisibleGroupRecord[]>;
	/** 流式发送状态为独立可选能力；可选方法不破坏外部注入Store。 */
	loadStreamSend?(groupId: string, streamId: string): Promise<StreamSendState | null>;
	/** Allocate one seq and persist the packet envelope in ONE transaction. */
	beginStreamPacket?(input: BeginStreamPacketInput): Promise<StreamSendState>;
	/** Allocate contiguous seqs for one ordered stream batch in ONE transaction. */
	beginStreamBatch?(inputs: BeginStreamPacketInput[]): Promise<OutboundEnvelope[]>;
	/** Persist the settled stream state and envelope in ONE transaction. */
	settleStreamPacket?(state: StreamSendState, envelope: OutboundEnvelope): Promise<void>;
	/** Persist the settled stream state and batch envelopes in ONE transaction. */
	settleStreamBatch?(state: StreamSendState, envelopes: OutboundEnvelope[]): Promise<void>;
	deleteStreamSend?(groupId: string, streamId: string): Promise<void>;
	/** 机器durable批量可选能力；缺失时严格批量模式不能启用。 */
	claimDurableBatchWriter?(ownerId: string, nowMs: number, leaseMs: number): Promise<DurableBatchLeaseRecord | null>;
	renewDurableBatchWriter?(
		ownerId: string, generation: number, nowMs: number, leaseMs: number,
	): Promise<DurableBatchLeaseRecord | null>;
	releaseDurableBatchWriter?(ownerId: string, generation: number): Promise<void>;
	loadDurableBatchLease?(): Promise<DurableBatchLeaseRecord | null>;
	enqueueDurableBatchMessage?(
		ownerId: string, generation: number, input: DurableBatchEnqueueInput,
		limits: { maxQueuedItems: number; maxQueuedBytes: number; maxGroups: number },
		nowMs: number, leaseMs: number,
	): Promise<DurableBatchEnqueueResult>;
	freezeDurableBatch?(
		ownerId: string, generation: number, input: FreezeDurableBatchInput, nowMs: number, leaseMs: number,
	): Promise<DurableBatchRecord | null>;
	loadDurableBatch?(groupId: string): Promise<DurableBatchRecord | null>;
	listDurableBatches?(): Promise<DurableBatchRecord[]>;
	listDurableBatchGroups?(): Promise<DurableBatchGroupRecord[]>;
	acceptDurableBatch?(
		ownerId: string, generation: number, input: AcceptDurableBatchInput, leaseMs: number,
	): Promise<{ accepted: boolean; alreadyAccepted: boolean }>;
	rejectDurableBatch?(
		ownerId: string, generation: number, input: RejectDurableBatchInput, leaseMs: number,
	): Promise<boolean>;
	cancelQueuedDurableMessage?(
		ownerId: string, generation: number, clientMessageId: string, nowMs: number, leaseMs: number,
	): Promise<CancelDurableMessageResult>;
	pauseDurableBatchGroup?(
		ownerId: string, generation: number, groupId: string, reason: string, nowMs: number, leaseMs: number,
	): Promise<void>;
	resumeDurableBatchGroups?(
		ownerId: string, generation: number, nowMs: number, leaseMs: number,
	): Promise<string[]>;
}

/* -------------------------------------------------------------------------- */
/* Minimal IndexedDB structural types                                          */
/* -------------------------------------------------------------------------- */

export interface IndexedDbRequestLike {
  result: unknown;
  error: unknown;
  onsuccess: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export interface IndexedDbObjectStoreLike {
  get(key: unknown): IndexedDbRequestLike;
  getAll(query?: unknown): IndexedDbRequestLike;
  add(value: unknown): IndexedDbRequestLike;
  put(value: unknown): IndexedDbRequestLike;
  delete(key: unknown): IndexedDbRequestLike;
  clear(): IndexedDbRequestLike;
}

export interface IndexedDbTransactionLike {
  objectStore(name: string): IndexedDbObjectStoreLike;
  oncomplete: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onabort: ((event: unknown) => void) | null;
  error: unknown;
  abort?(): void;
}

export interface IndexedDbDatabaseLike {
  objectStoreNames: { contains(name: string): boolean };
  createObjectStore(name: string, options: { keyPath: string }): unknown;
  transaction(names: string | string[], mode: 'readonly' | 'readwrite'): IndexedDbTransactionLike;
  close(): void;
}

export interface IndexedDbOpenRequestLike extends IndexedDbRequestLike {
  result: IndexedDbDatabaseLike;
  onupgradeneeded: ((event: unknown) => void) | null;
  onblocked: ((event: unknown) => void) | null;
}

export interface IndexedDbFactoryLike {
  open(name: string, version?: number): IndexedDbOpenRequestLike;
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

const DB_NAME = 'wuying-sdk-ag-message';
// v3只新增机器批量队列对象store；human旧数据不迁移、不改写。
const DB_VERSION = 2;
const MACHINE_BATCH_DB_VERSION = 3;
const META = 'meta';
const GROUPS = 'groups';
const CURSORS = 'cursors';
const INBOX = 'inbox';
const OUTBOUND = 'outbound';
const VISIBLE = 'visible';
const STREAMS = 'streams';
const DURABLE_QUEUE = 'durable_queue';
const DURABLE_BATCHES = 'durable_batches';
const DURABLE_GROUPS = 'durable_groups';
const INSTANCE_KEY = 'clientInstanceId';
const DURABLE_BATCH_META_KEY = 'durable-batch-meta-v1';
const DURABLE_BATCH_LEASE_KEY = 'durable-batch-lease-v1';

const STORE_NAMES = [
  META, GROUPS, CURSORS, INBOX, OUTBOUND, VISIBLE, STREAMS,
  DURABLE_QUEUE, DURABLE_BATCHES, DURABLE_GROUPS,
] as const;

export const ZERO_SEQ = '0';

export function seqIsZero(seq: string): boolean {
  return BigInt(seq) === 0n;
}

export function seqGreater(a: string, b: string): boolean {
  return BigInt(a) > BigInt(b);
}

export function seqCompare(a: string, b: string): number {
  if (a === b) return 0;
  return BigInt(a) < BigInt(b) ? -1 : 1;
}

export function nextSeq(seq: string): string {
  return (BigInt(seq) + 1n).toString();
}

function padSeq(seq: string): string {
  return seq.padStart(20, '0');
}

function inboxKey(groupId: string, seq: string): string {
  return `${groupId}\u0000${padSeq(seq)}`;
}

function streamKey(groupId: string, streamId: string): string {
  return `${groupId}\u0000${streamId}`;
}

/** 同群待发索引键；本地序号定长补零保证字节序与数值序一致。 */
function durableQueueKey(groupId: string, seq: string): string {
  return `${groupId}\u0000${padSeq(seq)}`;
}

const ZERO_DURABLE_BATCH_META: DurableBatchMetaRecord = { nextSeq: ZERO_SEQ, count: 0, bytes: 0, groups: 0 };

function defaultDurableBatchGroup(groupId: string): DurableBatchGroupRecord {
  return { groupId, count: 0, bytes: 0, paused: false, pauseReason: '', updatedAtMs: Date.now() };
}

const DURABLE_WRITER_STALE_MESSAGE = 'durable batch writer lease is stale; another instance owns the queue';

function durableWriterStale(groupId?: string): AgMessageError {
  return agMessageError('CONFLICT', DURABLE_WRITER_STALE_MESSAGE, {
    groupId: groupId ?? null,
  });
}

/** 旧代际/被接管后的写入失败；调用方必须停止调度，不能重建generation。 */
export function isDurableBatchWriterStale(error: unknown): boolean {
  return error instanceof AgMessageError && error.code === 'CONFLICT'
    && error.message === DURABLE_WRITER_STALE_MESSAGE;
}

export function defaultStreamSendState(groupId: string, streamId: string, nowMs = Date.now()): StreamSendState {
  return {
    key: streamKey(groupId, streamId),
    groupId,
    streamId,
    nextSeq: '1',
    status: 'open',
    packets: 0,
    bytes: 0,
    unresolvedClientMessageId: null,
    lastClientMessageId: '',
    lastSeq: ZERO_SEQ,
    updatedAtMs: nowMs,
  };
}

function defaultCursors(groupId: string, joinedAfterSeq = ZERO_SEQ): GroupCursors {
  return { groupId, receivedSeq: joinedAfterSeq, appliedSeq: joinedAfterSeq };
}

export function defaultGroupState(groupId: string, nowMs = Date.now()): GroupState {
  return {
    groupId,
    conversationId: '',
    conversationIdIm: '',
    status: 'ready',
    memberRevision: 0,
    membershipGeneration: 0,
    joinedAfterSeq: ZERO_SEQ,
    persistedSeq: ZERO_SEQ,
    groupRevision: 0,
    profileRevision: 0,
    groupName: '',
    faceURL: '',
    introduction: '',
    visible: true,
    updatedAtMs: nowMs,
  };
}

function storageFailure(cause: unknown, message: string): AgMessageError {
  if (cause instanceof AgMessageError && cause.storage) return cause;
  return new AgMessageError({ code: 'INTERNAL', message, storage: true, cause });
}

function requestDone<T>(request: IndexedDbRequestLike): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as T);
    request.onerror = () => reject(storageFailure(request.error, 'IndexedDB request failed'));
  });
}

function transactionDone(tx: IndexedDbTransactionLike): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(storageFailure(tx.error, 'IndexedDB transaction failed'));
    tx.onabort = () => reject(storageFailure(tx.error, 'IndexedDB transaction aborted'));
  });
}

function openDatabase(factory: IndexedDbFactoryLike, name: string, version = DB_VERSION): Promise<IndexedDbDatabaseLike> {
  return new Promise<IndexedDbDatabaseLike>((resolve, reject) => {
    let request: IndexedDbOpenRequestLike;
    try {
      request = factory.open(name, version);
    } catch (cause) {
      reject(storageFailure(cause, 'IndexedDB is unavailable'));
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: 'key' });
      if (!db.objectStoreNames.contains(GROUPS)) db.createObjectStore(GROUPS, { keyPath: 'groupId' });
      if (!db.objectStoreNames.contains(CURSORS)) db.createObjectStore(CURSORS, { keyPath: 'groupId' });
      if (!db.objectStoreNames.contains(INBOX)) db.createObjectStore(INBOX, { keyPath: 'recordKey' });
      if (!db.objectStoreNames.contains(OUTBOUND)) db.createObjectStore(OUTBOUND, { keyPath: 'clientMessageId' });
      if (!db.objectStoreNames.contains(VISIBLE)) db.createObjectStore(VISIBLE, { keyPath: 'groupId' });
      if (!db.objectStoreNames.contains(STREAMS)) db.createObjectStore(STREAMS, { keyPath: 'key' });
      // v3机器批量队列：一条消息一行，不把全部消息编码进一个增长对象。
      if (version >= MACHINE_BATCH_DB_VERSION) {
        if (!db.objectStoreNames.contains(DURABLE_QUEUE)) db.createObjectStore(DURABLE_QUEUE, { keyPath: 'key' });
        if (!db.objectStoreNames.contains(DURABLE_BATCHES)) db.createObjectStore(DURABLE_BATCHES, { keyPath: 'groupId' });
        if (!db.objectStoreNames.contains(DURABLE_GROUPS)) db.createObjectStore(DURABLE_GROUPS, { keyPath: 'groupId' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(storageFailure(request.error, 'opening IndexedDB failed'));
    request.onblocked = () => reject(storageFailure(request.error, 'opening IndexedDB is blocked'));
  });
}

function randomInstanceId(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-';
  let out = 'inst-';
  for (let i = 0; i < 32; i += 1) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

/* -------------------------------------------------------------------------- */
/* IndexedDB store                                                             */
/* -------------------------------------------------------------------------- */

export class IndexedDbAgMessageStore implements AgMessageStore {
  private readonly factory: IndexedDbFactoryLike;
  private installationDbPromise: Promise<IndexedDbDatabaseLike> | null = null;
  private dataDbPromise: Promise<IndexedDbDatabaseLike> | null = null;
  private boundUserId: string | null = null;
  private dataDatabaseName: string | null = null;
  private closed = false;
  /** 各活跃Client独立检查点；新Client从账号最近检查点及未完成登记恢复。 */
  private directoryJournalKey: string | null = null;

  constructor(
    factory: IndexedDbFactoryLike,
    private readonly databaseName = DB_NAME,
    private readonly environmentScope = '',
  ) {
    this.factory = factory;
  }

  bindAuthenticatedUser(userId: string): void {
    if (this.closed) throw clientClosedError();
    if (typeof userId !== 'string' || !userId || userId.length > 128)
      throw agMessageError('UNAUTHORIZED', 'verified user identity is unavailable');
    if (this.boundUserId !== null && this.boundUserId !== userId)
      throw agMessageError('UNAUTHORIZED', 'authenticated identity changed; create a new store');
    this.boundUserId = userId;
    // The old unscoped database remains untouched and holds only the stable
    // installation id for this SDK version. New message state is per verified
    // user; the hash avoids placing a user id in the IndexedDB name.
    this.dataDatabaseName = `${this.databaseName}-scope-${canonicalHash([this.environmentScope, userId]).slice(7)}`;
  }

  private openInstallation(): Promise<IndexedDbDatabaseLike> {
    if (this.closed) throw clientClosedError();
    if (!this.installationDbPromise) {
      this.installationDbPromise = openDatabase(this.factory, this.databaseName).catch((error: unknown) => {
        // A failed open must be retried on the next call, never cached forever.
        this.installationDbPromise = null;
        throw error;
      });
    }
    return this.installationDbPromise;
  }

  private open(): Promise<IndexedDbDatabaseLike> {
    if (this.closed) throw clientClosedError();
    if (!this.dataDatabaseName) throw agMessageError('UNAUTHORIZED', 'verified user storage is not bound');
    if (!this.dataDbPromise) {
      // 仅机器命名空间升级，人的已有v2连接和多标签页不触发versionchange/blocked。
      const version = this.environmentScope.endsWith('\u0000machine') ? MACHINE_BATCH_DB_VERSION : DB_VERSION;
      this.dataDbPromise = openDatabase(this.factory, this.dataDatabaseName, version).catch((error: unknown) => {
        this.dataDbPromise = null;
        throw error;
      });
    }
    return this.dataDbPromise;
  }

  /** Close the underlying connection (test/runtime hygiene only). */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const open = [this.installationDbPromise, this.dataDbPromise];
    this.installationDbPromise = null;
    this.dataDbPromise = null;
    for (const pending of open) {
      const db=await pending?.catch(()=>null);
      if(db&&pending===open[1]&&this.directoryJournalKey){
        try{
          const tx=db.transaction([META],'readwrite'),done=transactionDone(tx),meta=tx.objectStore(META);
          const row=await requestDone<{value:DirectorySyncState}|undefined>(meta.get(this.directoryJournalKey));
          // 未完成登记保留供重启合并恢复；完成的运行检查点可回收，最近账号检查点仍保留。
          if(!row?.value.pending?.length&&!row?.value.pendingSync?.length&&!row?.value.reconcileStartedAtMs){
            await requestDone(meta.delete(this.directoryJournalKey));
            const leases=await requestDone<{value:Record<string,number>}|undefined>(meta.get('directory-journal-leases-v1'));
            const value={...leases?.value};delete value[this.directoryJournalKey];
            await requestDone(meta.put({key:'directory-journal-leases-v1',value}));
          }
          await done;
        }catch{/* 关闭期只回收元数据，失败保留记录，不能删除业务数据。 */}
      }
      db?.close();
    }
  }

  async getOrCreateClientInstanceId(): Promise<string> {
    const db = await this.openInstallation();
    const existing = await this.readInstanceId(db);
    if (existing) return existing;
    const candidate = randomInstanceId();
    const tx = db.transaction([META], 'readwrite');
    const done = transactionDone(tx);
    try {
      await requestDone(tx.objectStore(META).add({ key: INSTANCE_KEY, value: candidate }));
      await done;
      return candidate;
    } catch (cause) {
      await done.catch(() => undefined);
      // Another tab won the race (or the write failed): only the committed id
      // may be used. Never fall back to a locally generated id.
      const winner = await this.readInstanceId(db);
      if (winner) return winner;
      throw isStorageError(cause) ? storageFailure(cause, 'storing the client instance id failed') : cause;
    }
  }

  private async readInstanceId(db: IndexedDbDatabaseLike): Promise<string | null> {
    const tx = db.transaction([META], 'readonly');
    const record = await requestDone<{ key?: string; value?: unknown } | undefined>(
      tx.objectStore(META).get(INSTANCE_KEY),
    );
    const value = record?.value;
    if (typeof value === 'string' && value.length > 0 && value.length <= 128) return value;
    return null;
  }

  async loadGroupState(groupId: string): Promise<GroupState | null> {
    const db = await this.open();
    const tx = db.transaction([GROUPS], 'readonly');
    const state = await requestDone<GroupState | undefined>(tx.objectStore(GROUPS).get(groupId));
    return state ?? null;
  }

  async saveGroupState(state: GroupState): Promise<void> {
    const db = await this.open();
    const tx = db.transaction([GROUPS], 'readwrite');
    const done = transactionDone(tx);
    await requestDone(tx.objectStore(GROUPS).put(state));
    await done;
  }

  async mergeDirectoryRecords(records: VisibleGroupRecord[]): Promise<VisibleGroupRecord[]> {
    if (records.length === 0) return [];
    const db = await this.open();
    const tx = db.transaction([GROUPS, VISIBLE], 'readwrite');
    const done = transactionDone(tx);
    try {
      const groups = tx.objectStore(GROUPS), visible = tx.objectStore(VISIBLE);
      const old = await Promise.all(records.map(record => requestDone<GroupState | undefined>(groups.get(record.groupId))));
      const accepted: VisibleGroupRecord[] = [];
      const writes: Promise<unknown>[] = [];
      records.forEach((record, index) => {
        const previous = old[index];
        if (record.membershipGeneration < 1 || (previous && (previous.membershipGeneration > record.membershipGeneration
          || previous.status === 'closed' && previous.membershipGeneration >= record.membershipGeneration))) return;
        const state = previous ?? defaultGroupState(record.groupId);
        const next: GroupState = { ...state,
          conversationId: record.conversationId || state.conversationId,
          conversationIdIm: record.conversationIdIm || state.conversationIdIm,
          status: record.status, memberRevision: Math.max(state.memberRevision, record.memberRevision),
          membershipGeneration: record.membershipGeneration,
          joinedAfterSeq: seqGreater(record.joinedAfterSeq, state.joinedAfterSeq) ? record.joinedAfterSeq : state.joinedAfterSeq,
          persistedSeq: record.persistedSeq, groupName: record.groupName || state.groupName,
          faceURL: record.faceURL || state.faceURL, visible: record.status === 'ready', updatedAtMs: Date.now(),
          createdAtMs: record.createdAtMs || state.createdAtMs,
          lastMessageAtMs: Math.max(state.lastMessageAtMs ?? 0, record.lastMessageAtMs ?? 0),
          activityAtMs: Math.max(state.activityAtMs ?? 0, record.activityAtMs ?? 0),
        };
        writes.push(requestDone(groups.put(next)), requestDone(visible.put(record)));
        accepted.push(record);
      });
      await Promise.all(writes); await done;
      return accepted;
    } catch (error) { try { tx.abort?.(); } catch {} await done.catch(()=>undefined); throw error; }
  }

  async loadCursors(groupId: string): Promise<GroupCursors> {
    const db = await this.open();
    const tx = db.transaction([CURSORS, GROUPS], 'readonly');
    const cursors = await requestDone<GroupCursors | undefined>(tx.objectStore(CURSORS).get(groupId));
    if (cursors) return cursors;
    const group = await requestDone<GroupState | undefined>(tx.objectStore(GROUPS).get(groupId));
    return defaultCursors(groupId, group?.joinedAfterSeq ?? ZERO_SEQ);
  }

  async appendDurable(record: DurableRecord): Promise<AppendDurableResult> {
    return (await this.appendDurableRecords([record], false))[0]!;
  }

  /** Commit one history page and its contiguous cursor in one transaction. */
  async appendDurableBatch(records: DurableRecord[]): Promise<AppendDurableResult[]> {
    return this.appendDurableRecords(records, true);
  }

  private async appendDurableRecords(records: DurableRecord[], requireContiguous: boolean): Promise<AppendDurableResult[]> {
    if (records.length === 0) return [];
    const groupId = records[0]!.groupId;
    if (records.length > AGMSG_DEFAULTS.historyPageMaxLimit || records.some(record => record.groupId !== groupId)) {
      throw agMessageError('INVALID_ARGUMENT', `a durable batch must contain at most ${AGMSG_DEFAULTS.historyPageMaxLimit} records from one group`);
    }
    const db = await this.open();
    const tx = db.transaction([INBOX, CURSORS, GROUPS], 'readwrite');
    const done = transactionDone(tx);
    try {
      const inbox = tx.objectStore(INBOX);
      const cursorsStore = tx.objectStore(CURSORS);
      let cursors = await requestDone<GroupCursors | undefined>(cursorsStore.get(groupId));
      const group = await requestDone<GroupState | undefined>(tx.objectStore(GROUPS).get(groupId));
      if (!cursors) {
        cursors = defaultCursors(groupId, group?.joinedAfterSeq ?? ZERO_SEQ);
      }
      let received = BigInt(cursors.receivedSeq);
      const membershipStart = BigInt(group?.joinedAfterSeq ?? ZERO_SEQ);
      if (membershipStart > received) received = membershipStart;
      const duplicates: boolean[] = [];
      for (const record of records) {
        const key = inboxKey(groupId, record.seq);
        const existing = await requestDone<DurableRecord | undefined>(inbox.get(key));
        if (existing) {
          if (existing.dataHash !== record.dataHash || existing.messageId !== record.messageId
            || existing.clientMessageId !== record.clientMessageId || existing.senderUserId !== record.senderUserId) {
            throw agMessageError('MESSAGE_CONFLICT', 'durable seq was already stored with different content', { groupId });
          }
          duplicates.push(true);
          continue;
        }
        duplicates.push(false);
        await requestDone(inbox.put({ ...record, recordKey: key }));
      }
      // The key already contains group and padded seq. Probe only the next
      // contiguous records; scanning the full inbox for every live frame made
      // catch-up quadratic as history grew.
      while (await requestDone<DurableRecord | undefined>(inbox.get(inboxKey(groupId, (received + 1n).toString())))) received += 1n;
      const receivedSeq = received.toString();
      if (requireContiguous && records.some(record => BigInt(record.seq) > received)) {
        throw agMessageError('CONFLICT', 'history page contains an unfilled gap; refusing partial commit', { groupId });
      }
      // The membership start also floors appliedSeq: records below it can
      // never arrive, so the apply worker must probe from there.
      const appliedSeq = membershipStart > BigInt(cursors.appliedSeq)
        ? membershipStart.toString()
        : cursors.appliedSeq;
      if (receivedSeq !== cursors.receivedSeq || appliedSeq !== cursors.appliedSeq) {
        await requestDone(cursorsStore.put({ ...cursors, receivedSeq, appliedSeq }));
      }
      await done;
      return records.map((record, index) => ({ duplicate: duplicates[index]!, gap: BigInt(record.seq) > received, receivedSeq }));
    } catch (cause) {
      try { tx.abort?.(); } catch { /* already aborted/completed */ }
      await done.catch(() => undefined);
      throw isStorageError(cause) ? storageFailure(cause, 'appending a durable record failed') : cause;
    }
  }

  async loadDurable(groupId: string, afterSeq: string, limit: number): Promise<DurableRecord[]> {
    const db = await this.open();
    const tx = db.transaction([INBOX], 'readonly');
    if (limit === 1) {
      const row = await requestDone<DurableRecord | undefined>(tx.objectStore(INBOX).get(inboxKey(groupId, nextSeq(afterSeq))));
      return row ? [row] : [];
    }
    const all = await requestDone<Array<DurableRecord & { recordKey: string }>>(tx.objectStore(INBOX).getAll());
    const after = BigInt(afterSeq);
    return all
      .filter((item) => item.groupId === groupId && BigInt(item.seq) > after)
      .sort((a, b) => seqCompare(a.seq, b.seq))
      .slice(0, Math.max(0, limit));
  }

  async markApplied(groupId: string, seq: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction([CURSORS, GROUPS], 'readwrite');
    const done = transactionDone(tx);
    try {
      const store = tx.objectStore(CURSORS);
      let cursors = await requestDone<GroupCursors | undefined>(store.get(groupId));
      if (!cursors) {
        const group = await requestDone<GroupState | undefined>(tx.objectStore(GROUPS).get(groupId));
        cursors = defaultCursors(groupId, group?.joinedAfterSeq ?? ZERO_SEQ);
      }
      if (seqGreater(seq, cursors.appliedSeq)) {
        await requestDone(store.put({ ...cursors, appliedSeq: seq }));
      }
      await done;
    } catch (cause) {
      await done.catch(() => undefined);
      throw isStorageError(cause) ? storageFailure(cause, 'advancing appliedSeq failed') : cause;
    }
  }

  /**
   * Raise both cursors to a backend-approved membership start. This is the
   * only local write that may leave a hole below `receivedSeq`: the backend
   * explicitly blessed the new readable start, so records below it can never
   * arrive and the apply worker must continue from the new start.
   */
  async raiseCursors(groupId: string, seq: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction([CURSORS, GROUPS], 'readwrite');
    const done = transactionDone(tx);
    try {
      const store = tx.objectStore(CURSORS);
      let cursors = await requestDone<GroupCursors | undefined>(store.get(groupId));
      if (!cursors) {
        const group = await requestDone<GroupState | undefined>(tx.objectStore(GROUPS).get(groupId));
        cursors = defaultCursors(groupId, group?.joinedAfterSeq ?? ZERO_SEQ);
      }
      const receivedSeq = seqGreater(seq, cursors.receivedSeq) ? seq : cursors.receivedSeq;
      const appliedSeq = seqGreater(seq, cursors.appliedSeq) ? seq : cursors.appliedSeq;
      if (receivedSeq !== cursors.receivedSeq || appliedSeq !== cursors.appliedSeq) {
        await requestDone(store.put({ ...cursors, receivedSeq, appliedSeq }));
      }
      await done;
    } catch (cause) {
      await done.catch(() => undefined);
      throw isStorageError(cause) ? storageFailure(cause, 'raising the membership cursors failed') : cause;
    }
  }

  /**
   * Atomically clear one group's inbox, cursors and outbound envelopes and
   * leave a `closed` tombstone so the old generation cannot be re-activated.
   */
  async cleanupGroup(groupId: string): Promise<void> {
    await this.cleanupGroupData(groupId);
  }

  /** 新目录撤销使用事务内代际检查，不能清理并发重入后的Inbox或游标。 */
  async cleanupGroupIfGeneration(groupId: string, generation: number): Promise<boolean> {
    return this.cleanupGroupData(groupId,generation);
  }

  private async cleanupGroupData(groupId: string, generation?: number): Promise<boolean> {
    const db = await this.open();
    const stores = [INBOX, CURSORS, OUTBOUND, GROUPS, VISIBLE, STREAMS];
    const machine = this.environmentScope.endsWith('\u0000machine');
    if (machine) stores.push(DURABLE_GROUPS);
    const tx = db.transaction(stores, 'readwrite');
    const done = transactionDone(tx);
    try {
      const existing = await requestDone<GroupState | undefined>(tx.objectStore(GROUPS).get(groupId));
      if (generation !== undefined && (existing?.membershipGeneration ?? 0) > generation) { await done; return false; }
      if (machine) {
        const queue = await requestDone<DurableBatchGroupRecord | undefined>(tx.objectStore(DURABLE_GROUPS).get(groupId));
        if ((queue?.count ?? 0) > 0) throw agMessageError('PERSISTENCE_UNKNOWN', 'unresolved durable queue prevents partial group cleanup', { groupId });
      }
      const inbox = tx.objectStore(INBOX);
      const records = await requestDone<Array<DurableRecord & { recordKey: string }>>(inbox.getAll());
      for (const record of records) {
        if (record.groupId === groupId) await requestDone(inbox.delete(record.recordKey));
      }
      await requestDone(tx.objectStore(CURSORS).delete(groupId));
      const outbound = tx.objectStore(OUTBOUND);
      const envelopes = await requestDone<OutboundEnvelope[]>(outbound.getAll());
      for (const envelope of envelopes) {
        if (envelope.groupId === groupId) await requestDone(outbound.delete(envelope.clientMessageId));
      }
      const streams = tx.objectStore(STREAMS);
      const sends = await requestDone<StreamSendState[]>(streams.getAll());
      for (const send of sends) {
        if (send.groupId === groupId) await requestDone(streams.delete(send.key));
      }
      const tombstone: GroupState = {
        ...(existing ?? defaultGroupState(groupId)),
        groupId,
        status: 'closed',
        visible: false,
        updatedAtMs: Date.now(),
      };
      await requestDone(tx.objectStore(GROUPS).put(tombstone));
      await requestDone(tx.objectStore(VISIBLE).delete(groupId));
      await done;
      return true;
    } catch (cause) {
      await done.catch(() => undefined);
      throw isStorageError(cause) ? storageFailure(cause, 'cleaning up the group failed') : cause;
    }
  }

  async saveOutbound(envelope: OutboundEnvelope): Promise<void> {
    const db = await this.open();
    const tx = db.transaction([OUTBOUND], 'readwrite');
    const done = transactionDone(tx);
    await requestDone(tx.objectStore(OUTBOUND).put(envelope));
    await done;
  }

  async loadOutbound(clientMessageId: string): Promise<OutboundEnvelope | null> {
    const db = await this.open();
    const tx = db.transaction([OUTBOUND], 'readonly');
    const envelope = await requestDone<OutboundEnvelope | undefined>(tx.objectStore(OUTBOUND).get(clientMessageId));
    return envelope ?? null;
  }

  async loadOutboundBatch(clientMessageIds: string[]): Promise<Map<string, OutboundEnvelope>> {
    const ids = [...new Set(clientMessageIds.filter(Boolean))];
    const result = new Map<string, OutboundEnvelope>();
    if (ids.length === 0) return result;
    const db = await this.open();
    const tx = db.transaction([OUTBOUND], 'readonly');
    const store = tx.objectStore(OUTBOUND);
    const rows = await Promise.all(ids.map(id => requestDone<OutboundEnvelope | undefined>(store.get(id))));
    rows.forEach((row, index) => { if (row) result.set(ids[index]!, row); });
    return result;
  }

  async saveVisibleGroups(groups: VisibleGroupRecord[]): Promise<void> {
    const db = await this.open();
    const tx = db.transaction([VISIBLE], 'readwrite');
    const done = transactionDone(tx);
    const store = tx.objectStore(VISIBLE);
    await requestDone(store.clear());
    for (const group of groups) await requestDone(store.put(group));
    await done;
  }

  async loadVisibleGroups(): Promise<VisibleGroupRecord[]> {
    const db = await this.open();
    const tx = db.transaction([VISIBLE], 'readonly');
    return requestDone<VisibleGroupRecord[]>(tx.objectStore(VISIBLE).getAll());
  }

  async loadStreamSend(groupId: string, streamId: string): Promise<StreamSendState | null> {
    const db = await this.open();
    const tx = db.transaction([STREAMS], 'readonly');
    const state = await requestDone<StreamSendState | undefined>(tx.objectStore(STREAMS).get(streamKey(groupId, streamId)));
    return state ?? null;
  }

  /**
   * Allocate the next stream seq and store the packet envelope in ONE
   * transaction, so a crash can never leave a consumed seq without its frozen
   * metadata (or a stored packet without its seq). All local stream bounds are
   * enforced here: closed/broken streams never reopen, an unresolved packet
   * blocks new seqs, the idle TTL forbids reuse, phase 1 must be `start`, and
   * the seq never exceeds the wire ceiling. The 2000-packet / 8 MiB numbers
   * are the server retention window, NOT a send stop: a long-running stream
   * keeps allocating past them and old seqs simply fall out of replay.
   */
  async beginStreamPacket(input: BeginStreamPacketInput): Promise<StreamSendState> {
    if (input.envelope.deliveryClass !== 'transient') {
      throw agMessageError('INVALID_ARGUMENT', 'stream packets are always transient');
    }
    const db = await this.open();
    const tx = db.transaction([STREAMS, OUTBOUND], 'readwrite');
    const done = transactionDone(tx);
    try {
      const streams = tx.objectStore(STREAMS);
      const key = streamKey(input.groupId, input.streamId);
      const existing = await requestDone<StreamSendState | undefined>(streams.get(key));
      const state = existing ?? defaultStreamSendState(input.groupId, input.streamId, input.nowMs);
      if (state.status === 'closed') {
        throw agMessageError('CONFLICT', 'stream is closed; a new stream must use a new id', { groupId: input.groupId });
      }
      if (state.status === 'broken') {
        throw agMessageError('CONFLICT', 'stream was broken by a failed packet; a new stream must use a new id', { groupId: input.groupId });
      }
      if (state.unresolvedClientMessageId !== null
        || (state.unresolvedClientMessageIds !== undefined && state.unresolvedClientMessageIds.length > 0)) {
        const pendingId = state.unresolvedClientMessageId ?? state.unresolvedClientMessageIds?.[0] ?? '';
        throw agMessageError('PERSISTENCE_UNKNOWN', 'stream has a packet with an unknown outcome; retry it before sending more', {
          groupId: input.groupId,
          clientMessageId: pendingId,
        });
      }
      if (BigInt(state.lastSeq) > 0n && input.nowMs - state.updatedAtMs > STREAM_DEFAULTS.idleTtlMs) {
        throw agMessageError('NOT_FOUND', 'stream is no longer open after the idle TTL; start a new stream id', { groupId: input.groupId });
      }
      const allocatedSeq = state.nextSeq;
      if ((input.phase === 'start') !== (allocatedSeq === '1')) {
        throw agMessageError('INVALID_ARGUMENT', 'stream seq 1 must be phase start and phase start must be seq 1', { groupId: input.groupId });
      }
      if (BigInt(allocatedSeq) > BigInt(STREAM_SEQ_MAX)) {
        throw agMessageError('CONFLICT', 'stream reached the maximum packet seq; a new stream id is required', { groupId: input.groupId });
      }
      const envelope: OutboundEnvelope = {
        ...input.envelope,
        groupId: input.envelope.groupId || input.groupId,
        stream: { id: input.streamId, phase: input.phase, seq: allocatedSeq, issuedAtMs: input.issuedAtMs },
      };
      const allocated: StreamSendState = {
        ...state,
        key,
        groupId: input.groupId,
        streamId: input.streamId,
        nextSeq: (BigInt(allocatedSeq) + 1n).toString(),
        packets: state.packets + 1,
        bytes: state.bytes + input.dataBytes,
        unresolvedClientMessageId: envelope.clientMessageId,
        lastClientMessageId: envelope.clientMessageId,
        lastSeq: allocatedSeq,
        updatedAtMs: input.nowMs,
      };
      await requestDone(tx.objectStore(OUTBOUND).put(envelope));
      await requestDone(streams.put(allocated));
      await done;
      return allocated;
    } catch (cause) {
      try { tx.abort?.(); } catch { /* already aborted/completed */ }
      await done.catch(() => undefined);
      throw isStorageError(cause) ? storageFailure(cause, 'allocating a stream packet failed') : cause;
    }
  }

  /** Allocate contiguous seqs and persist all batch envelopes in ONE transaction. */
  async beginStreamBatch(inputs: BeginStreamPacketInput[]): Promise<OutboundEnvelope[]> {
    if (inputs.length === 0) return [];
    const first = inputs[0]!;
    for (const input of inputs) {
      if (input.envelope.deliveryClass !== 'transient') {
        throw agMessageError('INVALID_ARGUMENT', 'stream packets are always transient');
      }
      if (input.groupId !== first.groupId || input.streamId !== first.streamId) {
        throw agMessageError('INVALID_ARGUMENT', 'stream batch inputs must share one (groupId, streamId)');
      }
    }
    const db = await this.open();
    const tx = db.transaction([STREAMS, OUTBOUND], 'readwrite');
    const done = transactionDone(tx);
    try {
      const streams = tx.objectStore(STREAMS);
      const outbound = tx.objectStore(OUTBOUND);
      const key = streamKey(first.groupId, first.streamId);
      const existing = await requestDone<StreamSendState | undefined>(streams.get(key));
      const state = existing ?? defaultStreamSendState(first.groupId, first.streamId, first.nowMs);
      if (state.status === 'closed') {
        throw agMessageError('CONFLICT', 'stream is closed; a new stream must use a new id', { groupId: first.groupId });
      }
      if (state.status === 'broken') {
        throw agMessageError('CONFLICT', 'stream was broken by a failed packet; a new stream must use a new id', { groupId: first.groupId });
      }
      if (state.unresolvedClientMessageId !== null
        || (state.unresolvedClientMessageIds !== undefined && state.unresolvedClientMessageIds.length > 0)) {
        const pendingId = state.unresolvedClientMessageId ?? state.unresolvedClientMessageIds?.[0] ?? '';
        throw agMessageError('PERSISTENCE_UNKNOWN', 'stream has a packet with an unknown outcome; retry it before sending more', {
          groupId: first.groupId,
          clientMessageId: pendingId,
        });
      }
      if (BigInt(state.lastSeq) > 0n && first.nowMs - state.updatedAtMs > STREAM_DEFAULTS.idleTtlMs) {
        throw agMessageError('NOT_FOUND', 'stream is no longer open after the idle TTL; start a new stream id', { groupId: first.groupId });
      }
      let nextSeqBig = BigInt(state.nextSeq);
      let packets = state.packets;
      let bytes = state.bytes;
      let sawEnd = false;
      const envelopes: OutboundEnvelope[] = [];
      for (const input of inputs) {
        if (sawEnd) {
          throw agMessageError('CONFLICT', 'stream is closed; a new stream must use a new id', { groupId: input.groupId });
        }
        const allocatedSeq = nextSeqBig.toString();
        if ((input.phase === 'start') !== (allocatedSeq === '1')) {
          throw agMessageError('INVALID_ARGUMENT', 'stream seq 1 must be phase start and phase start must be seq 1', { groupId: input.groupId });
        }
        if (nextSeqBig > BigInt(STREAM_SEQ_MAX)) {
          throw agMessageError('CONFLICT', 'stream reached the maximum packet seq; a new stream id is required', { groupId: input.groupId });
        }
        const env: OutboundEnvelope = {
          ...input.envelope,
          groupId: input.envelope.groupId || input.groupId,
          stream: { id: input.streamId, phase: input.phase, seq: allocatedSeq, issuedAtMs: input.issuedAtMs },
        };
        envelopes.push(env);
        await requestDone(outbound.put(env));
        nextSeqBig += 1n;
        packets += 1;
        bytes += input.dataBytes;
        if (input.phase === 'end') sawEnd = true;
      }
      const last = envelopes[envelopes.length - 1]!;
      const updated: StreamSendState = {
        ...state,
        key,
        groupId: first.groupId,
        streamId: first.streamId,
        nextSeq: nextSeqBig.toString(),
        packets,
        bytes,
        unresolvedClientMessageId: envelopes[0]!.clientMessageId,
        unresolvedClientMessageIds: envelopes.map((e) => e.clientMessageId),
        lastClientMessageId: last.clientMessageId,
        lastSeq: last.stream!.seq,
        updatedAtMs: first.nowMs,
      };
      await requestDone(streams.put(updated));
      await done;
      return envelopes;
    } catch (cause) {
      try { tx.abort?.(); } catch { /* already aborted/completed */ }
      await done.catch(() => undefined);
      throw isStorageError(cause) ? storageFailure(cause, 'allocating a stream batch failed') : cause;
    }
  }

  /** Persist the settled stream state and all batch envelopes in ONE transaction. */
  async settleStreamBatch(state: StreamSendState, envelopes: OutboundEnvelope[]): Promise<void> {
    const db = await this.open();
    const tx = db.transaction([STREAMS, OUTBOUND], 'readwrite');
    const done = transactionDone(tx);
    try {
      const outbound = tx.objectStore(OUTBOUND);
      for (const envelope of envelopes) {
        await requestDone(outbound.put(envelope));
      }
      await requestDone(tx.objectStore(STREAMS).put(state));
      await done;
    } catch (cause) {
      await done.catch(() => undefined);
      throw isStorageError(cause) ? storageFailure(cause, 'settling a stream batch failed') : cause;
    }
  }

  /** Persist the settled stream state and its envelope in ONE transaction. */
  async settleStreamPacket(state: StreamSendState, envelope: OutboundEnvelope): Promise<void> {
    const db = await this.open();
    const tx = db.transaction([STREAMS, OUTBOUND], 'readwrite');
    const done = transactionDone(tx);
    try {
      await requestDone(tx.objectStore(OUTBOUND).put(envelope));
      await requestDone(tx.objectStore(STREAMS).put(state));
      await done;
    } catch (cause) {
      await done.catch(() => undefined);
      throw isStorageError(cause) ? storageFailure(cause, 'settling a stream packet failed') : cause;
    }
  }

  async deleteStreamSend(groupId: string, streamId: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction([STREAMS], 'readwrite');
    const done = transactionDone(tx);
    await requestDone(tx.objectStore(STREAMS).delete(streamKey(groupId, streamId)));
    await done;
  }

  /* ---------------------------------------------------------------------- */
  /* Durable ordered batch (machine only)                                    */
  /* ---------------------------------------------------------------------- */

  private async readDurableMeta(store: IndexedDbObjectStoreLike): Promise<DurableBatchMetaRecord> {
    const row = await requestDone<{ value: DurableBatchMetaRecord } | undefined>(store.get(DURABLE_BATCH_META_KEY));
    return row?.value ?? { ...ZERO_DURABLE_BATCH_META };
  }

  /**
   * 事务级单写fence：owner+generation必须仍匹配，否则旧实例不能入队/封批/确认。
   * 每次成功修改同时续租；不能只在启动时检查一次。
   */
  private async requireDurableWriter(
    tx: IndexedDbTransactionLike,
    ownerId: string,
    generation: number,
    nowMs: number,
    leaseMs: number,
  ): Promise<DurableBatchLeaseRecord> {
    const meta = tx.objectStore(META);
    const row = await requestDone<{ value: DurableBatchLeaseRecord } | undefined>(meta.get(DURABLE_BATCH_LEASE_KEY));
    const lease = row?.value;
    if (this.boundUserId !== null && lease?.userId && lease.userId !== this.boundUserId) {
      throw agMessageError('UNAUTHORIZED', 'durable batch store belongs to another verified identity');
    }
    if (!lease || lease.owner !== ownerId || lease.generation !== generation) {
      throw durableWriterStale();
    }
    const next: DurableBatchLeaseRecord = { ...lease, untilMs: nowMs + leaseMs };
    await requestDone(meta.put({ key: DURABLE_BATCH_LEASE_KEY, value: next }));
    return next;
  }

  async claimDurableBatchWriter(ownerId: string, nowMs: number, leaseMs: number): Promise<DurableBatchLeaseRecord | null> {
    if (!ownerId || ownerId.length > 128) throw agMessageError('INVALID_ARGUMENT', 'durable batch writer owner is invalid');
    const userId = this.boundUserId;
    if (!userId) throw agMessageError('UNAUTHORIZED', 'verified user storage is not bound');
    const db = await this.open();
    const tx = db.transaction([META], 'readwrite');
    const done = transactionDone(tx);
    try {
      const meta = tx.objectStore(META);
      const row = await requestDone<{ value: DurableBatchLeaseRecord } | undefined>(meta.get(DURABLE_BATCH_LEASE_KEY));
      const current = row?.value;
      if (current?.userId && current.userId !== userId) {
        throw agMessageError('UNAUTHORIZED', 'durable batch store belongs to another verified identity');
      }
      if (current && current.owner !== '' && current.untilMs > nowMs && current.owner !== ownerId) {
        await done;
        return null;
      }
      if (current && (!Number.isSafeInteger(current.generation) || current.generation < 0
        || current.generation >= Number.MAX_SAFE_INTEGER)) {
        throw agMessageError('INTERNAL', 'durable batch writer generation exhausted or corrupt');
      }
      // 只有无主或已过期才能接管；释放/过期都单调增代际，保证旧generation永不复活。
      const lease: DurableBatchLeaseRecord = {
        owner: ownerId,
        userId,
        generation: (current?.generation ?? 0) + 1,
        untilMs: nowMs + leaseMs,
      };
      await requestDone(meta.put({ key: DURABLE_BATCH_LEASE_KEY, value: lease }));
      await done;
      return lease;
    } catch (cause) {
      try { tx.abort?.(); } catch { /* already settled */ }
      await done.catch(() => undefined);
      throw isStorageError(cause) ? storageFailure(cause, 'claiming the durable batch writer failed') : cause;
    }
  }

  async renewDurableBatchWriter(
    ownerId: string,
    generation: number,
    nowMs: number,
    leaseMs: number,
  ): Promise<DurableBatchLeaseRecord | null> {
    const db = await this.open();
    const tx = db.transaction([META], 'readwrite');
    const done = transactionDone(tx);
    try {
      const lease = await this.requireDurableWriter(tx, ownerId, generation, nowMs, leaseMs);
      await done;
      return lease;
    } catch (cause) {
      await done.catch(() => undefined);
      if (isStorageError(cause)) throw storageFailure(cause, 'renewing the durable batch writer failed');
      return null;
    }
  }

  async releaseDurableBatchWriter(ownerId: string, generation: number): Promise<void> {
    const db = await this.open();
    const tx = db.transaction([META], 'readwrite');
    const done = transactionDone(tx);
    try {
      const meta = tx.objectStore(META);
      const row = await requestDone<{ value: DurableBatchLeaseRecord } | undefined>(meta.get(DURABLE_BATCH_LEASE_KEY));
      const current = row?.value;
      // 不删除行、不回退generation：下一次接管继续递增，旧实例无法复用。
      if (current && current.owner === ownerId && current.generation === generation) {
        await requestDone(meta.put({
          key: DURABLE_BATCH_LEASE_KEY,
          value: { ...current, owner: '', untilMs: 0 },
        }));
      }
      await done;
    } catch (cause) {
      await done.catch(() => undefined);
      if (isStorageError(cause)) throw storageFailure(cause, 'releasing the durable batch writer failed');
    }
  }

  async loadDurableBatchLease(): Promise<DurableBatchLeaseRecord | null> {
    const db = await this.open();
    const tx = db.transaction([META], 'readonly');
    const row = await requestDone<{ value: DurableBatchLeaseRecord } | undefined>(tx.objectStore(META).get(DURABLE_BATCH_LEASE_KEY));
    return row?.value ?? null;
  }

  /** 入队：outbound内容、局部序号、待发索引和容量计数在一个事务内提交。 */
  async enqueueDurableBatchMessage(
    ownerId: string,
    generation: number,
    input: DurableBatchEnqueueInput,
    limits: { maxQueuedItems: number; maxQueuedBytes: number; maxGroups: number },
    nowMs: number,
    leaseMs: number,
  ): Promise<DurableBatchEnqueueResult> {
    const db = await this.open();
    const tx = db.transaction([META, OUTBOUND, DURABLE_QUEUE, DURABLE_GROUPS], 'readwrite');
    const done = transactionDone(tx);
    try {
      await this.requireDurableWriter(tx, ownerId, generation, nowMs, leaseMs);
      const outbound = tx.objectStore(OUTBOUND);
      const existing = await requestDone<OutboundEnvelope | undefined>(outbound.get(input.clientMessageId));
      if (existing) {
        if (existing.deliveryClass !== 'durable'
          || (existing.groupId !== '' && existing.groupId !== input.groupId)
          || (existing.conversationId !== '' && existing.conversationId !== input.conversationId)
          || existing.dataHash !== input.dataHash) {
          throw agMessageError('MESSAGE_CONFLICT', 'clientMessageId was already used with different content', {
            clientMessageId: input.clientMessageId, groupId: existing.groupId, conversationId: existing.conversationId,
          });
        }
        if (existing.accepted || existing.persisted) {
          const row = await requestDone<DurableBatchGroupRecord | undefined>(
            tx.objectStore(DURABLE_GROUPS).get(input.groupId),
          );
          await done;
          return { enqueued: false, envelope: existing, groupCount: row?.count ?? 0 };
        }
        if (existing.durableBatchState === 'queued' || existing.durableBatchState === 'batched') {
          const row = await requestDone<DurableBatchGroupRecord | undefined>(
            tx.objectStore(DURABLE_GROUPS).get(input.groupId),
          );
          await done;
          return { enqueued: false, envelope: existing, groupCount: row?.count ?? 0 };
        }
        // failed：明确未受理的批次已终结，允许用原ID受控重新入队。
      }
      const metaStore = tx.objectStore(META);
      const meta = await this.readDurableMeta(metaStore);
      const groupsStore = tx.objectStore(DURABLE_GROUPS);
      const groupRow = await requestDone<DurableBatchGroupRecord | undefined>(groupsStore.get(input.groupId));
      const group = groupRow ?? defaultDurableBatchGroup(input.groupId);
      if (meta.count >= limits.maxQueuedItems || meta.bytes + input.dataBytes > limits.maxQueuedBytes
        || (group.count === 0 && meta.groups >= limits.maxGroups)) {
        throw agMessageError('OVERLOADED', 'durable batch local queue capacity exhausted', { groupId: input.groupId });
      }
      const next = BigInt(meta.nextSeq) + 1n;
      if (next > 9007199254740991n) {
        throw agMessageError('INTERNAL', 'durable batch local sequence exhausted', { groupId: input.groupId });
      }
      const seq = next.toString();
      const key = durableQueueKey(input.groupId, seq);
      const envelope: OutboundEnvelope = {
        clientMessageId: input.clientMessageId,
        groupId: input.groupId,
        conversationId: input.conversationId,
        deliveryClass: 'durable',
        data: input.data,
        dataHash: input.dataHash,
        createdAtMs: existing?.createdAtMs ?? input.createdAtMs,
        serverMessageId: '',
        seq: null,
        persisted: false,
        accepted: false,
        state: 'queued',
        durableBatchSeq: seq,
        durableBatchState: 'queued',
      };
      const queueRow: DurableBatchQueueRow = {
        key, groupId: input.groupId, clientMessageId: input.clientMessageId,
        seq, bytes: input.dataBytes, createdAtMs: input.createdAtMs,
      };
      const nextMeta: DurableBatchMetaRecord = {
        nextSeq: seq,
        count: meta.count + 1,
        bytes: meta.bytes + input.dataBytes,
        groups: meta.groups + (group.count === 0 ? 1 : 0),
      };
      const nextGroup: DurableBatchGroupRecord = {
        ...group,
        count: group.count + 1,
        bytes: group.bytes + input.dataBytes,
        updatedAtMs: nowMs,
      };
      await requestDone(outbound.put(envelope));
      await requestDone(tx.objectStore(DURABLE_QUEUE).put(queueRow));
      await requestDone(groupsStore.put(nextGroup));
      await requestDone(metaStore.put({ key: DURABLE_BATCH_META_KEY, value: nextMeta }));
      await done;
      return { enqueued: true, envelope, groupCount: nextGroup.count };
    } catch (cause) {
      try { tx.abort?.(); } catch { /* already settled */ }
      await done.catch(() => undefined);
      throw isStorageError(cause) ? storageFailure(cause, 'enqueuing a durable batch message failed') : cause;
    }
  }

  /**
   * 封批：按局部序号选择连续前缀，原子冻结batchId、完整有序items和hash。
   * 封批不删除待发索引；确认后才与索引同事务清理。
   */
  async freezeDurableBatch(
    ownerId: string,
    generation: number,
    input: FreezeDurableBatchInput,
    nowMs: number,
    leaseMs: number,
  ): Promise<DurableBatchRecord | null> {
    if (!input.batchId || input.batchId.length > 128) {
      throw agMessageError('INVALID_ARGUMENT', 'durable batchId is invalid');
    }
    const maxItems = Math.min(Math.max(1, input.maxItems), DURABLE_BATCH_MAX_ITEMS);
    const maxRequestBytes = Math.min(Math.max(1, input.maxRequestBytes), DURABLE_BATCH_MAX_REQUEST_BYTES);
    const db = await this.open();
    const tx = db.transaction([META, OUTBOUND, DURABLE_QUEUE, DURABLE_BATCHES, DURABLE_GROUPS], 'readwrite');
    const done = transactionDone(tx);
    try {
      await this.requireDurableWriter(tx, ownerId, generation, nowMs, leaseMs);
      const batches = tx.objectStore(DURABLE_BATCHES);
      const existing = await requestDone<DurableBatchRecord | undefined>(batches.get(input.groupId));
      if (existing) {
        await done;
        return existing;
      }
      const group = await requestDone<DurableBatchGroupRecord | undefined>(
        tx.objectStore(DURABLE_GROUPS).get(input.groupId),
      );
      if (!group || group.count <= 0 || group.paused) {
        await done;
        return null;
      }
      const rows = (await requestDone<DurableBatchQueueRow[]>(tx.objectStore(DURABLE_QUEUE).getAll()))
        .filter(row => row.groupId === input.groupId)
        .sort((a, b) => seqCompare(a.seq, b.seq))
        .slice(0, maxItems);
      if (rows.length === 0) {
        await done;
        return null;
      }
      const outbound = tx.objectStore(OUTBOUND);
      const items: DurableBatchItem[] = [];
      const queueKeys: string[] = [];
      for (const row of rows) {
        const envelope = await requestDone<OutboundEnvelope | undefined>(outbound.get(row.clientMessageId));
        if (!envelope || envelope.groupId !== input.groupId) {
          throw agMessageError('INTERNAL', 'durable batch original message is missing', { groupId: input.groupId });
        }
        if (envelope.accepted || envelope.persisted || envelope.durableBatchState === 'batched') {
          throw agMessageError('INTERNAL', 'durable batch queue index is inconsistent', { groupId: input.groupId });
        }
        const candidate = [...items, { clientMessageId: row.clientMessageId, data: envelope.data }];
        const request = buildDurableBatchRequest({ batchId: input.batchId, groupId: input.groupId, items: candidate });
        if (durableBatchRequestBytes(request) > maxRequestBytes) {
          if (items.length === 0) {
            throw agMessageError('DATA_TOO_LARGE', 'single durable message cannot fit the batch request budget', {
              groupId: input.groupId, clientMessageId: row.clientMessageId,
            });
          }
          break;
        }
        items.push(candidate[candidate.length - 1]!);
        queueKeys.push(row.key);
      }
      if (items.length === 0) {
        await done;
        return null;
      }
      const request = buildDurableBatchRequest({ batchId: input.batchId, groupId: input.groupId, items });
      if (durableBatchRequestBytes(request) > DURABLE_BATCH_MAX_REQUEST_BYTES) {
        throw agMessageError('DATA_TOO_LARGE', 'durable batch request exceeds 192KiB', { groupId: input.groupId });
      }
      const record: DurableBatchRecord = {
        groupId: input.groupId,
        batchId: input.batchId,
        batchHash: request.batchHash,
        items,
        queueKeys,
        createdAtMs: nowMs,
      };
      await requestDone(batches.put(record));
      for (const item of items) {
        const envelope = await requestDone<OutboundEnvelope | undefined>(outbound.get(item.clientMessageId));
        if (envelope) await requestDone(outbound.put({ ...envelope, durableBatchState: 'batched' }));
      }
      await requestDone(tx.objectStore(DURABLE_GROUPS).put({ ...group, updatedAtMs: nowMs }));
      await done;
      return record;
    } catch (cause) {
      try { tx.abort?.() } catch { /* already settled */ }
      await done.catch(() => undefined);
      throw isStorageError(cause) ? storageFailure(cause, 'freezing a durable batch failed') : cause;
    }
  }

  async loadDurableBatch(groupId: string): Promise<DurableBatchRecord | null> {
    const db = await this.open();
    const tx = db.transaction([DURABLE_BATCHES], 'readonly');
    const row = await requestDone<DurableBatchRecord | undefined>(tx.objectStore(DURABLE_BATCHES).get(groupId));
    return row ?? null;
  }

  async listDurableBatches(): Promise<DurableBatchRecord[]> {
    const db = await this.open();
    const tx = db.transaction([DURABLE_BATCHES], 'readonly');
    const rows = await requestDone<DurableBatchRecord[]>(tx.objectStore(DURABLE_BATCHES).getAll());
    return rows.sort((a, b) => a.createdAtMs - b.createdAtMs || a.groupId.localeCompare(b.groupId));
  }

  async listDurableBatchGroups(): Promise<DurableBatchGroupRecord[]> {
    const db = await this.open();
    const tx = db.transaction([DURABLE_GROUPS], 'readonly');
    const rows = await requestDone<DurableBatchGroupRecord[]>(tx.objectStore(DURABLE_GROUPS).getAll());
    return rows.sort((a, b) => a.groupId.localeCompare(b.groupId));
  }

  /**
   * 整批accepted：校验完整顺序后，原子更新全部outbound、删除待发索引/批次并推进计数。
   * 已accepted的旧批次再次到达只能幂等返回，不能降级persisted/accepted。
   */
  async acceptDurableBatch(
    ownerId: string,
    generation: number,
    input: AcceptDurableBatchInput,
    leaseMs: number,
  ): Promise<{ accepted: boolean; alreadyAccepted: boolean }> {
    const db = await this.open();
    const tx = db.transaction([META, OUTBOUND, DURABLE_QUEUE, DURABLE_BATCHES, DURABLE_GROUPS], 'readwrite');
    const done = transactionDone(tx);
    try {
      await this.requireDurableWriter(tx, ownerId, generation, input.nowMs, leaseMs);
      const batches = tx.objectStore(DURABLE_BATCHES);
      const batch = await requestDone<DurableBatchRecord | undefined>(batches.get(input.groupId));
      const outbound = tx.objectStore(OUTBOUND);
      if (!batch) {
        // 批次已被确认并清理：只有逐条仍为accepted才幂等成功，否则是未知/拒绝批次。
        const rows = await Promise.all(input.items.map(item => requestDone<OutboundEnvelope | undefined>(
          outbound.get(item.clientMessageId),
        )));
        if (rows.length > 0 && rows.every(row => row?.accepted === true)) {
          await done;
          return { accepted: false, alreadyAccepted: true };
        }
        throw agMessageError('CONFLICT', 'durable batch is no longer pending', { groupId: input.groupId });
      }
      if (batch.batchId !== input.batchId || batch.batchHash !== input.batchHash) {
        throw agMessageError('CONFLICT', 'stale durable batch confirmation', { groupId: input.groupId });
      }
      if (input.items.length !== batch.items.length) {
        throw agMessageError('INVALID_ARGUMENT', 'durable batch receipt item count mismatch', { groupId: input.groupId });
      }
      for (let index = 0; index < batch.items.length; index += 1) {
        if (input.items[index]!.clientMessageId !== batch.items[index]!.clientMessageId) {
          throw agMessageError('INVALID_ARGUMENT', 'durable batch receipt item order mismatch', { groupId: input.groupId });
        }
      }
      const metaStore = tx.objectStore(META);
      const meta = await this.readDurableMeta(metaStore);
      const group = await requestDone<DurableBatchGroupRecord | undefined>(
        tx.objectStore(DURABLE_GROUPS).get(input.groupId),
      ) ?? defaultDurableBatchGroup(input.groupId);
      const queue = tx.objectStore(DURABLE_QUEUE);
      let count = meta.count;
      let bytes = meta.bytes;
      let groupCount = group.count;
      let groupBytes = group.bytes;
      for (let index = 0; index < batch.items.length; index += 1) {
        const item = batch.items[index]!;
        const result = input.items[index]!;
        const envelope = await requestDone<OutboundEnvelope | undefined>(outbound.get(item.clientMessageId));
        if (!envelope) {
          throw agMessageError('INTERNAL', 'durable batch envelope is missing', { groupId: input.groupId });
        }
        const queueRow = await requestDone<DurableBatchQueueRow | undefined>(queue.get(batch.queueKeys[index]));
        if (!queueRow) {
          throw agMessageError('INTERNAL', 'durable batch queue row is missing', { groupId: input.groupId });
        }
        // persisted是更强的服务端事实，永不因批量accepted而回退。
        await requestDone(outbound.put(envelope.persisted ? {
          ...envelope,
          accepted: true,
          durableBatchState: 'accepted',
        } : {
          ...envelope,
          accepted: true,
          persisted: false,
          seq: null,
          serverMessageId: result.serverMessageId,
          state: 'accepted',
          durableBatchState: 'accepted',
        }));
        await requestDone(queue.delete(batch.queueKeys[index]));
        count -= 1;
        bytes -= queueRow.bytes;
        groupCount -= 1;
        groupBytes -= queueRow.bytes;
      }
      if (count < 0 || bytes < 0 || groupCount < 0 || groupBytes < 0) {
        throw agMessageError('INTERNAL', 'durable batch counters are corrupted', { groupId: input.groupId });
      }
      await requestDone(batches.delete(input.groupId));
      if (groupCount === 0) {
        await requestDone(tx.objectStore(DURABLE_GROUPS).delete(input.groupId));
      } else {
        await requestDone(tx.objectStore(DURABLE_GROUPS).put({
          ...group, count: groupCount, bytes: groupBytes, updatedAtMs: input.nowMs,
        }));
      }
      const nextMeta: DurableBatchMetaRecord = {
        ...meta,
        count,
        bytes,
        groups: groupCount === 0 && group.count > 0 ? Math.max(0, meta.groups - 1) : meta.groups,
      };
      await requestDone(metaStore.put({ key: DURABLE_BATCH_META_KEY, value: nextMeta }));
      await done;
      return { accepted: true, alreadyAccepted: false };
    } catch (cause) {
      try { tx.abort?.() } catch { /* already settled */ }
      await done.catch(() => undefined);
      throw isStorageError(cause) ? storageFailure(cause, 'accepting a durable batch failed') : cause;
    }
  }

  /** 确定性拒绝：终结该批并保留本地数据痕迹，旧generation不能写入。 */
  async rejectDurableBatch(
    ownerId: string,
    generation: number,
    input: RejectDurableBatchInput,
    leaseMs: number,
  ): Promise<boolean> {
    const db = await this.open();
    const tx = db.transaction([META, OUTBOUND, DURABLE_QUEUE, DURABLE_BATCHES, DURABLE_GROUPS], 'readwrite');
    const done = transactionDone(tx);
    try {
      await this.requireDurableWriter(tx, ownerId, generation, input.nowMs, leaseMs);
      const batches = tx.objectStore(DURABLE_BATCHES);
      const batch = await requestDone<DurableBatchRecord | undefined>(batches.get(input.groupId));
      if (!batch) {
        await done;
        return false;
      }
      if (batch.batchId !== input.batchId || batch.batchHash !== input.batchHash) {
        throw agMessageError('CONFLICT', 'stale durable batch rejection', { groupId: input.groupId });
      }
      const metaStore = tx.objectStore(META);
      const meta = await this.readDurableMeta(metaStore);
      const group = await requestDone<DurableBatchGroupRecord | undefined>(
        tx.objectStore(DURABLE_GROUPS).get(input.groupId),
      ) ?? defaultDurableBatchGroup(input.groupId);
      const outbound = tx.objectStore(OUTBOUND);
      const queue = tx.objectStore(DURABLE_QUEUE);
      let count = meta.count;
      let bytes = meta.bytes;
      let groupCount = group.count;
      let groupBytes = group.bytes;
      for (let index = 0; index < batch.items.length; index += 1) {
        const item = batch.items[index]!;
        const queueRow = await requestDone<DurableBatchQueueRow | undefined>(queue.get(batch.queueKeys[index]));
        if (!queueRow) continue;
        const envelope = await requestDone<OutboundEnvelope | undefined>(outbound.get(item.clientMessageId));
        if (envelope && !envelope.accepted && !envelope.persisted) {
          await requestDone(outbound.put({ ...envelope, state: 'failed', durableBatchState: 'failed' }));
        }
        await requestDone(queue.delete(batch.queueKeys[index]));
        count -= 1;
        bytes -= queueRow.bytes;
        groupCount -= 1;
        groupBytes -= queueRow.bytes;
      }
      if (count < 0 || bytes < 0 || groupCount < 0 || groupBytes < 0) {
        throw agMessageError('INTERNAL', 'durable batch counters are corrupted', { groupId: input.groupId });
      }
      await requestDone(batches.delete(input.groupId));
      if (groupCount === 0) {
        await requestDone(tx.objectStore(DURABLE_GROUPS).delete(input.groupId));
      } else {
        await requestDone(tx.objectStore(DURABLE_GROUPS).put({
          ...group, count: groupCount, bytes: groupBytes, updatedAtMs: input.nowMs,
        }));
      }
      const nextMeta: DurableBatchMetaRecord = {
        ...meta,
        count,
        bytes,
        groups: groupCount === 0 && group.count > 0 ? Math.max(0, meta.groups - 1) : meta.groups,
      };
      await requestDone(metaStore.put({ key: DURABLE_BATCH_META_KEY, value: nextMeta }));
      await done;
      return true;
    } catch (cause) {
      try { tx.abort?.() } catch { /* already settled */ }
      await done.catch(() => undefined);
      throw isStorageError(cause) ? storageFailure(cause, 'rejecting a durable batch failed') : cause;
    }
  }

  /** 未封批：(META,OUTBOUND,DURABLE_QUEUE,DURABLE_BATCHES,DURABLE_GROUPS)同事务移除。 */
  async cancelQueuedDurableMessage(
    ownerId: string,
    generation: number,
    clientMessageId: string,
    nowMs: number,
    leaseMs: number,
  ): Promise<CancelDurableMessageResult> {
    const db = await this.open();
    const tx = db.transaction([META, OUTBOUND, DURABLE_QUEUE, DURABLE_BATCHES, DURABLE_GROUPS], 'readwrite');
    const done = transactionDone(tx);
    try {
      await this.requireDurableWriter(tx, ownerId, generation, nowMs, leaseMs);
      const outbound = tx.objectStore(OUTBOUND);
      const envelope = await requestDone<OutboundEnvelope | undefined>(outbound.get(clientMessageId));
      if (!envelope) {
        await done;
        return { cancelled: false, frozen: false, accepted: false };
      }
      if (envelope.accepted || envelope.persisted) {
        await done;
        return { cancelled: false, frozen: true, accepted: true };
      }
      if (envelope.durableBatchState === 'batched') {
        await done;
        return { cancelled: false, frozen: true, accepted: false };
      }
      if (envelope.durableBatchState !== 'queued' || envelope.durableBatchSeq === undefined) {
        await done;
        return { cancelled: false, frozen: false, accepted: false };
      }
      const key = durableQueueKey(envelope.groupId, envelope.durableBatchSeq);
      const queue = tx.objectStore(DURABLE_QUEUE);
      const queueRow = await requestDone<DurableBatchQueueRow | undefined>(queue.get(key));
      if (!queueRow) {
        await done;
        return { cancelled: false, frozen: false, accepted: false };
      }
      await requestDone(queue.delete(key));
      await requestDone(outbound.delete(clientMessageId));
      const metaStore = tx.objectStore(META);
      const meta = await this.readDurableMeta(metaStore);
      const groupsStore = tx.objectStore(DURABLE_GROUPS);
      const group = await requestDone<DurableBatchGroupRecord | undefined>(groupsStore.get(envelope.groupId));
      if (!group || meta.count < 1 || group.count < 1 || meta.bytes < queueRow.bytes || group.bytes < queueRow.bytes) {
        throw agMessageError('INTERNAL', 'durable batch counters are corrupted', { groupId: envelope.groupId });
      }
      const groupCount = group.count - 1;
      if (groupCount === 0) {
        await requestDone(groupsStore.delete(envelope.groupId));
      } else {
        await requestDone(groupsStore.put({
          ...group, count: groupCount, bytes: group.bytes - queueRow.bytes, updatedAtMs: nowMs,
        }));
      }
      await requestDone(metaStore.put({
        key: DURABLE_BATCH_META_KEY,
        value: {
          ...meta,
          count: meta.count - 1,
          bytes: meta.bytes - queueRow.bytes,
          groups: groupCount === 0 ? Math.max(0, meta.groups - 1) : meta.groups,
        },
      }));
      await done;
      return { cancelled: true, frozen: false, accepted: false };
    } catch (cause) {
      try { tx.abort?.() } catch { /* already settled */ }
      await done.catch(() => undefined);
      throw isStorageError(cause) ? storageFailure(cause, 'cancelling a durable batch message failed') : cause;
    }
  }

  async pauseDurableBatchGroup(
    ownerId: string,
    generation: number,
    groupId: string,
    reason: string,
    nowMs: number,
    leaseMs: number,
  ): Promise<void> {
    const db = await this.open();
    const tx = db.transaction([META, DURABLE_GROUPS], 'readwrite');
    const done = transactionDone(tx);
    try {
      await this.requireDurableWriter(tx, ownerId, generation, nowMs, leaseMs);
      const store = tx.objectStore(DURABLE_GROUPS);
      const group = await requestDone<DurableBatchGroupRecord | undefined>(store.get(groupId));
      if (group) {
        await requestDone(store.put({ ...group, paused: true, pauseReason: reason.slice(0, 512), updatedAtMs: nowMs }));
      }
      await done;
    } catch (cause) {
      try { tx.abort?.() } catch { /* already settled */ }
      await done.catch(() => undefined);
      throw isStorageError(cause) ? storageFailure(cause, 'pausing a durable batch group failed') : cause;
    }
  }

  /** 重连/显式重试恢复：清空pause，但旧未决批次仍按原顺序先恢复。 */
  async resumeDurableBatchGroups(
    ownerId: string,
    generation: number,
    nowMs: number,
    leaseMs: number,
  ): Promise<string[]> {
    const db = await this.open();
    const tx = db.transaction([META, DURABLE_GROUPS], 'readwrite');
    const done = transactionDone(tx);
    try {
      await this.requireDurableWriter(tx, ownerId, generation, nowMs, leaseMs);
      const store = tx.objectStore(DURABLE_GROUPS);
      const groups = await requestDone<DurableBatchGroupRecord[]>(store.getAll());
      const resumed: string[] = [];
      for (const group of groups) {
        if (!group.paused) continue;
        resumed.push(group.groupId);
        await requestDone(store.put({ ...group, paused: false, pauseReason: '', updatedAtMs: nowMs }));
      }
      await done;
      return resumed;
    } catch (cause) {
      try { tx.abort?.() } catch { /* already settled */ }
      await done.catch(() => undefined);
      throw isStorageError(cause) ? storageFailure(cause, 'resuming durable batch groups failed') : cause;
    }
  }

  async loadDirectoryBaseline(): Promise<VisibleGroupRecord[] | null> {
    const db = await this.open();
    const tx = db.transaction([META], 'readonly');
    const row = await requestDone<{ value: VisibleGroupRecord[] } | undefined>(tx.objectStore(META).get('directory-baseline-v1'));
    return row?.value ?? null;
  }

  async saveDirectoryBaseline(groups: VisibleGroupRecord[]): Promise<void> {
    const db = await this.open();
    const tx = db.transaction([META], 'readwrite');
    const done = transactionDone(tx);
    await requestDone(tx.objectStore(META).put({ key: 'directory-baseline-v1', value: groups }));
    await done;
  }

  async loadDirectorySyncState(): Promise<DirectorySyncState | null> {
    const db = await this.open();
    const tx = db.transaction([META], 'readonly');
    const meta=tx.objectStore(META);
    this.directoryJournalKey??=`directory-sync-v1/receiver/${randomInstanceId()}`;
    const own=await requestDone<{value:DirectorySyncState}|undefined>(meta.get(this.directoryJournalKey));
    if(own)return own.value;
    const latest=await requestDone<{value:DirectorySyncState}|undefined>(meta.get('directory-sync-v1'));
    if(!latest)return null;
    const leases=await requestDone<{value:Record<string,number>}|undefined>(meta.get('directory-journal-leases-v1'));
    const keys=Object.entries(leases?.value??{}).filter(([key,at])=>key.startsWith('directory-sync-v1/receiver/')&&Date.now()-at<7*86400000).map(([key])=>key);
    const rows=await Promise.all(keys.map(key=>requestDone<{value:DirectorySyncState}|undefined>(meta.get(key))));
    const value={...latest.value,pending:[...(latest.value.pending??[])],pendingSync:[...(latest.value.pendingSync??[])],knownMemberships:{...latest.value.knownMemberships}};
    const tasks=new Map(value.pendingSync.map(task=>[task.groupId,task]));
    const hints=new Map(value.pending.map(hint=>[JSON.stringify([hint.groupId,hint.membershipGeneration,hint.memberRevision,hint.event]),hint]));
    for(const row of rows){
      if(!row)continue;
      if(row.value.serverStartMs>0)value.serverStartMs=Math.min(value.serverStartMs||row.value.serverStartMs,row.value.serverStartMs);
      for(const [id,generation] of Object.entries(row.value.knownMemberships??{}))value.knownMemberships[id]=Math.max(value.knownMemberships[id]??0,generation);
      for(const task of row.value.pendingSync??[]){const prior=tasks.get(task.groupId);if(!prior||task.membershipGeneration>prior.membershipGeneration)tasks.set(task.groupId,task);}
      for(const hint of row.value.pending??[])hints.set(JSON.stringify([hint.groupId,hint.membershipGeneration,hint.memberRevision,hint.event]),hint);
    }
    value.pendingSync=[...tasks.values()].filter(task=>(value.knownMemberships[task.groupId]??0)<task.membershipGeneration);value.pending=[...hints.values()];
    // 恢复其他实例的待处理提示，但不据此推进最近检查点的服务器游标。
    if(value.pending.length)value.pendingCursor=value.changeCursor;
    return value;
  }

  async saveDirectorySyncState(state: DirectorySyncState): Promise<void> {
    const db = await this.open();
    const tx = db.transaction([META], 'readwrite');
    const done = transactionDone(tx);
    const meta=tx.objectStore(META),now=Date.now();
    this.directoryJournalKey??=`directory-sync-v1/receiver/${randomInstanceId()}`;
    const previous=await requestDone<{value:DirectorySyncState}|undefined>(meta.get('directory-sync-v1'));
    const starts=[state.serverStartMs,previous?.value.serverStartMs].filter((v):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0);
    const known={...previous?.value.knownMemberships};
    for(const [id,generation] of Object.entries(state.knownMemberships??{}))known[id]=Math.max(known[id]??0,generation);
    const value={...state,serverStartMs:starts.length?Math.min(...starts):0,knownMemberships:known,pendingSync:state.pendingSync.filter(task=>(known[task.groupId]??0)<task.membershipGeneration)};
    const prior=await requestDone<{value:Record<string,number>}|undefined>(meta.get('directory-journal-leases-v1'));
    const leases={...prior?.value};
    for(const [key,at] of Object.entries(leases))if(key.startsWith('directory-sync-v1/receiver/')&&now-at>=7*86400000){await requestDone(meta.delete(key));delete leases[key];}
    leases[this.directoryJournalKey]=now;
    await requestDone(meta.put({key:this.directoryJournalKey,value}));
    await requestDone(meta.put({key:'directory-sync-v1',value}));
    await requestDone(meta.put({key:'directory-journal-leases-v1',value:leases}));
    await done;
  }
}

/** The closed set of object stores, exported for fake IndexedDB implementations. */
export const AG_MESSAGE_STORE_NAMES = STORE_NAMES;
export const AG_MESSAGE_DB_NAME = DB_NAME;
export const AG_MESSAGE_DB_VERSION = DB_VERSION;
