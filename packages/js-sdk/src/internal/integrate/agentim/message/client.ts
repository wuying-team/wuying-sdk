/**
 * AgMessageClient: the public Web client of the AG virtual-group message
 * link (agmsg/v1).
 *
 * Construction performs no network access and reads no credential. The client
 * owns two independent long connections derived from one gateway address:
 *
 *  - the group message link (`/agmsg/v1/ws`) carries hello/publish/delivery/
 *    history/call frames and performs the visible-group sync;
 *  - the control relay link (`/relay/v1/ws`) is a separate relay/v1 session
 *    whose state is observable independently. Its failure never disables the
 *    group message link.
 *
 * Facts this client never fabricates:
 *  - a durable publish succeeds when Kafka acceptance is proved; OTS
 *    `persisted` is a separate fact recovered through state/history;
 *  - a timeout or a lost socket never becomes a definite failure: it is
 *    reported as PERSISTENCE_UNKNOWN with a frozen retry handle;
 *  - a handler failure blocks only that group's appliedSeq (retried, never
 *    skipped or force-advanced);
 *  - a locally merged self-publish is never reported as a remote delivery.
 */

import { canonicalByteLength, canonicalHash, canonicalize, utf8ByteLength } from './canonical';
import { OnDemandSync, type GroupSyncState } from './on-demand';
import { DirectoryLane } from './directory-lane';
import { DirectoryRequests } from './directory-requests';
import { createClientInfo, type ClientInfo } from '../client-info';
import {
  AgMessageError, agMessageError, clientClosedError, isStorageError, linkOfflineError, toAgMessageError,
} from './errors';
import {
  AGMSG_DEFAULTS, CONVERSATION_ID_PREFIX, DATA_LIMIT_MODE_256K_V1, DEFAULT_PUBLISH_DATA_BYTES,
  DRAIN_MODE_V1, DURABLE_BATCH_MODE_ORDERED_V1, GROUP_ID_PREFIX, STREAM_BATCH_EXPANDED_CUTOFF_BYTES,
  STREAM_BATCH_LEGACY_CUTOFF_BYTES, STREAM_BATCH_MAX_ITEMS, STREAM_BATCH_MODE_ORDERED_V1,
  STREAM_BATCH_OPERATION, STREAM_DEFAULTS, STREAM_MODE_REPLAY_V1,
  callFrame, decodeFrame, encodeClientFrame, helloFrame, historyGetFrame, pingFrame,
  pongFrame, publishFrame, publishStateGetFrame,
  isVirtualConversationId, isVirtualGroupId, compareSeq, nextSeq,
  type AgMessageClientFrame, type AgMessageFrame, type CallResultFrame, type DeliveryFrame, type DrainFrame,
  type ErrorFrame, type HistoryPageFrame, type PublishResultFrame, type WelcomeFrame,
} from './protocol';
import {
  IndexedDbAgMessageStore, ZERO_SEQ, defaultGroupState, supportsDurableBatchStore,
  type AgMessageStore, type AppendDurableResult, type DirectoryPendingSync, type DirectorySyncState, type DurableRecord, type GroupCursors,
  type GroupState, type IndexedDbFactoryLike, type OutboundEnvelope, type StreamSendState, type VisibleGroupRecord,
} from './store';
import { normalizeDurableBatchOptions } from './durable-batch';
import { DurableBatchSender, type DurableBatchPublishInput } from './durable-batch-sender';
import {
  StreamReceive, assertStreamId, parseStreamHistoryResult, parseStreamListResult, parseStreamState,
  type StreamHistoryQuery, type StreamListQuery, type StreamStateQuery,
} from './stream';
import { AgMessageTransport, type TransportState } from './transport/agmsg-transport';
import { resolveGatewayUrls, type WebSocketFactory } from './transport/websocket';
import { RelayClient } from '../relay/client';
import { RelayError } from '../relay/errors';
import type {
  CallOptions as RelayCallOptions, CancelAck as RelayCancelAck, ConnectionState as RelayConnectionState,
  HistoryPage as RelayHistoryPage, HistoryQuery as RelayHistoryQuery, LateResponse as RelayLateResponse,
  RelayMessageHandler, RelayRequestHandler, RelayResult, RequestOptions as RelayRequestOptions,
  RequestState as RelayRequestState, RetryEnvelope as RelayRetryEnvelope, SendOptions as RelaySendOptions,
  SendReceipt as RelaySendReceipt,
} from '../relay/types';
import type {
  AgMessageAdvancedOptions, AgMessageCredential, AgMessageLink, AgMessageLinkState, AgMessageLinkStatus,
  AgMessageOptions, AgMessageTiming, CredentialsProvider, DeliveryHandler, DeliveryMessage, DevicePresence,
  DirectoryBatchResult, DirectoryChange, DirectoryChangesPage, DirectoryPage, HistoryPage,
  HistoryQuery, HistoryRecord, JSONValue, NormalizedDurableBatchOptions, PublishOptions, PublishReceipt,
  PublishRetryHandle, PublishState,
  StreamDeliveryPacket, StreamEventHandler, StreamEvent, StreamHistoryPage, StreamListResult, StreamPhase,
  StreamPublishOptions, StreamState, Unsubscribe, VisibleGroup,
} from './types';

/* -------------------------------------------------------------------------- */
/* Defaults                                                                    */
/* -------------------------------------------------------------------------- */

export const DEFAULT_AG_MESSAGE_TIMING: AgMessageTiming = {
  heartbeatMs: AGMSG_DEFAULTS.heartbeatMs,
  presenceLeaseMs: AGMSG_DEFAULTS.presenceLeaseMs,
  writeTimeoutMs: AGMSG_DEFAULTS.writeTimeoutMs,
  helloWaitMs: AGMSG_DEFAULTS.helloWaitMs,
  reconnectInitialBackoffMs: AGMSG_DEFAULTS.reconnectInitialBackoffMs,
  reconnectMaxBackoffMs: AGMSG_DEFAULTS.reconnectMaxBackoffMs,
  outboundQueueFrames: AGMSG_DEFAULTS.outboundQueueFrames,
  outboundQueueBytes: AGMSG_DEFAULTS.outboundQueueBytes,
  acceptTimeoutMs: 10000,
  syncTimeoutMs: 10000,
  reconcileIntervalMs: 30000,
  applyRetryMinMs: 200,
  applyRetryMaxMs: 5000,
};

const MAX_HISTORY_PAGES = 10000;
const HISTORY_FRAME_HEADROOM_BYTES = 1024;

/** Estimate only: the Gateway remains authoritative for the encoded budget. */
function nextBackfillPageLimit(records: HistoryPageFrame['records']): number {
  if (records.length === 0) return AGMSG_DEFAULTS.historyPageDefaultLimit;
  const bytes = records.reduce((sum, record) => sum + utf8ByteLength(JSON.stringify(record)) + 1, 0);
  return Math.max(1, Math.min(AGMSG_DEFAULTS.historyPageMaxLimit,
    Math.floor((AGMSG_DEFAULTS.frameBytes - HISTORY_FRAME_HEADROOM_BYTES) / Math.ceil(bytes / records.length))));
}
// 全量目录每20页让出一次事件循环，不把页预算当成群数量上限。
const DIRECTORY_PAGES_PER_TURN = 20;
const MAX_TRANSIENT_DEDUP = 1024;
const DIRECTORY_DEFAULT_RECONCILE_MS = 1_800_000;
const DIRECTORY_PAGE_LIMIT = AGMSG_DEFAULTS.memberListDefaultLimit;
const DIRECTORY_CHANGE_LIMIT = AGMSG_DEFAULTS.memberListDefaultLimit;
/** 对账完成后最多顺带消费的变化页数；剩余变化由常规增量任务继续，避免无界占用一个 tick。 */
const DIRECTORY_POST_SCAN_PAGES = 1;
const DIRECTORY_BACKOFF_INITIAL_MS = 1_000;
const DIRECTORY_BACKOFF_MAX_MS = 5 * 60_000;
/** 批读明确返回这些码才允许撤销本地目录；其他失败保持原状态等待重试。 */
const DIRECTORY_REVOKE_CODES = new Set(['NOT_FOUND', 'NOT_VIRTUAL_GROUP_MEMBER', 'VIRTUAL_GROUP_CLOSED']);

/** 旧连接/身份代际的目录任务；只用于静默停止，不作为用户错误上报。 */
class StaleDirectoryTaskError extends Error {}

export function agMessageRandomId(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._:-';
  let out = 'f-';
  for (let i = 0; i < 32; i += 1) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

function relayLinkState(state: RelayConnectionState): AgMessageLinkState {
  switch (state) {
    case 'connected': return 'ready';
    case 'authenticating': return 'authenticated';
    case 'reconnecting': return 'degraded';
    case 'closed': return 'closed';
    default: return 'connecting';
  }
}

import type { InitialSyncProgress } from './types';

interface NormalizedOptions {
	relayMaxDataBytes: number;
	clientInfo: ClientInfo;
  groupMessageUrl: string;
  controlRelayUrl: string;
  credentials: CredentialsProvider;
  timing: AgMessageTiming;
  advanced: AgMessageAdvancedOptions;
  initialSync: { readyGroupLimit: number; waitForAllGroups: boolean };
  directory: { reconcileIntervalMs: number };
  /** 显式启用 stream replay_v1；缺省关闭，普通消息行为完全不变。 */
  streaming: boolean;
  /** machine使用独立存储namespace与desktop握手；human缺省路径完全不变。 */
  identityRole: 'human' | 'machine';
  /** 只发布不接收；跳过热群/目录/对账，welcome后直接Ready。 */
  publishOnly: boolean;
  /** 只有machine可启用；null表示走原有单条publish路径。 */
  durableBatch: NormalizedDurableBatchOptions | null;
}

interface PendingExchange {
  kind: string;
  resolve: (frame: AgMessageFrame) => void;
  reject: (error: AgMessageError) => void;
  timer: ReturnType<typeof setTimeout> | null;
  groupId: string | null;
  clientMessageId: string | null;
}

interface ConnectWaiter {
  resolve: () => void;
  reject: (error: AgMessageError) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

/* -------------------------------------------------------------------------- */
/* Client                                                                      */
/* -------------------------------------------------------------------------- */

export class AgMessageClient {
  private readonly onDemand: OnDemandSync | null;
  private readonly snapshotTargets = new Map<string, string>();
  private readonly appliedWaiters = new Map<string, Set<{ target: bigint; resolve(): void; reject(error: unknown): void }>>();
  private readonly membershipEpochs = new Map<string, number>();
  private readonly options: NormalizedOptions;
  private readonly store: AgMessageStore;
  /** 仅machine使用（缺省开启、显式false关闭）；human路径完全不走这里。 */
  private readonly durableSender: DurableBatchSender | null;
  /** 只有本连接welcome明确回显ordered_v1才允许写任何批次。 */
  private durableBatchNegotiated = false;
  private streamBatchNegotiated = false;
  private dataLimit256K = false;
  private maxPublishDataBytes = DEFAULT_PUBLISH_DATA_BYTES;
  private lastDisconnectedAtMs = 0;
  private deferredFullSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private helloExtState: {
    drain: boolean;
    streamBatch: boolean;
    dataLimit: boolean;
    credential: AgMessageCredential | null;
    fallbackSent: boolean;
  } = { drain: false, streamBatch: false, dataLimit: false, credential: null, fallbackSent: false };

  private closed = false;
  private identityPromise: Promise<string> | null = null;
  private instanceId = '';
  private groupTransport: AgMessageTransport | null = null;
  private relayClient: RelayClient | null = null;
  private relayRequestHandler: RelayRequestHandler | null = null;
  private relayMessageHandler: RelayMessageHandler | null = null;
  private readonly relayLateHandlers = new Set<(response: RelayLateResponse) => void>();
  private readonly relayLateUnsubscribers = new Map<(response: RelayLateResponse) => void, Unsubscribe>();
  private readonly relayErrorHandlers = new Set<(error: RelayError) => void>();
  private groupConnecting = false;

  private groupState: AgMessageLinkState = 'connecting';
  private controlState: AgMessageLinkState = 'connecting';
  private groupHandshakeDone = false;
  private everReady = false;
  private helloFrameId: string | null = null;
  private helloDeclaration: { userId?: string; platformId?: number } = {};
  private helloWaitTimer: ReturnType<typeof setTimeout> | null = null;
  private boundUserId: string | null = null;
  private boundBatchOwnerUserId: string | null = null;
  private userIdValue: string | null = null;
  private sessionIdValue: string | null = null;
  private serverTimeOffsetMs: number | null = null;
  private groupWelcomeServerTimeMs = 0;
  private connectionGeneration = 0;
  /** 冷启动/周期对账最多一个全量pass在途，防止并发重复扫描全部群。 */
  private groupPassRunning: Promise<void> | null = null;
  private readonly backfillRuns = new Map<string, { generation: number; promise: Promise<boolean> }>();
  private connectWaiters: ConnectWaiter[] = [];
  /** 本连接冻结的优先集合；失败不能替换别的群来凑满Ready条件。 */
  private priorityGroups: Set<string> | null = null;
  private readonly noLongerEntitled = new Set<string>();
  private syncProgressValue: InitialSyncProgress = { phase: 'idle', priorityTotal: 0, priorityCompleted: 0, discoveredGroups: 0, syncedGroups: 0, discoveryComplete: false, failedGroups: [], generation: 0 };
  private readonly syncProgressHandlers = new Set<(progress: InitialSyncProgress) => void>();
  private syncAbort: AbortController | null = null;

  private readonly pending = new Map<string, PendingExchange>();
  private readonly inboundTasks = new Set<Promise<void>>();
  private readonly publishByClient = new Map<string, string>();
  private readonly statusHandlers = new Set<(status: AgMessageLinkStatus) => void>();
  private readonly errorHandlers = new Set<(error: AgMessageError) => void>();
  private deliveryHandler: DeliveryHandler | null = null;
  private readonly receivedHandlers = new Set<(message: DeliveryMessage) => void>();
  /** opaque stream outlet (replay_v1); payloads are never parsed by the SDK. */
  private readonly streamEventHandlers = new Set<StreamEventHandler>();
  /** per (groupId, streamId) send serialization; a failed task never poisons the chain. */
  private readonly streamSendChains = new Map<string, Promise<unknown>>();
  /** welcome echo gates stream publishing; reset on every socket loss. */
  private streamNegotiated = false;
  private readonly streamReceive: StreamReceive;
  private readonly streamBatchLanes = new Map<string, {
    inFlight: boolean;
    pending: Array<{
      groupId: string;
      streamId: string;
      phase: StreamPhase;
      data: JSONValue;
      dataHash: string;
      dataBytes: number;
      clientMessageId: string;
      resolve: (receipt: PublishReceipt) => void;
      reject: (error: unknown) => void;
    }>;
  }>();

  private readonly applyRunning = new Set<string>();
  private readonly pendingApplyGroups = new Set<string>();
  private readonly transientQueue = new Map<string, Array<{ order: number; message: DeliveryMessage }>>();
  private readonly transientSeen = new Map<string, Set<string>>();
  private readonly transientDedupOrder = new Map<string, string[]>();
  private readonly transientNextOrder = new Map<string, number>();
  private readonly transientDraining = new Set<string>();
  private readonly blockedGroups = new Set<string>();
  private readonly applyRetryAttempts = new Map<string, number>();

  private reconcileTimer: ReturnType<typeof setInterval> | null = null;
  /** 目录增量/对账共用单任务；不占用消息补拉槽位。 */
  private directoryTask: Promise<void> | null = null;
  private directoryState: DirectorySyncState | null = null;
  private directoryStateLoaded = false;
  private initialDirectoryRestore: Promise<void> | null = null;
  private directoryFailures = 0;
  private directoryBackoffUntilMs = 0;
  private directoryDisabled = false;
  private directoryPersistenceReported = false;
  /** 连接/身份代际；旧代际的目录任务不得在await后写入新会话。 */
  private directoryGeneration = 0;
  private directoryLane: DirectoryLane | null = null;
  private readonly directoryRequests=new DirectoryRequests();
  /** 有界错峰，避免同一时刻集中启动全量对账。 */
  private readonly directoryStaggerMs: number;
  private directoryCursorRetryAtMs = 0;
  /** 本轮完整对账已见的 groupId；只做有界存在性判定，不常驻整页记录。 */
  private readonly directorySeen = new Set<string>();
  /** 扫描结束后仍有大量变化时，下个时间片继续 catch-up，不提前提交完成。 */
  private directoryScanDone = false;
  private directoryReconcileRevoked: string[] = [];
  private readonly deviceHandlers = new Set<(presence: DevicePresence) => void>();
  private deviceTargets: string[] = [];
  private readonly deviceStates = new Map<string, DevicePresence>();
  private deviceGeneration = 0;
  private devicePollTimer: ReturnType<typeof setInterval> | null = null;
  private devicePollRunning = false;

  constructor(options: AgMessageOptions) {
    if (options === null || typeof options !== 'object') {
      throw agMessageError('INVALID_ARGUMENT', 'AgMessageClient requires an options object');
    }
    if (typeof options.credentials !== 'function') {
      throw agMessageError('INVALID_ARGUMENT', 'a token provider is required');
    }
    const advanced = options.advanced ?? {};
    const relayLimit = options.relayMaxDataBytes ?? 10 * 1024 * 1024;
    if (!Number.isSafeInteger(relayLimit) || relayLimit < 1 || relayLimit > 10 * 1024 * 1024)
      throw agMessageError('INVALID_ARGUMENT', 'relayMaxDataBytes must be within [1,10485760]');
    if (options.streaming !== undefined && typeof options.streaming !== 'boolean')
      throw agMessageError('INVALID_ARGUMENT', 'streaming must be a boolean');
    const identityRole = options.identityRole ?? 'human';
    if (identityRole !== 'human' && identityRole !== 'machine')
      throw agMessageError('INVALID_ARGUMENT', "identityRole must be 'human' or 'machine'");
    if (options.publishOnly !== undefined && typeof options.publishOnly !== 'boolean')
      throw agMessageError('INVALID_ARGUMENT', 'publishOnly must be a boolean');
    if (options.publishOnly === true && identityRole !== 'machine')
      throw agMessageError('INVALID_ARGUMENT', "publishOnly requires identityRole='machine'");
    if (options.publishOnly === true && options.streaming === true)
      throw agMessageError('INVALID_ARGUMENT', 'publishOnly cannot negotiate stream replay; it receives no group messages');
    // 只有machine可启用；human传入时直接拒绝，绝不改变人端旧路径。
    const durableBatch = normalizeDurableBatchOptions(options.durableBatch, identityRole);
    if (options.directory !== undefined && (options.directory === null || typeof options.directory !== 'object' || Array.isArray(options.directory)))
      throw agMessageError('INVALID_ARGUMENT', 'directory must be an options object');
    const directoryInterval = options.directory?.reconcileIntervalMs ?? DIRECTORY_DEFAULT_RECONCILE_MS;
    if (!Number.isSafeInteger(directoryInterval) || directoryInterval <= 0)
      throw agMessageError('INVALID_ARGUMENT', 'directory.reconcileIntervalMs must be a positive integer');
  if (options.initialSync !== undefined && (options.initialSync === null || typeof options.initialSync !== 'object' || Array.isArray(options.initialSync)))
    throw agMessageError('INVALID_ARGUMENT', 'initialSync must be an options object');
  const requestedLimit = options.initialSync?.readyGroupLimit;
  // 热点数只控制预加载范围，首个完整应用的群即可Ready。
  const readyGroupLimit = requestedLimit === undefined || requestedLimit === 0 ? 5 : requestedLimit;
  if (!Number.isSafeInteger(readyGroupLimit) || readyGroupLimit < 1 || readyGroupLimit > 100
    || (options.initialSync?.waitForAllGroups !== undefined && typeof options.initialSync.waitForAllGroups !== 'boolean')) {
    throw agMessageError('INVALID_ARGUMENT', 'initialSync requires readyGroupLimit within [1,100] and a boolean waitForAllGroups');
  }
    const urls = resolveGatewayUrls(options.gateway, advanced);
    let clientInfo: ClientInfo;
    try { clientInfo = createClientInfo(options.clientId); }
    catch { throw agMessageError('INVALID_ARGUMENT', 'invalid connection client information'); }
    this.options = {
      relayMaxDataBytes: options.relayMaxDataBytes ?? 10 * 1024 * 1024,
      groupMessageUrl: urls.groupMessageUrl,
      controlRelayUrl: urls.controlRelayUrl,
      credentials: options.credentials,
      clientInfo,
      timing: { ...DEFAULT_AG_MESSAGE_TIMING, ...(advanced.timing ?? {}) },
      advanced,
    initialSync: { readyGroupLimit, waitForAllGroups: options.initialSync?.waitForAllGroups ?? false },
    directory: { reconcileIntervalMs: directoryInterval },
    streaming: options.streaming === true,
    identityRole,
    publishOnly: options.publishOnly === true,
    durableBatch,
    };
    this.directoryStaggerMs=Math.floor(Math.random()*Math.min(60_000,directoryInterval/10));
    const factory = advanced.indexedDBFactory
      ?? (globalThis as { indexedDB?: IndexedDbFactoryLike }).indexedDB;
    if (!factory) {
      throw agMessageError(
        'INTERNAL',
        'IndexedDB is unavailable in this runtime; the ag-message entry needs durable local storage',
        { storage: true },
      );
    }
    if (advanced.storageDatabaseName !== undefined && (typeof advanced.storageDatabaseName !== 'string' || !advanced.storageDatabaseName))
      throw agMessageError('INVALID_ARGUMENT', 'invalid storage database name');
    // machine与human使用不同scope，即使同一登录人也不会互相覆盖待发队列。
    const storageScope = identityRole === 'machine' ? `${urls.groupMessageUrl}\u0000machine` : urls.groupMessageUrl;
    this.store = new IndexedDbAgMessageStore(factory as IndexedDbFactoryLike, advanced.storageDatabaseName, storageScope);
    this.streamReceive = new StreamReceive({
      // Low-level onDelivery keeps receiving stream packets (in seq order) and
      // the opaque outlet gets the same packet plus replays; nothing is parsed.
      packet: (packet) => { this.handleStreamPacket(packet); },
      lifecycle: (event) => { this.emitStreamEvent(event); },
      error: (error) => { this.report(error); },
      history: (query) => this.fetchStreamHistory(query),
      // Fence: replay emissions stop once the connection epoch or the observed
      // membership generation of the group has moved.
      fence: (groupId) => ({
        epoch: this.connectionGeneration,
        generation: this.membershipEpochs.get(groupId) ?? 0,
      }),
    });
    this.onDemand = (this.options.initialSync.waitForAllGroups || this.options.publishOnly) ? null : new OnDemandSync({
      restorePending: () => this.restoreInitialDirectoryTasks(),
      serverStart: () => this.loadDirectoryServerStart(),
      recent: () => this.loadRecentSelection(this.connectionGeneration),
      probe: async cursor => { const page = await this.fetchDirectoryPage({ cursor, limit: AGMSG_DEFAULTS.memberListDefaultLimit }); return { ...page, more: page.hasMore }; },
      directory: async () => { await this.refreshVisibleGroups(); return this.store.loadVisibleGroups(); },
      group: async id => {
        const reply = await this.exchange('call', callFrame({ frameId: this.newId(), operation: 'get_virtual_group', request: { groupId: id } }));
        const g = toVisibleGroupRecord((reply as CallResultFrame).result);
        if (!g || g.groupId !== id) throw agMessageError('CONFLICT','invalid group projection');
        if (g.status !== 'ready') throw agMessageError('VIRTUAL_GROUP_CLOSED','group is unavailable');
        if(g.membershipGeneration<1)throw agMessageError('NOT_VIRTUAL_GROUP_MEMBER','group projection does not prove membership');
        await this.cacheGroupRecord(g); return g;
      },
      cache: groups => this.cacheDirectoryRecords(groups),
      loadBaseline: () => this.store.loadDirectoryBaseline?.() ?? Promise.resolve(null),
      saveBaseline: groups => this.store.saveDirectoryBaseline?.(groups) ?? Promise.resolve(),
      sync: id => this.syncAppliedGroup(id), revoke: (id,generation) => this.removeGroup(id,generation),
      ready: () => { if (this.isGroupUsable()) { this.everReady = true; this.setGroupState('ready'); this.resolveConnectWaiters(); queueMicrotask(()=>{void this.runDirectoryTask();}); } },
      error: error => this.report(toAgMessageError(error, 'INTERNAL')),
      progress: () => { if(this.onDemand)this.updateSyncProgress(this.connectionGeneration,{...this.onDemand.progress(),generation:this.connectionGeneration} as InitialSyncProgress); },
    });
    this.onDemand?.subscribe(()=>this.updateSyncProgress(this.connectionGeneration,{...this.onDemand!.progress(),generation:this.connectionGeneration} as InitialSyncProgress));
    if (durableBatch !== null) {
      if (!supportsDurableBatchStore(this.store)) {
        throw agMessageError('INTERNAL', 'the configured store does not implement the durable batch queue');
      }
      this.durableSender = new DurableBatchSender({
        store: this.store,
        options: durableBatch,
        explicitMaxRequestBytes: typeof options.durableBatch === 'object'
          && options.durableBatch !== null
          && options.durableBatch.maxRequestBytes !== undefined,
        // 每个Client独立owner；实例ID跨Tab共享，不能作为单写身份。
        ownerId: agMessageRandomId(),
        ports: {
          isOnline: () => this.durableBatchNegotiated && this.isGroupUsable(),
          call: async (frame) => {
            const groupId = typeof frame.request.groupId === 'string' ? frame.request.groupId : undefined;
            const reply = await this.exchange('durable_batch_publish', frame, { groupId });
            return reply as CallResultFrame;
          },
          newFrameId: () => this.newId(),
          now: () => this.wallNow(),
          random: this.options.advanced.random ?? Math.random,
          report: error => this.report(error),
        },
      });
    } else {
      this.durableSender = null;
    }
  }

  /** 单群可用状态与群生命周期status分离，观察者注册时立即重放当前状态。 */
  getGroupSyncState(groupId: string): GroupSyncState | null { return this.onDemand?.get(groupId) ?? null; }
  /**
   * 只读本地权限栅栏：目录批读合并可能先更新成员代际、稍后才通知同步状态。
   * 旧群状态或晚到响应不能跨越这个窗口；未知/已撤权一律不视为当前成员。
   */
  isCurrentGroupMembership(groupId:string,membershipGeneration:number):boolean {
    return !this.closed&&Number.isSafeInteger(membershipGeneration)&&membershipGeneration>0
      &&!this.noLongerEntitled.has(groupId)&&this.membershipEpochs.get(groupId)===membershipGeneration;
  }
  /** 仅复核既有本地成员快照，不创建provisional状态、不刷新目录、不修复或写入。 */
  async isStoredGroupMembershipCurrent(groupId:string,conversationId:string,membershipGeneration:number):Promise<boolean> {
    if(!this.isCurrentGroupMembership(groupId,membershipGeneration))return false;
    const state=await this.store.loadGroupState(groupId);
    return this.isCurrentGroupMembership(groupId,membershipGeneration)&&state?.visible===true
      &&state.status==='ready'&&state.membershipGeneration===membershipGeneration&&state.conversationId===conversationId;
  }
  listGroupSyncStates(): GroupSyncState[] { return this.onDemand?.list() ?? []; }
  /** 目录就绪只等待鉴权，不等待任一历史群Ready，供业务选择需要同步的会话。 */
  async refreshGroupDirectory():Promise<void> {
    await this.waitForGroupDirectory();
    if(this.onDemand)await this.onDemand.refreshDirectory();else await this.refreshVisibleGroups();
  }
  /** 只等待IM鉴权，不执行列群，也不等待历史应用。 */
  async waitForGroupDirectory():Promise<void> {
    if (!this.isGroupUsable()) await new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(()=>finish(linkOfflineError()),this.options.timing.helloWaitMs);
      let dispose:Unsubscribe=()=>{};
      const finish=(error?:unknown)=>{clearTimeout(timer);dispose();error?reject(error):resolve();};
      dispose=this.onStatus(status=>{if(status.link==='group_message'){if(this.isGroupUsable())finish();else if(status.state==='closed')finish(clientClosedError());}});
      if(this.isGroupUsable())finish();else if(this.closed)finish(clientClosedError());
    });
  }
  /** Metadata hint only; never activates a cold group or changes its cursors. */
  onColdGroupUpdate(handler:(groupId:string)=>void):Unsubscribe {
    if(typeof handler!=='function')throw agMessageError('INVALID_ARGUMENT','cold group observer must be a function');
    return this.onDemand?.subscribeColdUpdates(handler)??(()=>{});
  }
  subscribeGroupSyncStates(handler: (state: GroupSyncState) => void): Unsubscribe {
    if (typeof handler !== 'function') throw agMessageError('INVALID_ARGUMENT','group sync observer must be a function');
    return this.onDemand?.subscribe(handler) ?? (() => {});
  }

  /** 只在本轮连续历史和应用水位都达标后返回；不轮询IndexedDB，不等待UI渲染。 */
  private async syncAppliedGroup(groupId: string): Promise<{ targetSeq: string; receivedSeq: string; appliedSeq: string }> {
    const generation = this.connectionGeneration;
    if (!await this.backfillGroup(groupId, generation)) throw agMessageError('INTERNAL','group history synchronization failed',{groupId});
    const targetSeq = this.snapshotTargets.get(groupId);
    if (targetSeq === undefined) throw agMessageError('INTERNAL','group snapshot target is unavailable',{groupId});
    const initial = await this.store.loadCursors(groupId);
    this.onDemand?.recordCursors(groupId,initial.receivedSeq,initial.appliedSeq);
    if (BigInt(initial.appliedSeq) < BigInt(targetSeq)) {
      if (!this.deliveryHandler) throw agMessageError('INVALID_ARGUMENT','register delivery handler before waiting for group readiness',{groupId});
      await new Promise<void>((resolve,reject) => {
        const entries = this.appliedWaiters.get(groupId) ?? new Set();
        const finish = (error?: unknown) => { clearTimeout(timer); entries.delete(waiter); if (entries.size === 0) this.appliedWaiters.delete(groupId); error ? reject(error) : resolve(); };
        const waiter = { target: BigInt(targetSeq), resolve: () => finish(), reject: (error: unknown) => finish(error) };
        const timer = setTimeout(() => finish(agMessageError('INTERNAL','group business application is not complete',{groupId})),this.options.timing.syncTimeoutMs);
        entries.add(waiter); this.appliedWaiters.set(groupId,entries);
        // 注册后再读一次，覆盖初读和注册之间MarkApplied已经提交的竞态。
        void this.store.loadCursors(groupId).then(c => this.appliedAdvanced(groupId,c.appliedSeq),finish);
        this.wakeApply(groupId);
      });
    }
    if (generation !== this.connectionGeneration || !this.isGroupUsable()) throw linkOfflineError({groupId});
    const cursors = await this.store.loadCursors(groupId);
    return {targetSeq,receivedSeq:cursors.receivedSeq,appliedSeq:cursors.appliedSeq};
  }

  private appliedAdvanced(groupId: string, seq: string): void {
    for (const waiter of [...(this.appliedWaiters.get(groupId) ?? [])]) if (BigInt(seq) >= waiter.target) waiter.resolve();
  }
  private cancelAppliedWaiters(error: unknown): void {
    for (const list of [...this.appliedWaiters.values()]) for (const waiter of [...list]) waiter.reject(error);
  }

  /* ---------------------------------------------------------------------- */
  /* Observation                                                             */
  /* ---------------------------------------------------------------------- */

  get clientInstanceId(): string {
    return this.instanceId;
  }

  get userId(): string | null {
    return this.userIdValue;
  }

  get sessionId(): string | null {
    return this.sessionIdValue;
  }

  /** Per-link state. The default is the group message link. */
  linkState(link: AgMessageLink = 'group_message'): AgMessageLinkState {
    return link === 'control_relay' ? this.controlState : this.groupState;
  }

  onStatus(handler: (status: AgMessageLinkStatus) => void): Unsubscribe {
    if (typeof handler !== 'function') {
      throw agMessageError('INVALID_ARGUMENT', 'onStatus requires a function');
    }
    this.statusHandlers.add(handler);
    return () => { this.statusHandlers.delete(handler); };
  }

  onError(handler: (error: AgMessageError) => void): Unsubscribe {
    if (typeof handler !== 'function') {
      throw agMessageError('INVALID_ARGUMENT', 'onError requires a function');
    }
    this.errorHandlers.add(handler);
    return () => { this.errorHandlers.delete(handler); };
  }

  /** Registers the single delivery handler. A second registration throws. */
  onDelivery(handler: DeliveryHandler): Unsubscribe {
    if (typeof handler !== 'function') {
      throw agMessageError('INVALID_ARGUMENT', 'onDelivery requires a function');
    }
    if (this.deliveryHandler) {
      throw agMessageError('CONFLICT', 'a delivery handler is already registered for this client');
    }
    this.deliveryHandler = handler;
    for (const groupId of [...this.pendingApplyGroups]) this.wakeApply(groupId);
    for (const groupId of [...this.transientQueue.keys()]) this.wakeTransient(groupId);
    return () => {
      if (this.deliveryHandler === handler) this.deliveryHandler = null;
    };
  }

  /** Advisory live notification after an authenticated durable frame reaches the local inbox.
   * It does not advance appliedSeq and must never be used as the durable ACK. */
  onReceived(handler: (message: DeliveryMessage) => void): Unsubscribe {
    if (typeof handler !== 'function') throw agMessageError('INVALID_ARGUMENT', 'onReceived requires a function');
    this.receivedHandlers.add(handler);
    return () => { this.receivedHandlers.delete(handler); };
  }

  /**
   * Optional opaque stream outlet (replay_v1). Emits ordered packet events
   * (live deliveries plus bounded gap replays) and explicit lifecycle events
   * (`closed` / `truncated` / `not_found`). Payload `data` is never parsed or
   * rewritten by the SDK. Purely additive: it does not change onDelivery,
   * sendMessageStream or any existing interface.
   */
  subscribeStreamEvents(handler: StreamEventHandler): Unsubscribe {
    if (typeof handler !== 'function') {
      throw agMessageError('INVALID_ARGUMENT', 'onStreamEvent requires a function');
    }
    this.streamEventHandlers.add(handler);
    return () => { this.streamEventHandlers.delete(handler); };
  }

  /** Register the single inbound synchronous relay handler before connect. */
  onRelayRequest(handler: RelayRequestHandler): void {
    if (typeof handler !== 'function') {
      throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'onRelayRequest requires a function' });
    }
    if (this.relayRequestHandler) {
      throw new RelayError({ code: 'REQUEST_CONFLICT', message: 'a relay request handler is already registered' });
    }
    this.relayRequestHandler = handler;
    this.relayClient?.onRequest(handler);
  }

  /** Register the single inbound asynchronous relay handler before connect. */
  onRelayMessage(handler: RelayMessageHandler): void {
    if (typeof handler !== 'function') {
      throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'onRelayMessage requires a function' });
    }
    if (this.relayMessageHandler) {
      throw new RelayError({ code: 'REQUEST_CONFLICT', message: 'a relay message handler is already registered' });
    }
    this.relayMessageHandler = handler;
    this.relayClient?.onMessage(handler);
  }

  onRelayLateResponse(handler: (response: RelayLateResponse) => void): Unsubscribe {
    if (typeof handler !== 'function') {
      throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'onRelayLateResponse requires a function' });
    }
    this.relayLateHandlers.add(handler);
    const stop = this.relayClient?.onLateResponse(handler);
    if (stop) this.relayLateUnsubscribers.set(handler, stop);
    return () => {
      this.relayLateHandlers.delete(handler);
      this.relayLateUnsubscribers.get(handler)?.();
      this.relayLateUnsubscribers.delete(handler);
    };
  }

  onRelayError(handler: (error: RelayError) => void): Unsubscribe {
    if (typeof handler !== 'function') {
      throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'onRelayError requires a function' });
    }
    this.relayErrorHandlers.add(handler);
    return () => { this.relayErrorHandlers.delete(handler); };
  }

  /** Replace the complete authorized device list only after every target passes server-side owner checks. */
  async updateDevices(userIds: string[], callOptions: RelayCallOptions = {}): Promise<DevicePresence[]> {
    if (this.closed) throw new RelayError({ code: 'CLIENT_CLOSED', message: 'the unified client is closed' });
    if (!Array.isArray(userIds) || userIds.length > 100 ||
        userIds.some(id => typeof id !== 'string' || !id || id.length > 128) ||
        new Set(userIds).size !== userIds.length) {
      throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'devices must contain at most 100 distinct IM user IDs' });
    }
    const generation = ++this.deviceGeneration;
    const next = [...userIds];
    const result = next.length ? await (await this.readyRelay(callOptions)).getPresence(next, callOptions) : null;
    if (this.closed || generation !== this.deviceGeneration) {
      throw new RelayError({ code: 'CANCELLED', message: 'a newer device list replaced this update' });
    }
    const previous = new Map(this.deviceStates);
    this.deviceTargets = next;
    this.deviceStates.clear();
    for (const item of result?.states ?? []) {
      const presence: DevicePresence = { userId: item.userId, state: item.state, checkedAtMs: result!.checkedAtMs };
      this.deviceStates.set(item.userId, presence);
    }
    for (const item of result?.states ?? []) {
      if (generation !== this.deviceGeneration || this.closed) break;
      if (previous.get(item.userId)?.state !== item.state) this.emitDevicePresence(this.deviceStates.get(item.userId)!);
    }
    this.configureDevicePolling();
    return next.map(id => this.deviceStates.get(id)!);
  }

  /** Query one device without changing the monitored list; IM repeats owner authorization on every call. */
  async getDevicePresence(userId: string, callOptions: RelayCallOptions = {}): Promise<DevicePresence> {
    if (typeof userId !== 'string' || !userId || userId.length > 128) {
      throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'userId must be a nonempty IM user ID' });
    }
    try {
      const result = await (await this.readyRelay(callOptions)).getPresence([userId], callOptions);
      return { userId, state: result.states[0].state, checkedAtMs: result.checkedAtMs };
    } catch (error) {
      if (error instanceof RelayError && (error.code === 'FORBIDDEN' || error.code === 'UNAUTHORIZED') &&
          this.deviceTargets.includes(userId)) this.revokeDeviceMonitoring();
      throw error;
    }
  }

  /** Initial known states and subsequent changes; unsubscribe stops polling when no listener remains. */
  onDevicePresence(handler: (presence: DevicePresence) => void): Unsubscribe {
    if (typeof handler !== 'function') throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'onDevicePresence requires a function' });
    if (this.closed) throw new RelayError({ code: 'CLIENT_CLOSED', message: 'the unified client is closed' });
    const firstListener = this.deviceHandlers.size === 0;
    // No observer means polling was stopped. A later subscriber must not see
    // an old cached "online" as though it had just been checked.
    if (firstListener) {
      for (const userId of this.deviceTargets) {
        this.deviceStates.set(userId, { userId, state: 'unknown', checkedAtMs: null });
      }
    }
    this.deviceHandlers.add(handler);
    for (const presence of this.deviceStates.values()) {
      try { handler(presence); } catch { /* observers cannot break the client */ }
    }
    this.configureDevicePolling();
    if (firstListener) void this.pollDevicePresence();
    return () => { this.deviceHandlers.delete(handler); this.configureDevicePolling(); };
  }

  private emitDevicePresence(presence: DevicePresence): void {
    for (const handler of [...this.deviceHandlers]) {
      try { handler(presence); } catch { /* observers cannot break the client */ }
    }
  }

  private markDevicesUnknown(): void {
    for (const userId of this.deviceTargets) {
      if (this.deviceStates.get(userId)?.state === 'unknown') continue;
      const presence: DevicePresence = { userId, state: 'unknown', checkedAtMs: null };
      this.deviceStates.set(userId, presence);
      this.emitDevicePresence(presence);
    }
  }

  private revokeDeviceMonitoring(): void {
    this.markDevicesUnknown();
    this.deviceGeneration++;
    this.deviceTargets = [];
    this.deviceStates.clear();
    this.configureDevicePolling();
  }

  private configureDevicePolling(): void {
    if (this.devicePollTimer !== null) { clearInterval(this.devicePollTimer); this.devicePollTimer = null; }
    if (this.closed || !this.deviceTargets.length || !this.deviceHandlers.size) return;
    this.devicePollTimer = setInterval(() => { void this.pollDevicePresence(); }, 5000);
    (this.devicePollTimer as { unref?: () => void }).unref?.();
  }

  private async pollDevicePresence(): Promise<void> {
    if (this.devicePollRunning || this.closed || !this.deviceTargets.length || !this.deviceHandlers.size) return;
    this.devicePollRunning = true;
    const generation = this.deviceGeneration;
    const targets = [...this.deviceTargets];
    try {
      const result = await (await this.readyRelay()).getPresence(targets);
      if (generation !== this.deviceGeneration || this.closed) return;
      for (const item of result.states) {
        const presence: DevicePresence = { userId: item.userId, state: item.state, checkedAtMs: result.checkedAtMs };
        if (this.deviceStates.get(item.userId)?.state !== item.state) this.emitDevicePresence(presence);
        this.deviceStates.set(item.userId, presence);
      }
    } catch (error) {
      if (generation !== this.deviceGeneration || this.closed) return;
      if (error instanceof RelayError && (error.code === 'FORBIDDEN' || error.code === 'UNAUTHORIZED')) {
        this.revokeDeviceMonitoring();
      } else this.markDevicesUnknown();
      if (error instanceof RelayError) {
        for (const handler of this.relayErrorHandlers) { try { handler(error); } catch { /* observer */ } }
      }
    } finally { this.devicePollRunning = false; }
  }

  private async readyRelay(callOptions: RelayCallOptions = {}): Promise<RelayClient> {
    if (this.closed) {
      throw new RelayError({ code: 'CLIENT_CLOSED', message: 'the unified client is closed' });
    }
    await this.ensureInstanceId();
    this.ensureTransportsStarted();
  if (!this.onDemand && this.groupHandshakeDone && this.groupState !== 'ready' && this.groupPassRunning === null) void this.runInitialSync();
    const relay = this.relayClient;
    if (!relay) {
      throw new RelayError({ code: 'LOCAL_OFFLINE', message: 'the control relay is unavailable' });
    }
    await relay.connect(callOptions);
    return relay;
  }

  /** Synchronous control request; the returned value is the business result. */
  async relayRequest(options: RelayRequestOptions, callOptions: RelayCallOptions = {}): Promise<RelayResult> {
    return (await this.readyRelay(callOptions)).request(options, callOptions);
  }

  /** Asynchronous control request; the receipt proves admission only. */
  async relaySend(options: RelaySendOptions, callOptions: RelayCallOptions = {}): Promise<RelaySendReceipt> {
    return (await this.readyRelay(callOptions)).send(options, callOptions);
  }

  async relayRetry(envelope: RelayRetryEnvelope, callOptions: RelayCallOptions = {}): Promise<RelayResult | RelaySendReceipt> {
    return (await this.readyRelay(callOptions)).retry(envelope, callOptions);
  }

  async relayCancel(requestId: string, callOptions: RelayCallOptions = {}): Promise<RelayCancelAck> {
    return (await this.readyRelay(callOptions)).cancel(requestId, callOptions);
  }

  async relayGetRequest(requestId: string, callOptions: RelayCallOptions = {}): Promise<RelayRequestState> {
    return (await this.readyRelay(callOptions)).getRequest(requestId, callOptions);
  }

  async relayGetHistory(query: RelayHistoryQuery, callOptions: RelayCallOptions = {}): Promise<RelayHistoryPage> {
    return (await this.readyRelay(callOptions)).getHistory(query, callOptions);
  }

  /* ---------------------------------------------------------------------- */
  /* Lifecycle                                                               */
  /* ---------------------------------------------------------------------- */

  /**
   * Resolve the stable identity, start both links and resolve once the group
   * message link reached `ready`. A control relay failure never settles this
   * promise. An identity-store failure rejects before any socket is opened.
   */
  async connect(options: { signal?: AbortSignal } = {}): Promise<void> {
    if (this.closed) throw clientClosedError();
    if (this.groupState === 'ready') return;
    await this.ensureInstanceId();
    if (this.closed) throw clientClosedError();
    this.ensureTransportsStarted();
    if ((this.groupState as AgMessageLinkState) === 'ready') return;
    const signal = options.signal;
    if (signal?.aborted) {
      throw agMessageError('INTERNAL', 'connect was aborted before the link was ready');
    }
    return new Promise<void>((resolve, reject) => {
      let onAbort: (() => void) | null = null;
      const waiter: ConnectWaiter = {
        resolve: () => {
          if (signal && onAbort) signal.removeEventListener('abort', onAbort);
          resolve();
        },
        reject: (error: AgMessageError) => {
          if (signal && onAbort) signal.removeEventListener('abort', onAbort);
          reject(error);
        },
        timer: null,
      };
      onAbort = () => {
        this.connectWaiters = this.connectWaiters.filter((entry) => entry !== waiter);
        reject(agMessageError('INTERNAL', 'connect was aborted before the link was ready'));
      };
      this.connectWaiters.push(waiter);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Stops both links. Idempotent and terminal for this instance. */
  async close(): Promise<void> {
    this.directoryRequests.close();
    if (this.closed) return;
    const completed=this.onDemand?.completedMemberships()??{};
    this.closed = true;
    // Close 时立即拒绝尚未出队的流式批队列，防止调用方 Promise 永久悬挂；已在途请求保持原未知结果恢复语义。
    for (const [laneKey, lane] of [...this.streamBatchLanes.entries()]) {
      const dropped = lane.pending.splice(0, lane.pending.length);
      if (!lane.inFlight) {
        this.streamBatchLanes.delete(laneKey);
      }
      for (const entry of dropped) {
        entry.reject(agMessageError('INTERNAL', 'agMessage client is closed', {
          clientMessageId: entry.clientMessageId,
          groupId: entry.groupId,
        }));
      }
    }
    // Close先停后台网络重试；已入队数据保留，待drain后释放单写权供下一Client恢复。
    this.durableSender?.stop();
    this.directoryLane?.close();
    this.onDemand?.disconnect(clientClosedError()); this.onDemand?.releaseRecoveryMetadata(); this.cancelAppliedWaiters(clientClosedError());
  this.syncAbort?.abort();
    this.deviceGeneration++;
    this.deviceTargets = [];
    this.deviceStates.clear();
    this.deviceHandlers.clear();
    this.receivedHandlers.clear();
    this.configureDevicePolling();
    this.connectionGeneration += 1;
    this.clearHelloWait();
    if (this.reconcileTimer !== null) {
      clearInterval(this.reconcileTimer);
      this.reconcileTimer = null;
    }
    this.groupTransport?.stop();
    await this.relayClient?.close();
    this.groupTransport = null;
    this.relayClient = null;
    const error = clientClosedError({ message: 'the client was closed while waiting for a reply' });
    for (const exchange of [...this.pending.values()]) {
      if (exchange.timer) clearTimeout(exchange.timer);
      exchange.reject(error);
    }
    this.pending.clear();
    for (const waiter of this.connectWaiters) {
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.reject(clientClosedError({ message: 'the client was closed before it connected' }));
    }
    this.connectWaiters = [];
  await this.groupPassRunning?.catch(() => undefined);
  await Promise.all([...this.backfillRuns.values()].map(run => run.promise.catch(() => false)));
  await Promise.all([...this.inboundTasks].map(task => task.catch(() => undefined)));
    // 在途批次任务可能仍在写Store：先drain再释放本地单写权，最后才关闭Store。
    await this.durableSender?.drain();
    await this.durableSender?.release();
    this.setGroupState('closed');
    this.setControlState('closed');
    if (this.deferredFullSyncTimer !== null) {
      clearTimeout(this.deferredFullSyncTimer);
      this.deferredFullSyncTimer = null;
    }
    this.streamReceive.close();
    // Client关闭且在途任务已排空：释放保留实例时仍可达的临时正文和关联索引。
    // 不改运行时队列预算、不删持久inbox/outbox，也不改变积压处理策略。
    this.transientQueue.clear();
    this.transientSeen.clear();
    this.transientDedupOrder.clear();
    this.transientNextOrder.clear();
    this.publishByClient.clear();
    this.pendingApplyGroups.clear();
    this.blockedGroups.clear();
    this.applyRetryAttempts.clear();
    // 关闭时只刷本地已完成代际；失败保留旧登记，允许下次至少一次恢复，不等待网络。
    if(this.directoryState&&this.store.saveDirectorySyncState){
      const known={...this.directoryState.knownMemberships};for(const [id,generation] of Object.entries(completed))known[id]=Math.max(known[id]??0,generation);
      try{await this.store.saveDirectorySyncState({...this.directoryState,knownMemberships:known,pendingSync:this.directoryState.pendingSync.filter(item=>(known[item.groupId]??0)<item.membershipGeneration)});}catch{}
    }
    await this.store.close();
  }

  private async ensureInstanceId(): Promise<string> {
    if (this.instanceId) return this.instanceId;
    if (!this.identityPromise) {
      this.identityPromise = this.store.getOrCreateClientInstanceId().catch((cause: unknown) => {
        this.identityPromise = null;
        throw agMessageError(
          'INTERNAL',
          'the atomic client instance id store is unavailable; refusing to connect with a fresh identity',
          { storage: isStorageError(cause), cause },
        );
      });
    }
    this.instanceId = await this.identityPromise;
    if (!this.instanceId || this.instanceId.length > 128) {
      this.instanceId = '';
      this.identityPromise = null;
      throw agMessageError('INTERNAL', 'the store returned an invalid client instance id');
    }
    return this.instanceId;
  }

  private ensureTransportsStarted(): void {
    if (this.closed) return;
    if (!this.groupTransport) {
      this.groupTransport = this.createTransport(this.options.groupMessageUrl);
      this.groupTransport.start();
    }
    if (!this.relayClient) {
      const relay = new RelayClient({
        maxDataBytes: this.options.relayMaxDataBytes,
        url: this.options.controlRelayUrl,
        peerKind: 'human',
        credentials: (signal) => this.options.credentials(signal),
        clientInstanceId: this.instanceId,
        clientId: this.options.clientInfo.clientId,
        advanced: {
          relayDiagnostics: this.options.advanced.relayDiagnostics,
          webSocketFactory: this.options.advanced.webSocketFactory,
          timing: {
            helloWaitMs: this.options.timing.helloWaitMs,
            heartbeatMs: this.options.timing.heartbeatMs,
            presenceLeaseMs: this.options.timing.presenceLeaseMs,
            writeTimeoutMs: this.options.timing.writeTimeoutMs,
            initialBackoffMs: this.options.timing.reconnectInitialBackoffMs,
            maxBackoffMs: this.options.timing.reconnectMaxBackoffMs,
          },
        },
      });
      relay.onConnectionState((state) => {
        if (state === 'connected' && this.userIdValue !== null
          && relay.connectionInfo?.userId !== this.userIdValue) {
          this.report(agMessageError('UNAUTHORIZED', 'relay and group message identities differ'));
          void relay.close();
          this.setControlState('degraded');
          return;
        }
        this.setControlState(relayLinkState(state));
        if (state === 'connected') void this.pollDevicePresence();
        else if (state === 'reconnecting' || state === 'closed') this.markDevicesUnknown();
      });
      relay.onError((error) => {
        for (const handler of this.relayErrorHandlers) handler(error);
      });
      for (const handler of this.relayLateHandlers) {
        this.relayLateUnsubscribers.set(handler, relay.onLateResponse(handler));
      }
      if (this.relayRequestHandler) relay.onRequest(this.relayRequestHandler);
      if (this.relayMessageHandler) relay.onMessage(this.relayMessageHandler);
      this.relayClient = relay;
      void relay.connect().catch((cause: unknown) => {
        if (this.closed) return;
        this.setControlState('degraded');
        const code = cause instanceof RelayError ? cause.code : 'INTERNAL_ERROR';
        this.report(agMessageError('INTERNAL', `control relay connect failed: ${code}`));
      });
    }
    if (!this.options.publishOnly && this.reconcileTimer === null && this.options.timing.reconcileIntervalMs > 0) {
      this.reconcileTimer = setInterval(() => { this.reconcileTick(); }, this.options.timing.reconcileIntervalMs);
      (this.reconcileTimer as { unref?: () => void }).unref?.();
    }
  }

  private createTransport(url: string): AgMessageTransport {
    return new AgMessageTransport({
      url,
      factory: this.options.advanced.webSocketFactory as WebSocketFactory | undefined,
      timing: {
        heartbeatMs: this.options.timing.heartbeatMs,
        presenceLeaseMs: this.options.timing.presenceLeaseMs,
        writeTimeoutMs: this.options.timing.writeTimeoutMs,
        reconnectInitialBackoffMs: this.options.timing.reconnectInitialBackoffMs,
        reconnectMaxBackoffMs: this.options.timing.reconnectMaxBackoffMs,
        outboundQueueFrames: this.options.timing.outboundQueueFrames,
        outboundQueueBytes: this.options.timing.outboundQueueBytes,
      },
      monotonicNow: () => this.monotonicNow(),
      random: this.options.advanced.random ?? Math.random,
      onOpen: () => { void this.handleOpen(); },
      onFrame: (text) => this.handleGroupFrame(text),
      onSocketGone: (error) => this.handleSocketGone(error),
      onStateChange: (state) => this.handleTransportState(state),
      onHeartbeat: () => this.handleHeartbeat(),
      onError: (error) => this.report(error),
    });
  }

  private monotonicNow(): number {
    const perf = (globalThis as { performance?: { now?: () => number } }).performance;
    const fallback = this.options.advanced.now ?? Date.now;
    return (this.options.advanced.monotonicNow ?? (perf && typeof perf.now === 'function' ? () => perf.now!() : fallback))();
  }

  private wallNow(): number {
    return (this.options.advanced.now ?? Date.now)();
  }

  private newId(): string {
    return (this.options.advanced.newId ?? agMessageRandomId)();
  }

  private serverNow(): number {
    return Math.round(this.wallNow() + (this.serverTimeOffsetMs ?? 0));
  }

  /* ---------------------------------------------------------------------- */
  /* Link state                                                              */
  /* ---------------------------------------------------------------------- */

  private setGroupState(state: AgMessageLinkState): void {
    if (this.groupState === state) return;
    this.groupState = state;
    for (const handler of [...this.statusHandlers]) {
      try {
        handler({ link: 'group_message', state });
      } catch {
        // observers may never break the client
      }
    }
  }

  private setControlState(state: AgMessageLinkState): void {
    if (this.controlState === state) return;
    this.controlState = state;
    for (const handler of [...this.statusHandlers]) {
      try {
        handler({ link: 'control_relay', state });
      } catch {
        // observers may never break the client
      }
    }
  }

  private handleTransportState(state: TransportState): void {
    if (this.closed) return;
    if (state === 'closed') {
      this.setGroupState('closed');
      return;
    }
    if (state === 'reconnecting' || this.everReady) this.setGroupState('degraded');
    else this.setGroupState('connecting');
  }

  private report(error: AgMessageError): void {
    for (const handler of [...this.errorHandlers]) {
      try {
        handler(error);
      } catch {
        // observers may never break the client
      }
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Handshake                                                               */
  /* ---------------------------------------------------------------------- */

  private async handleOpen(): Promise<void> {
    if (this.closed) return;
    let credential: AgMessageCredential;
    try {
      credential = await this.options.credentials();
    } catch (cause) {
      const error = toAgMessageError(cause, 'UNAUTHORIZED', {
        message: 'the token provider failed; agmsg never connects anonymously',
      });
      this.report(error);
      this.groupTransport?.dropConnection(error);
      this.rejectConnectWaiters(error);
      return;
    }
    if (this.closed) return;
    if (typeof credential?.token !== 'string' || credential.token.length === 0) {
      const error = agMessageError('UNAUTHORIZED', 'the token provider returned no token');
      this.report(error);
      this.groupTransport?.dropConnection(error);
      this.rejectConnectWaiters(error);
      return;
    }
    this.sendGroupHello(credential);
  }

  private sendGroupHello(credential: AgMessageCredential, isFallback = false): void {
    const frameId = this.newId();
    this.helloFrameId = frameId;
    this.helloDeclaration = {};
    if (credential.userId !== undefined) this.helloDeclaration.userId = credential.userId;
    if (credential.platformId !== undefined) this.helloDeclaration.platformId = credential.platformId;
    if (!isFallback) {
      this.helloExtState = {
        drain: true,
        streamBatch: this.options.streaming,
        dataLimit: true,
        credential,
        fallbackSent: false,
      };
    }
    try {
      const hello = helloFrame(
        this.instanceId,
        'web',
        credential.token,
        this.helloDeclaration,
        this.options.clientInfo,
      );
      if (this.onDemand) hello.groupSyncMode = 'on_demand';
      if (this.options.streaming) hello.streamMode = STREAM_MODE_REPLAY_V1;
      if (this.options.identityRole === 'machine') {
        // 人端hello保持原样；只有显式machine才声明桌面身份与接收能力。
        hello.identityKind = 'desktop';
        hello.receiveGroupMessages = !this.options.publishOnly;
        if (this.options.durableBatch !== null) hello.durableBatchMode = DURABLE_BATCH_MODE_ORDERED_V1;
      }
      // 严格按服务端特性上线顺序写入扩展字段，供老网关同连接 0ms 精准截断降级。
      if (this.helloExtState.drain) hello.drainMode = DRAIN_MODE_V1;
      if (this.helloExtState.streamBatch) hello.streamBatchMode = STREAM_BATCH_MODE_ORDERED_V1;
      if (this.helloExtState.dataLimit) hello.dataLimitMode = DATA_LIMIT_MODE_256K_V1;
      this.groupTransport?.send(encodeClientFrame(hello));
    } catch (cause) {
      const error = toAgMessageError(cause, 'INTERNAL');
      this.report(error);
      this.groupTransport?.dropConnection(error);
      return;
    }
    this.armHelloWait();
  }

  private effectivePublishDataBytes(): number {
    if (this.dataLimit256K && this.maxPublishDataBytes > 0) {
      return Math.min(AGMSG_DEFAULTS.dataBytes, this.maxPublishDataBytes);
    }
    return DEFAULT_PUBLISH_DATA_BYTES;
  }

  private armHelloWait(): void {
    this.clearHelloWait();
    const timer = setTimeout(() => {
      const error = agMessageError('UNAUTHORIZED', `no welcome within ${this.options.timing.helloWaitMs}ms`);
      this.report(error);
      this.helloWaitTimer = null;
      this.groupTransport?.dropConnection(error);
      this.rejectConnectWaiters(error);
    }, this.options.timing.helloWaitMs);
    (timer as { unref?: () => void }).unref?.();
    this.helloWaitTimer = timer;
  }

  private clearHelloWait(): void {
    if (this.helloWaitTimer !== null) {
      clearTimeout(this.helloWaitTimer);
      this.helloWaitTimer = null;
    }
  }

  /**
   * agmsg/v1 `welcome` carries no frameId (unlike relay/v1); correlation is
   * the single in-flight hello of this connection plus the bounded wait.
   */
  private handleWelcome(frame: WelcomeFrame): void {
    this.connectionGeneration += 1;
    // 新连接代际：旧目录任务在下一次await返回时必须停止写入。
    this.directoryGeneration += 1;
    this.directoryLane?.close();
    this.directoryLane = new DirectoryLane(
      () => [...this.pending.values()].some(p => p.kind !== 'directory'), () => this.monotonicNow());
    if (this.helloFrameId === null) {
      const error = agMessageError('INVALID_ARGUMENT', 'unexpected welcome without a hello on this connection');
      this.report(error);
      this.groupTransport?.dropConnection(error);
      return;
    }
    this.clearHelloWait();
    this.durableBatchNegotiated = false;
    if (this.onDemand && frame.groupSyncMode !== 'on_demand') {
      const error = agMessageError('UNSUPPORTED_VERSION','server did not negotiate on-demand synchronization');
      this.report(error); this.rejectConnectWaiters(error); this.groupTransport?.dropConnection(error); return;
    }
    if (this.options.durableBatch !== null) {
      // 严格门禁：没有本连接明确回显ordered_v1时，绝不写任何待发批次。
      if (frame.identityKind !== 'desktop' || frame.durableBatchMode !== DURABLE_BATCH_MODE_ORDERED_V1
        || !frame.durableBatchOwnerUserId || utf8ByteLength(frame.durableBatchOwnerUserId) > 128) {
        const error = agMessageError(
          'UNSUPPORTED_VERSION',
          'server did not negotiate durableBatchMode=ordered_v1; no durable batch was written',
        );
        this.report(error); this.rejectConnectWaiters(error); this.groupTransport?.dropConnection(error); return;
      }
      if (this.boundBatchOwnerUserId !== null && this.boundBatchOwnerUserId !== frame.durableBatchOwnerUserId) {
        const error = agMessageError('UNAUTHORIZED', 'machine owner changed; create a new identity-scoped client');
        this.report(error); this.rejectConnectWaiters(error); this.groupTransport?.dropConnection(error); return;
      }
    }
    if (this.helloDeclaration.userId !== undefined && frame.userId !== this.helloDeclaration.userId) {
      const error = agMessageError('UNAUTHORIZED', 'welcome userId does not match the declared credential');
      this.report(error);
      this.groupTransport?.dropConnection(error);
      return;
    }
    if (this.boundUserId !== null && frame.userId !== this.boundUserId) {
      const error = agMessageError('UNAUTHORIZED', 'authenticated identity changed on reconnect; create a new client');
      this.report(error);
      this.groupTransport?.dropConnection(error);
      return;
    }
    if (this.relayClient?.connectionInfo?.userId
      && this.relayClient.connectionInfo.userId !== frame.userId) {
      const error = agMessageError('UNAUTHORIZED', 'relay and group message identities differ');
      this.report(error);
      this.groupTransport?.dropConnection(error);
      return;
    }
    try {
      const storageIdentity = this.options.durableBatch !== null
        ? `machine:${canonicalHash([frame.userId, frame.durableBatchOwnerUserId!]).slice(7)}` : frame.userId;
      this.store.bindAuthenticatedUser(storageIdentity);
    } catch (cause) {
      const error = toAgMessageError(cause, 'UNAUTHORIZED', { message: 'verified user storage could not be selected' });
      this.report(error);
      this.groupTransport?.dropConnection(error);
      return;
    }
    this.boundUserId = frame.userId;
    if (this.options.durableBatch !== null) {
      this.boundBatchOwnerUserId = frame.durableBatchOwnerUserId!;
      this.durableBatchNegotiated = true;
    }
    this.userIdValue = frame.userId;
    this.sessionIdValue = frame.sessionId;
    this.serverTimeOffsetMs = frame.serverTimeMs - this.wallNow();
    this.groupWelcomeServerTimeMs=frame.serverTimeMs;
    this.groupHandshakeDone = true;
    // Strict stream gate: publishing with stream metadata needs the welcome
    // echo of this very connection. A missing echo only disables stream
    // publishing; it never degrades the ordinary message path.
    this.streamNegotiated = this.options.streaming && frame.streamMode === STREAM_MODE_REPLAY_V1;
    this.streamBatchNegotiated = this.streamNegotiated && frame.streamBatchMode === STREAM_BATCH_MODE_ORDERED_V1;
    if (frame.dataLimitMode === DATA_LIMIT_MODE_256K_V1 && typeof frame.maxPublishDataBytes === 'number' && frame.maxPublishDataBytes > 0) {
      this.dataLimit256K = true;
      this.maxPublishDataBytes = Math.min(AGMSG_DEFAULTS.dataBytes, frame.maxPublishDataBytes);
    } else {
      this.dataLimit256K = false;
      this.maxPublishDataBytes = DEFAULT_PUBLISH_DATA_BYTES;
    }
    this.durableSender?.setNegotiatedDataLimit(this.dataLimit256K, this.maxPublishDataBytes);
    if (this.options.streaming && !this.streamNegotiated) {
      this.report(agMessageError('UNSUPPORTED_VERSION', 'server did not negotiate streamMode=replay_v1; stream publishing stays disabled on this connection'));
    }
    // Same-client reconnect: re-derive every known receiving stream without
    // waiting for another push; a temporary disconnect keeps the cursors.
    if (this.streamNegotiated) this.streamReceive.catchUp();
    if (this.options.publishOnly) {
      // 只发布机器：不预加载热点群、不扫目录、不对账，welcome后即可发送。
      this.priorityGroups = null;
      this.noLongerEntitled.clear();
      this.groupTransport?.markLinkReady();
      this.everReady = true;
      this.setGroupState('ready');
      this.durableSender?.start();
      this.resolveConnectWaiters();
      return;
    }
  this.priorityGroups = null; this.noLongerEntitled.clear();
    this.groupTransport?.markLinkReady();
    this.setGroupState('authenticated');
    // 未决批次先于新消息恢复；接收侧初始化与批量发送互不等待。
    this.durableSender?.start();
    void this.runInitialSync();
    // 目录增量/低频对账独立后台运行，不等待热点群补拉，也不阻塞首群 Ready。
    if (this.onDemand) void this.runDirectoryTask();
  }

  /**
   * Cold start: refresh the visible groups and backfill every group up to its
   * first snapshot. The link reports ready only when every group's records
   * were written contiguously up to the frozen snapshot; a partial or failed
   * pass stays non-ready and is retried by reconciliation or the next
   * reconnect, never by a fabricated success.
   */
  private async runInitialSync(): Promise<void> {
    if (this.onDemand) {
      this.setGroupState('syncing');
      try { await this.onDemand.start(this.groupWelcomeServerTimeMs); }
      catch (error) { this.report(toAgMessageError(error,'INTERNAL')); this.rejectConnectWaiters(toAgMessageError(error,'INTERNAL')); }
      return;
    }
  // 默认最近N群；显式全量或当前代际已协商降级时，复用完整全量流程。
    return this.runFullInitialSync(this.connectionGeneration);
  }

  /** 显式全量等待与能力降级共用同一完整补拉流程，不能只按ID挑N群或提前Ready。 */
  private async runFullInitialSync(generation: number): Promise<void> {
    if (this.closed || generation !== this.connectionGeneration || !this.groupHandshakeDone) return;
    this.priorityGroups = null;
    const disconnectedAt = this.lastDisconnectedAtMs;
    this.lastDisconnectedAtMs = 0;
    const explicitWaitAll = this.options.initialSync.waitForAllGroups === true;
    const isShortReconnect = !explicitWaitAll && this.everReady && disconnectedAt > 0 && (this.wallNow() - disconnectedAt) < 15_000;
    if (isShortReconnect) {
      let shortReconnectDone = false;
      await this.runGroupPass(generation, async () => {
        const cached = await this.store.loadVisibleGroups();
        if (generation !== this.connectionGeneration || this.closed || !this.groupHandshakeDone) return;
        if (cached.length === 0) return;
        this.setGroupState('syncing');
        let ok = true;
        for (const group of cached) {
          if (generation !== this.connectionGeneration || this.closed || !this.groupHandshakeDone) return;
          const backfilled = await this.backfillGroup(group.groupId, generation);
          if (!backfilled) ok = false;
        }
        if (generation !== this.connectionGeneration || this.closed || !this.groupHandshakeDone) return;
        if (ok && this.blockedGroups.size === 0) {
          shortReconnectDone = true;
          this.updateSyncProgress(generation, {
            phase: 'complete', priorityTotal: cached.length, priorityCompleted: cached.length,
            discoveredGroups: cached.length, syncedGroups: cached.length, discoveryComplete: false,
            failedGroups: [], generation,
          });
          this.everReady = true;
          this.setGroupState('ready');
          this.resolveConnectWaiters();
          // 短断连（< 15s）先用本地已知群完成轻量增量补拉进入可用态，再随机延后 15~45s 后台低优刷新目录。
          if (this.deferredFullSyncTimer !== null) clearTimeout(this.deferredFullSyncTimer);
          const rand = this.options.advanced.random ?? Math.random;
          const delayMs = 15_000 + Math.floor(rand() * 30_000);
          this.deferredFullSyncTimer = setTimeout(() => {
            this.deferredFullSyncTimer = null;
            if (this.closed || generation !== this.connectionGeneration || !this.isGroupUsable()) return;
            void this.runGroupPass(generation, async () => {
              const okSync = await this.syncVisibleGroups(generation);
              if (generation === this.connectionGeneration && !this.closed && okSync) {
                const all = await this.store.loadVisibleGroups();
                if (generation === this.connectionGeneration && !this.closed) {
                  this.updateSyncProgress(generation, {
                    phase: 'complete', priorityTotal: all.length, priorityCompleted: all.length,
                    discoveredGroups: all.length, syncedGroups: all.length, discoveryComplete: true,
                    failedGroups: [], generation,
                  });
                }
              }
            });
          }, delayMs);
          (this.deferredFullSyncTimer as { unref?: () => void }).unref?.();
        }
      });
      if (shortReconnectDone || generation !== this.connectionGeneration || this.closed || !this.groupHandshakeDone) {
        return;
      }
    }
    this.updateSyncProgress(generation,{phase:'priority',priorityTotal:0,priorityCompleted:0,discoveredGroups:0,syncedGroups:0,discoveryComplete:false,failedGroups:[],generation});
    this.setGroupState('syncing');
    await this.runGroupPass(generation, async () => {
      const synced = await this.syncVisibleGroups(generation);
      if (generation !== this.connectionGeneration || this.closed || !this.groupHandshakeDone) return;
      if (this.blockedGroups.size > 0) {
        this.setGroupState('degraded');
        return;
      }
      if (!synced) return;
    const groups = await this.store.loadVisibleGroups();
    this.updateSyncProgress(generation,{phase:'complete',priorityTotal:groups.length,priorityCompleted:groups.length,discoveredGroups:groups.length,syncedGroups:groups.length,discoveryComplete:true,failedGroups:[],generation});
      this.everReady = true;
      this.setGroupState('ready');
      this.resolveConnectWaiters();
    });
  }

  /** 返回进度副本；Ready不表示所有群已补齐，complete也不表示handler/UI已处理。 */
  getInitialSyncProgress(): InitialSyncProgress {
    if (this.onDemand) return {...this.onDemand.progress(),generation:this.connectionGeneration} as InitialSyncProgress;
    return { ...this.syncProgressValue, failedGroups: [...this.syncProgressValue.failedGroups] };
  }

  /** 注册进度观察者并返回取消函数；观察者异常不能改变消息链路状态。 */
  onInitialSyncProgress(handler: (progress: InitialSyncProgress) => void): Unsubscribe {
    this.syncProgressHandlers.add(handler);
    return () => { this.syncProgressHandlers.delete(handler); };
  }

  private updateSyncProgress(generation: number, progress: InitialSyncProgress): void {
    // 丢弃Close/重连后的旧结果；失败群列表深拷贝，不共享可被外部修改的数组。
    if (this.closed || generation !== this.connectionGeneration || !this.groupHandshakeDone) return;
    this.syncProgressValue = { ...progress, generation, failedGroups: [...progress.failedGroups] };
    for (const handler of this.syncProgressHandlers) {
      try { handler(this.getInitialSyncProgress()); } catch { /* 观察者异常隔离，不影响同步 */ }
    }
  }

  /** 可取消的退避，Close/换连接时不留下继续访问已关闭Store的延迟任务。 */
  private syncDelay(ms: number): Promise<void> {
    const signal = this.syncAbort?.signal;
    if (signal?.aborted) return Promise.resolve();
    return new Promise(resolve => {
      const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', finish); resolve(); };
      const timer = setTimeout(finish, ms);
      signal?.addEventListener('abort', finish, { once: true });
    });
  }

  /** 服务端先做全局选择；客户端验证完成标识、来源、绑定和字段，不把坏响应解释成空群。 */
  private async loadRecentSelection(generation: number, limit = this.options.initialSync.readyGroupLimit): Promise<VisibleGroupRecord[]> {
    const reply = await this.exchange('call', callFrame({ frameId: this.newId(), operation: 'list_recent_virtual_groups',
      request: { limit } }));
    if (this.closed || generation !== this.connectionGeneration) throw linkOfflineError();
    const result = (reply as CallResultFrame).result as { [key: string]: JSONValue };
    if (result.selectionComplete !== true || !Array.isArray(result.groups)
      || result.groups.length > limit
      || (result.indexSource !== 'redis' && result.indexSource !== 'ots')
      || typeof result.indexGeneration !== 'string' || result.indexGeneration === ''
      || typeof result.indexUpdatedAtMs !== 'number' || !Number.isSafeInteger(result.indexUpdatedAtMs) || result.indexUpdatedAtMs < 0) {
      throw agMessageError('INVALID_ARGUMENT', 'recent-group selection is malformed or incomplete');
    }
    const records: VisibleGroupRecord[] = [];
    const seen = new Set<string>();
    for (const raw of result.groups) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)
      || typeof raw.createdAtMs !== 'number' || typeof raw.lastMessageAtMs !== 'number' || typeof raw.activityAtMs !== 'number') {
      throw agMessageError('INVALID_ARGUMENT', 'recent-group activity metadata is missing');
    }
      const record = toVisibleGroupRecord(raw);
      if (!record || record.status !== 'ready' || seen.has(record.groupId)
        || record.conversationIdIm !== CONVERSATION_ID_PREFIX + record.groupId.slice(GROUP_ID_PREFIX.length)
        || !Number.isSafeInteger(record.createdAtMs) || (record.createdAtMs ?? 0) <= 0
        || !Number.isSafeInteger(record.lastMessageAtMs) || (record.lastMessageAtMs ?? -1) < 0
        || !Number.isSafeInteger(record.activityAtMs) || (record.activityAtMs ?? -1) < (record.createdAtMs ?? 0)
        || (record.activityAtMs ?? -1) < (record.lastMessageAtMs ?? 0)
        || record.memberRevision <= 0 || record.membershipGeneration <= 0) {
        throw agMessageError('INVALID_ARGUMENT', 'recent-group projection is invalid or duplicated');
      }
      seen.add(record.groupId); records.push(record);
    }
    return records;
  }

  /** 优先同步已知群，复用同群补拉合并机制；不跳历史、不另开重复扫描。 */
  async syncGroup(groupId: string): Promise<void> {
    if (!isVirtualGroupId(groupId)) throw agMessageError('INVALID_ARGUMENT', 'groupId must be virtual');
    if (this.onDemand) return this.onDemand.syncGroup(groupId);
    const generation = this.connectionGeneration;
    await this.refreshGroupState(groupId);
    if (!await this.backfillGroup(groupId, generation)) throw agMessageError('INTERNAL', 'group synchronization did not complete', { groupId });
  }

  /**
   * Serializes full group passes so cold start and reconciliation never scan
   * at the same time. A queued pass re-checks its connection generation and
   * is dropped when the connection round it belongs to has been replaced, so
   * a stale round can never report readiness for a newer connection.
   */
  private runGroupPass(generation: number, body: () => Promise<void>): Promise<void> {
    // 队列中的pass启动前还需复核连接代际，不能由旧连接宣告新连接Ready。
    const previous = this.groupPassRunning;
    if (previous) {
      return previous.then(() => {
        if (this.closed || generation !== this.connectionGeneration) return;
        return this.runGroupPass(generation, body);
      });
    }
    const run = body()
      .catch((cause: unknown) => {
        this.report(toAgMessageError(cause, 'INTERNAL', { message: 'the group sync pass failed' }));
      })
      .finally(() => {
        if (this.groupPassRunning === run) this.groupPassRunning = null;
      });
    this.groupPassRunning = run;
    return run;
  }

  /**
   * Refresh the visible-group list and backfill every visible group, in
   * order. Returns true only when the whole pass succeeded up to each
   * group's frozen snapshot.
   */
  private async syncVisibleGroups(generation: number): Promise<boolean> {
    let synced = true;
    try {
      await this.refreshVisibleGroups();
    } catch (cause) {
      const error = toAgMessageError(cause, 'INTERNAL', { message: 'the visible-group refresh failed' });
      synced = false;
      if (error.storage) {
        this.markGroupBlocked(null, error);
        synced = false;
      } else if (error.code === 'CONFLICT') {
        // A list that cannot be completed (cursor loop or interrupted connection)
        // is a hard failure: cached groups stay untouched and this pass never
        // reports a fully synchronized view it does not have.
        this.report(error);
        synced = false;
      } else {
        // Cached groups may still be backfilled, but an unknown list cannot
        // prove full cold-start completion. A later complete pass retries.
        this.report(error);
      }
    }
    let groups: VisibleGroupRecord[] = [];
    try {
      groups = await this.store.loadVisibleGroups();
    } catch (cause) {
      this.report(storageError(cause, 'loading the visible group list failed'));
      return false;
    }
    for (const group of groups) {
      if (generation !== this.connectionGeneration || this.closed || !this.groupHandshakeDone) return false;
      const backfilled = await this.backfillGroup(group.groupId, generation);
      if (!backfilled) synced = false;
    }
    return synced;
  }

  private resolveConnectWaiters(): void {
    const waiters = this.connectWaiters;
    this.connectWaiters = [];
    for (const waiter of waiters) {
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.resolve();
    }
  }

  private rejectConnectWaiters(error: AgMessageError): void {
    const waiters = this.connectWaiters;
    this.connectWaiters = [];
    for (const waiter of waiters) {
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Frame intake                                                            */
  /* ---------------------------------------------------------------------- */

  private handleGroupFrame(text: string): void {
    let frame: AgMessageFrame;
    try {
      frame = decodeFrame(text, { direction: 'im_to_sdk' });
    } catch (cause) {
      this.report(toAgMessageError(cause, 'INVALID_ARGUMENT', { message: 'a malformed agmsg frame was dropped' }));
      return;
    }
    switch (frame.t) {
      case 'welcome': this.handleWelcome(frame); return;
      case 'ping': this.replyGroupPong(frame.tsMs); return;
      case 'pong': return;
      case 'publish_result': this.settlePending(frame.frameId, frame); return;
      case 'history_page': this.settlePending(frame.frameId, frame); return;
      case 'call_result': this.settlePending(frame.frameId, frame); return;
      case 'group_changed':
        if (this.groupHandshakeDone && this.onDemand) void this.onDemand.changed(frame);
        return;
      case 'delivery':
        const deliveryTask = this.handleDeliveryFrame(frame).catch((cause: unknown) => {
          this.report(toAgMessageError(cause, 'INTERNAL', { message: 'handling a delivery failed' }));
        }).finally(() => { this.inboundTasks.delete(deliveryTask); });
    this.inboundTasks.add(deliveryTask);
        return;
      case 'error': this.handleErrorFrame(frame); return;
      case 'drain': {
        const d = frame as DrainFrame;
        this.groupTransport?.noteServerDrain(d.jitterMinMs, d.jitterMaxMs, d.reason);
        return;
      }
      default:
        this.report(agMessageError('INVALID_ARGUMENT', `unexpected inbound frame ${frame.t}`));
    }
  }

  private replyGroupPong(tsMs: number): void {
    try {
      this.groupTransport?.send(encodeClientFrame(pongFrame(tsMs)));
    } catch (cause) {
      this.report(toAgMessageError(cause, 'INTERNAL'));
    }
  }

  private handleSocketGone(error: AgMessageError): void {
    if (this.closed) return;
    this.directoryLane?.close();
    this.onDemand?.disconnect(error); this.cancelAppliedWaiters(error);
    if (this.groupHandshakeDone && this.everReady) {
      this.lastDisconnectedAtMs = this.wallNow();
    }
    if (this.deferredFullSyncTimer !== null) {
      clearTimeout(this.deferredFullSyncTimer);
      this.deferredFullSyncTimer = null;
    }
    this.connectionGeneration += 1;
    this.groupHandshakeDone = false;
    this.helloFrameId = null;
    this.streamNegotiated = false;
    this.streamBatchNegotiated = false;
    this.dataLimit256K = false;
    this.maxPublishDataBytes = DEFAULT_PUBLISH_DATA_BYTES;
    this.durableSender?.setNegotiatedDataLimit(false, DEFAULT_PUBLISH_DATA_BYTES);
    // 断线只暂停网络重试与原批次恢复；claim和数据保留到重连或Close。
    this.durableBatchNegotiated = false;
    this.durableSender?.suspend();
    this.clearHelloWait();
    this.groupTransport?.markLinkLost();
    this.failPending(agMessageError('INTERNAL', 'the group message link was lost before a reply arrived'));
    if (!this.everReady) {
      this.rejectConnectWaiters(error);
      this.setGroupState('connecting');
    } else {
      this.setGroupState('degraded');
    }
  }

  private handleHeartbeat(): void {
    if (this.closed) return;
    try {
      if (!this.groupHandshakeDone) return;
      this.groupTransport?.send(encodeClientFrame(pingFrame(this.wallNow())));
    } catch (cause) {
      this.report(toAgMessageError(cause, 'INTERNAL'));
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Pending exchanges                                                       */
  /* ---------------------------------------------------------------------- */

  private isGroupUsable(): boolean {
    return !this.closed && this.groupHandshakeDone && this.groupTransport?.isSocketOpen === true;
  }

  private exchange(
    kind: string,
    frame: AgMessageClientFrame & { frameId: string },
    context: { groupId?: string; clientMessageId?: string; timeoutMs?: number } = {},
  ): Promise<AgMessageFrame> {
    if (!this.isGroupUsable()) {
      return Promise.reject(linkOfflineError({ groupId: context.groupId ?? null }));
    }
    if (this.pending.size >= AGMSG_DEFAULTS.maxOutstandingPerConn) {
      return Promise.reject(agMessageError('CONFLICT', 'too many outstanding agmsg exchanges', {
        groupId: context.groupId ?? null,
      }));
    }
    const frameId = frame.frameId;
    const timeoutMs = Math.min(this.options.timing.acceptTimeoutMs, context.timeoutMs ?? this.options.timing.acceptTimeoutMs);
    if (timeoutMs <= 0) return Promise.reject(agMessageError('INTERNAL', 'the exchange deadline expired', { groupId: context.groupId ?? null }));
    return new Promise<AgMessageFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(frameId);
        if (context.clientMessageId) this.publishByClient.delete(context.clientMessageId);
        const error = agMessageError('INTERNAL', `no ${kind} reply within ${timeoutMs}ms`, {
          groupId: context.groupId ?? null,
          clientMessageId: context.clientMessageId ?? null,
        });
        reject(error);
      }, timeoutMs);
      (timer as { unref?: () => void }).unref?.();
      this.pending.set(frameId, {
        kind,
        resolve,
        reject,
        timer,
        groupId: context.groupId ?? null,
        clientMessageId: context.clientMessageId ?? null,
      });
      if (context.clientMessageId) this.publishByClient.set(context.clientMessageId, frameId);
      try {
        this.groupTransport?.send(encodeClientFrame(frame));
      } catch (cause) {
        this.settlePendingFailure(frameId, toAgMessageError(cause, 'INTERNAL', {
          groupId: context.groupId ?? null,
          clientMessageId: context.clientMessageId ?? null,
        }));
      }
    });
  }

  private settlePending(frameId: string | undefined, frame: AgMessageFrame): void {
    if (!frameId) return;
    const exchange = this.pending.get(frameId);
    if (!exchange) {
      this.report(agMessageError('INVALID_ARGUMENT', `control reply for unknown frameId ${frameId}`));
      return;
    }
    this.pending.delete(frameId);
    if (exchange.timer) clearTimeout(exchange.timer);
    if (exchange.clientMessageId) this.publishByClient.delete(exchange.clientMessageId);
    exchange.resolve(frame);
  }

  private settlePendingFailure(frameId: string, error: AgMessageError): void {
    const exchange = this.pending.get(frameId);
    if (!exchange) return;
    this.pending.delete(frameId);
    if (exchange.timer) clearTimeout(exchange.timer);
    if (exchange.clientMessageId) this.publishByClient.delete(exchange.clientMessageId);
    exchange.reject(error);
  }

  private failPending(error: AgMessageError): void {
    for (const [frameId, exchange] of [...this.pending]) {
      if (exchange.timer) clearTimeout(exchange.timer);
      this.pending.delete(frameId);
      if (exchange.clientMessageId) this.publishByClient.delete(exchange.clientMessageId);
      exchange.reject(error);
    }
  }

  private handleErrorFrame(frame: ErrorFrame): void {
    const wireCode = typeof frame.code === 'string' && (frame.code as string).length > 0
      ? mapWireCode(frame.code) as AgMessageError['code']
      : 'INTERNAL';
    // 老网关拒绝未知扩展字段时不断连且返回 frameId='' + INVALID_ARGUMENT；
    // 按报错字段一次性裁剪并在同一条连接上 0ms 补发兼容 hello，避免空等 10s 超时。
    if (!this.groupHandshakeDone
      && !this.helloExtState.fallbackSent
      && this.helloExtState.credential !== null
      && (this.helloExtState.drain || this.helloExtState.streamBatch || this.helloExtState.dataLimit)
      && (wireCode === 'INVALID_ARGUMENT' || wireCode === 'UNSUPPORTED_VERSION')) {
      const msg = frame.message ?? '';
      if (msg.includes('dataLimitMode')) {
        this.helloExtState.dataLimit = false;
      } else if (msg.includes('streamBatchMode')) {
        this.helloExtState.streamBatch = false;
        this.helloExtState.dataLimit = false;
      } else {
        this.helloExtState.drain = false;
        this.helloExtState.streamBatch = false;
        this.helloExtState.dataLimit = false;
      }
      this.helloExtState.fallbackSent = true;
      this.sendGroupHello(this.helloExtState.credential, true);
      return;
    }
    const error = agMessageError(wireCode, frame.message ?? wireCode, {
      clientMessageId: frame.clientMessageId ?? null,
      retryable: frame.retryable,
    });
    if (frame.frameId && this.pending.has(frame.frameId)) {
      this.settlePendingFailure(frame.frameId, error);
      return;
    }
    if (frame.clientMessageId) {
      const frameId = this.publishByClient.get(frame.clientMessageId);
      if (frameId && this.pending.has(frameId)) {
        this.settlePendingFailure(frameId, error);
        return;
      }
    }
    this.report(error);
  }

  /* ---------------------------------------------------------------------- */
  /* Visible groups / sync                                                   */
  /* ---------------------------------------------------------------------- */

  private async refreshVisibleGroups(): Promise<void> {
    if (!this.isGroupUsable()) throw linkOfflineError();
    const generation = this.connectionGeneration;
    const checkGeneration = () => {
      if (generation !== this.connectionGeneration || this.closed || !this.isGroupUsable()) throw linkOfflineError();
    };
    const groups: VisibleGroupRecord[] = [];
    const seenCursors = new Set<string>();
    let cursor = '';
    for (let page = 0; ; page += 1) {
      checkGeneration();
      if (page > 0 && page % DIRECTORY_PAGES_PER_TURN === 0) {
        // 新一轮继续原游标；给心跳、关闭和业务帧让行，禁止无限微任务链占住事件循环。
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        checkGeneration();
      }
      const request: { [key: string]: JSONValue } = { limit: AGMSG_DEFAULTS.memberListDefaultLimit };
      if (cursor !== '') request.cursor = cursor;
      const reply = await this.exchange('call', callFrame({
        frameId: this.newId(),
        operation: 'list_virtual_groups',
        request,
      }));
      const result = (reply as CallResultFrame).result as { [key: string]: JSONValue };
      checkGeneration();
      const rawGroups = Array.isArray(result.groups) ? result.groups : [];
      for (const raw of rawGroups) {
        const record = toVisibleGroupRecord(raw);
        if (!record) continue;
        if (record.status === 'closing' || record.status === 'closed') continue;
        groups.push(record);
      }
      const next = typeof result.nextCursor === 'string' && result.nextCursor !== '' ? result.nextCursor : null;
      if (!next) {
        break;
      }
      if (next === cursor || seenCursors.has(next)) {
        throw agMessageError('CONFLICT', 'the visible-group list cursor stopped advancing; refusing to trust an incomplete list');
      }
      seenCursors.add(next);
      cursor = next;
    }
    // The list is complete: only now may local state be mutated, so a
    // partial or looping enumeration can never clear groups it did not see.
    for (const record of groups) {
      checkGeneration();
      await this.cacheGroupRecord(record);
    }
    const previous = await this.store.loadVisibleGroups();
    for (const old of previous) {
      checkGeneration();
      if (groups.some((group) => group.groupId === old.groupId)) continue;
      if (this.onDemand) continue; // 按需模式由成员通知/权威复查收口，避免并发分页漏项误清缓存。
      await this.removeGroup(old.groupId);
    }
    checkGeneration();
    await this.store.saveVisibleGroups(groups);
  }

  private async cacheGroupRecord(record: VisibleGroupRecord): Promise<void> {
    if(this.onDemand&&record.membershipGeneration===0)return;
    const existing = await this.store.loadGroupState(record.groupId);
    if(record.membershipGeneration<(this.membershipEpochs.get(record.groupId)??0))throw agMessageError('STALE_MEMBER_REVISION','stale in-flight group projection',{groupId:record.groupId});
    if(existing&&record.membershipGeneration<existing.membershipGeneration)throw agMessageError('STALE_MEMBER_REVISION','stale group membership projection',{groupId:record.groupId});
    if(this.onDemand&&existing?.status==='closed'&&record.status==='ready'&&record.membershipGeneration<=existing.membershipGeneration)throw agMessageError('NOT_VIRTUAL_GROUP_MEMBER','revoked membership cannot be reopened by a stale projection',{groupId:record.groupId});
    this.membershipEpochs.set(record.groupId,record.membershipGeneration);
    const state: GroupState = existing ?? defaultGroupState(record.groupId, this.wallNow());
  if (record.membershipGeneration > state.membershipGeneration) this.noLongerEntitled.delete(record.groupId);
    state.conversationId = record.conversationId || state.conversationId;
    state.conversationIdIm = record.conversationIdIm || state.conversationIdIm;
    if (record.status) state.status = record.status;
    if (!state.status) state.status = 'ready';
    if (record.memberRevision) state.memberRevision = record.memberRevision;
    if (record.membershipGeneration) state.membershipGeneration = record.membershipGeneration;
    if (compareSeq(record.joinedAfterSeq, state.joinedAfterSeq) > 0) state.joinedAfterSeq = record.joinedAfterSeq;
    if (record.persistedSeq) state.persistedSeq = record.persistedSeq;
    state.groupName = record.groupName || state.groupName;
    state.faceURL = record.faceURL || state.faceURL;
    state.visible = state.status !== 'closing' && state.status !== 'closed';
    state.updatedAtMs = this.wallNow();
  if ((record.createdAtMs ?? 0) > 0) state.createdAtMs = record.createdAtMs;
  state.lastMessageAtMs = Math.max(state.lastMessageAtMs ?? 0,record.lastMessageAtMs ?? 0);
  state.activityAtMs = Math.max(state.activityAtMs ?? 0,record.activityAtMs ?? 0);
    await this.store.saveGroupState(state);
  }

  /** Removed/closed group: clear local state atomically and keep the tombstone. */
  private async removeGroup(groupId: string, expected?: number): Promise<boolean> {
    if(expected!==undefined){
      if((this.membershipEpochs.get(groupId)??0)>expected)return false;
      if(this.store.cleanupGroupIfGeneration){
        if(!await this.store.cleanupGroupIfGeneration(groupId,expected))return false;
      }else{
        // 自定义Store沿用其原子cleanup合同；默认IndexedDB额外提供代际CAS。
        const current=await this.store.loadGroupState(groupId);
        if((current?.membershipGeneration??0)>expected)return false;
        await this.store.cleanupGroup(groupId);
      }
      if((this.membershipEpochs.get(groupId)??0)>expected)return false;
    }
    this.membershipEpochs.delete(groupId);
    this.streamReceive.revokeGroup(groupId);
    // 权威撤销即刻从持久任务登记中移除；下一次目录落盘会同步到Store。
    const directory = this.directoryState;
    if (directory && directory.pendingSync.some(entry => entry.groupId === groupId))
      directory.pendingSync = directory.pendingSync.filter(entry => entry.groupId !== groupId || expected!==undefined&&entry.membershipGeneration>expected);
    for(const waiter of [...(this.appliedWaiters.get(groupId)??[])])waiter.reject(agMessageError('NOT_VIRTUAL_GROUP_MEMBER','membership revoked',{groupId}));
    this.transientQueue.delete(groupId);this.pendingApplyGroups.delete(groupId);
    try {
      if(expected===undefined)await this.store.cleanupGroup(groupId);
      this.blockedGroups.delete(groupId);
      this.applyRetryAttempts.delete(groupId);
      if (this.onDemand && !this.store.mergeDirectoryRecords) {
        // 撤销权威确认后同步移除目录投影，避免本地列表继续返回已退出的群。
        const visible = await this.store.loadVisibleGroups();
        if (visible.some(group => group.groupId === groupId))
          await this.store.saveVisibleGroups(visible.filter(group => group.groupId !== groupId));
      }
      return true;
    } catch (cause) {
      this.report(storageError(cause, `cleaning up group ${groupId} failed`));
      return false;
    }
  }

  private async refreshGroupState(groupId: string): Promise<void> {
    if (!isVirtualGroupId(groupId) || !this.isGroupUsable()) return;
    try {
      const reply = await this.exchange('call', callFrame({
        frameId: this.newId(),
        operation: 'get_virtual_group',
        request: { groupId },
      }), { groupId });
      const record = toVisibleGroupRecord((reply as CallResultFrame).result);
      if (record) await this.cacheGroupRecord(record);
    } catch {
      // Not fatal: the provisional state stays in place.
    }
  }

  /**
   * Backfill one group to its frozen server snapshot, merging concurrent
   * triggers (push gap, cold start, reconciliation) into one in-flight run
   * per group so the same group is never scanned twice at once.
   */
  private backfillGroup(groupId: string, generation: number): Promise<boolean> {
    const inFlight = this.backfillRuns.get(groupId);
    if (inFlight && inFlight.generation === generation) return inFlight.promise;
    const previous = inFlight ? inFlight.promise : null;
    const run: Promise<boolean> = (async () => {
      if (previous) await previous.catch(() => false);
      if (this.closed || generation !== this.connectionGeneration || !this.isGroupUsable()) return false;
      return this.runBackfillGroup(groupId, generation);
    })().finally(() => {
      const entry = this.backfillRuns.get(groupId);
      if (entry !== undefined && entry.promise === run) this.backfillRuns.delete(groupId);
    });
    this.backfillRuns.set(groupId, { generation, promise: run });
    return run;
  }

  /** 同一只读页共用原始截止时间；只重试服务端明确允许恢复的历史缺失。 */
  private async readBackfillHistoryPage(groupId: string, cursor: string, maxRecords: number, generation: number, memberEpoch: number | undefined): Promise<HistoryPageFrame> {
    const deadline = this.monotonicNow() + this.options.timing.acceptTimeoutMs;
    const current = () => !this.closed && generation === this.connectionGeneration && this.isGroupUsable()
      && memberEpoch === this.membershipEpochs.get(groupId) && (!this.onDemand || this.onDemand.isActive(groupId));
    for (let attempt = 0; ; attempt += 1) {
      if (!current()) throw linkOfflineError({ groupId });
      // 不把历史帧排在阻塞写者后：过期后仍滞留队列的帧无法由exchange超时撤回。
      while ((this.groupTransport?.pendingWrites ?? 0) > 0) {
        if (!current()) throw linkOfflineError({ groupId });
        const left = deadline - this.monotonicNow();
        if (left <= 0) throw agMessageError('INTERNAL', 'history page deadline expired', { groupId });
        await this.syncDelay(Math.min(5, Math.ceil(left)));
      }
      if (!current()) throw linkOfflineError({ groupId });
      const remaining = deadline - this.monotonicNow();
      if (remaining <= 0) throw agMessageError('INTERNAL', 'history page deadline expired', { groupId });
      try {
        const frame = await this.exchange('history_get', historyGetFrame(this.newId(), groupId, cursor, maxRecords), { groupId, timeoutMs: remaining }) as HistoryPageFrame;
        if (!current()) throw linkOfflineError({ groupId });
        return frame;
      } catch (cause) {
        const error = toAgMessageError(cause, 'INTERNAL');
        if (error.code !== 'PERSISTENCE_UNKNOWN' || !error.retryable || attempt >= 3) throw error;
        if (!current()) throw linkOfflineError({ groupId });
        const left = deadline - this.monotonicNow();
        if (left <= 0) throw error;
        // Close/断线/成员代次变化后，退避结束先校验，绝不续发旧页。
        const backoff = 50 * 2 ** attempt;
        if (left <= backoff) throw error;
        await this.syncDelay(backoff);
      }
    }
  }

  /**
   * One backfill pass: fetch history in cursor order from the local
   * receivedSeq, freeze the target at the first page's snapshotMaxSeq, and
   * stop once every record up to that target is written contiguously. New
   * records beyond the target arrive by push or the next pass, so a busy
   * group tail can never extend the scan forever. The pass returns false on
   * a lost link, a stalled cursor, a hole, page exhaustion or a storage
   * block, and the caller never reports progress it does not have.
   *
   * history_page.snapshotMaxSeq can include Redis-pending messages. It is a
   * readability watermark, not evidence that OTS persistedSeq advanced; it
   * is never written into the persistedSeq.
   */
  private async runBackfillGroup(groupId: string, generation: number): Promise<boolean> {
    if (!isVirtualGroupId(groupId)) return true;
    let start: bigint;
    let membershipStart: bigint;
    try {
      const cursors = await this.store.loadCursors(groupId);
      const state = await this.store.loadGroupState(groupId);
      start = BigInt(cursors.receivedSeq);
      membershipStart = BigInt(state?.joinedAfterSeq ?? ZERO_SEQ);
      if (membershipStart > start) {
        // Only the verified group projection may authorize skipping rows
        // below a new membership start (including existing stale cursors).
        await this.store.raiseCursors(groupId, membershipStart.toString());
        start = membershipStart;
      }
    } catch (cause) {
      this.markGroupBlocked(groupId, storageError(cause, `loading cursors for ${groupId} failed`));
      return false;
    }
    let cursor = start.toString();
    const memberEpoch=this.membershipEpochs.get(groupId);
    let target: bigint | null = null;
    let frontier = start;
    let pageLimit: number = AGMSG_DEFAULTS.historyPageDefaultLimit;
    for (let page = 0; page < MAX_HISTORY_PAGES; page += 1) {
      if (this.closed || generation !== this.connectionGeneration || !this.isGroupUsable()) return false;
      if(this.onDemand&&(!this.onDemand.isActive(groupId)||memberEpoch!==this.membershipEpochs.get(groupId)))return false;
      let frame: HistoryPageFrame;
      try {
        frame = await this.readBackfillHistoryPage(groupId, cursor, pageLimit, generation, memberEpoch);
      } catch (cause) {
        const error = toAgMessageError(cause, 'INTERNAL');
    if (error.code === 'NOT_VIRTUAL_GROUP_MEMBER' || error.code === 'VIRTUAL_GROUP_CLOSED') {
      this.noLongerEntitled.add(groupId);
      await this.removeGroup(groupId);
    }
        if (!error.storage) this.report(error);
        return false;
      }
      if (generation !== this.connectionGeneration || this.closed || !this.isGroupUsable()) return false;
      if(this.onDemand&&(!this.onDemand.isActive(groupId)||memberEpoch!==this.membershipEpochs.get(groupId)))return false;
      if (frame.groupId !== groupId) {
        this.report(agMessageError('CONFLICT', 'history_page groupId mismatch', { groupId }));
        return false;
      }
      if (this.blockedGroups.has(groupId)) return false;
      if (target === null) { const frozen=this.onDemand?.freezeTarget(groupId,frame.snapshotMaxSeq)??frame.snapshotMaxSeq;target=BigInt(frozen);this.snapshotTargets.set(groupId,frozen); }
      if (frame.records.length === 0) {
        // An empty page may only move by raising the cursor, and that raise
        // claims records before nextAfterSeq will never be delivered. Accept
        // it only when the locally persisted membership start proves this
        // member was never entitled to those records; otherwise the raise
        // would silently skip data and the pass fails instead. A stalled
        // cursor is also a failure unless the frozen target is already met.
        if (compareSeq(frame.nextAfterSeq, cursor) <= 0) return frontier >= target;
        const raised = BigInt(frame.nextAfterSeq);
        if (raised > membershipStart) {
          this.report(agMessageError(
            'CONFLICT',
            `history for ${groupId} starts at ${frame.nextAfterSeq}, beyond the locally proved joined boundary ${membershipStart}`,
            { groupId },
          ));
          return false;
        }
        cursor = frame.nextAfterSeq;
        if (raised > frontier) frontier = raised;
        try {
          await this.store.raiseCursors(groupId, cursor);
        } catch (cause) {
          this.markGroupBlocked(groupId, storageError(cause, `raising the membership start for ${groupId} failed`));
          return false;
        }
        this.wakeApply(groupId);
        if (frontier >= target) return true;
        continue;
      }
      let expected = frontier;
      for (const record of frame.records) {
        if (generation !== this.connectionGeneration || this.closed) return false;
        if (BigInt(record.seq) > expected + 1n) {
          this.report(agMessageError('INTERNAL', `backfilled record ${record.seq} is not contiguous`, { groupId }));
          return false;
        }
        if (BigInt(record.seq) > expected) expected = BigInt(record.seq);
      }
      try {
        const origins = await this.store.loadOutboundBatch(frame.records.map(record => record.clientMessageId ?? ''));
        if(this.onDemand&&(!this.onDemand.isActive(groupId)||memberEpoch!==this.membershipEpochs.get(groupId)))return false;
        const records = frame.records.map(record => {
          const data = record.data;
          const dataHash = canonicalHash(data);
          const envelope = origins.get(record.clientMessageId ?? '');
          return {
            groupId,
            seq: record.seq,
            messageId: record.messageId,
            clientMessageId: record.clientMessageId ?? '',
            senderUserId: record.senderUserId,
            data,
            dataHash,
            receivedAtMs: this.wallNow(),
            localOrigin: !!envelope && envelope.deliveryClass === 'durable' && envelope.dataHash === dataHash
              && (envelope.groupId === '' || envelope.groupId === groupId),
          };
        });
        if (generation !== this.connectionGeneration || this.closed) return false;
        const results = await this.store.appendDurableBatch(records);
        for (const result of results) {
          if (result.gap) {
            this.report(agMessageError('INTERNAL', 'backfilled page is not contiguous', { groupId }));
            return false;
          }
          const advanced = BigInt(result.receivedSeq);
          if (advanced > frontier) frontier = advanced;
        }
      } catch (cause) {
        if (isStorageError(cause)) {
          this.markGroupBlocked(groupId, storageError(cause, `storing history for ${groupId} failed`));
          return false;
        }
        this.report(toAgMessageError(cause, 'MESSAGE_CONFLICT', { groupId }));
        return false;
      }
      this.wakeApply(groupId);
      if (frontier >= target) return true;
      if (!frame.more || compareSeq(frame.nextAfterSeq, cursor) <= 0
        || frame.nextAfterSeq !== frame.records[frame.records.length - 1]?.seq) return false;
      cursor = frame.nextAfterSeq;
      pageLimit = nextBackfillPageLimit(frame.records);
    }
    this.report(agMessageError('INTERNAL', `history backfill for ${groupId} exceeded the page budget`, { groupId }));
    return false;
  }

  private async retryBlockedGroup(groupId: string): Promise<void> {
    if (!this.blockedGroups.has(groupId)) return;
    // Probe with a real write: a read can succeed while quotas still block
    // writes, and only a successful write proves the group is usable again.
    try {
      const state = await this.store.loadGroupState(groupId);
      if (state) await this.store.saveGroupState(state);
      this.blockedGroups.delete(groupId);
      this.applyRetryAttempts.delete(groupId);
    } catch (cause) {
      this.markGroupBlocked(groupId, storageError(cause, `storage for ${groupId} is still unavailable`));
    }
  }

  private markGroupBlocked(groupId: string | null, error: AgMessageError): void {
    if (groupId) {
      this.blockedGroups.add(groupId);
      this.report(error);
    } else {
      this.report(error);
    }
  if (!this.closed && this.groupHandshakeDone && (groupId === null || !this.onDemand && (this.priorityGroups === null || this.priorityGroups.has(groupId)))) this.setGroupState('degraded');
  }

  private reconcileTick(): void {
    // 只发布机器不接收消息，不运行热点补拉或目录对账。
    if (this.closed || this.options.publishOnly) return;
    if (this.onDemand) {
      // 消息补拉与目录任务互不等待：目录慢/失败不阻塞已激活群的追平。
      if (this.isGroupUsable()) void this.onDemand.reconcile().catch(error => this.report(toAgMessageError(error,'INTERNAL')));
      void this.runDirectoryTask();
      return;
    }
    if (this.closed || this.groupPassRunning !== null || !this.isGroupUsable()) return;
    const generation = this.connectionGeneration;
    void this.runGroupPass(generation, () => this.reconcileOnce(generation));
  }

  private async reconcileOnce(generation: number): Promise<void> {
    if (this.closed || generation !== this.connectionGeneration || !this.isGroupUsable()) return;
    let synced = true;
    // A blocked group is recovered with a real write probe first, but the
    // probe alone proves nothing about freshness: the group must also finish
    // a full backfill in this same round before the link may report ready.
    for (const blocked of [...this.blockedGroups]) {
      if (this.closed || generation !== this.connectionGeneration) return;
      await this.retryBlockedGroup(blocked);
    }
    try {
      await this.refreshVisibleGroups();
    } catch (cause) {
      const error = toAgMessageError(cause, 'INTERNAL', { message: 'periodic reconciliation failed' });
      this.report(error);
      synced = false;
    }
    if (this.closed || generation !== this.connectionGeneration || !this.isGroupUsable()) return;
    let groups: VisibleGroupRecord[] = [];
    try {
      groups = await this.store.loadVisibleGroups();
    } catch (cause) {
      this.report(storageError(cause, 'loading the visible group list failed'));
      return;
    }
    for (const group of groups) {
      if (this.closed || generation !== this.connectionGeneration || !this.isGroupUsable()) return;
      const backfilled = await this.backfillGroup(group.groupId, generation);
      if (!backfilled) synced = false;
    }
    if (this.closed || generation !== this.connectionGeneration || !this.isGroupUsable()) return;
    // Reconciliation is also the retry engine of a cold start that never
    // reached its snapshot: once every group is covered and no storage block
    // remains, the link may finally report ready.
    if (synced && this.blockedGroups.size === 0
      && (this.groupState === 'syncing' || this.groupState === 'degraded')) {
    if (this.options.initialSync.waitForAllGroups) this.updateSyncProgress(generation,{phase:'complete',priorityTotal:groups.length,priorityCompleted:groups.length,
      discoveredGroups:groups.length,syncedGroups:groups.length,discoveryComplete:true,failedGroups:[],generation});
      this.everReady = true;
      this.setGroupState('ready');
      this.resolveConnectWaiters();
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Inbound deliveries                                                      */
  /* ---------------------------------------------------------------------- */

  /** @internal Recheck local membership at the business-apply boundary, without an RPC. */
  async verifiedConversationId(groupId: string): Promise<string | undefined> {
    const group = await this.verifyGroup(groupId);
    return group.status === 'ready' && group.visible ? group.conversationId : undefined;
  }

  private async verifyGroup(groupId: string): Promise<GroupState> {
    let state: GroupState | null;
    try {
      state = await this.store.loadGroupState(groupId);
    } catch (cause) {
      throw storageError(cause, `loading group state for ${groupId} failed`);
    }
    if (state === null) {
      const provisional = defaultGroupState(groupId, this.wallNow());
      try {
        await this.store.saveGroupState(provisional);
      } catch (cause) {
        throw storageError(cause, `provisioning group state for ${groupId} failed`);
      }
      void this.refreshGroupState(groupId);
      return provisional;
    }
    if (state.status === 'closing' || state.status === 'closed') {
      throw agMessageError('VIRTUAL_GROUP_CLOSED', `group ${groupId} is ${state.status}`, { groupId });
    }
    if (!state.visible && state.status === 'ready') {
      throw agMessageError('NOT_VIRTUAL_GROUP_MEMBER', `group ${groupId} is not visible to this member`, { groupId });
    }
    return state;
  }

  /** A Kafka-accepted self-publish gains its seq only on later delivery/history. */
  private async isOwnDurable(groupId: string, clientMessageId: string, dataHash: string): Promise<boolean> {
    if (!clientMessageId) return false;
    const envelope = await this.store.loadOutbound(clientMessageId);
    return !!envelope && envelope.deliveryClass === 'durable' && envelope.dataHash === dataHash &&
      (envelope.groupId === '' || envelope.groupId === groupId);
  }

  private async handleDeliveryFrame(frame: DeliveryFrame): Promise<void> {
  const generation = this.connectionGeneration;
  if (this.closed) return;
    if (this.options.publishOnly) {
      this.report(agMessageError('INVALID_ARGUMENT', 'publish-only connection received a group delivery', {
        groupId: frame.groupId,
      }));
      return;
    }
    // 未激活群只记录有更新，不能由Push隐式触发全量历史、Inbox或业务预览。
    if (this.onDemand && !this.onDemand.isActive(frame.groupId)) { this.onDemand.noteUpdate(frame.groupId); return; }
    if (frame.deliveryClass === 'transient') {
      await this.verifyGroup(frame.groupId);
    if (this.closed || generation !== this.connectionGeneration) return;
      if (frame.stream && this.streamNegotiated) {
        this.streamReceive.receive(frame);
        return;
      }
      this.enqueueTransient(frame);
      return;
    }
    const group = await this.verifyGroup(frame.groupId);
  if (this.closed || generation !== this.connectionGeneration) return;
    if (frame.seq === null) {
      this.report(agMessageError('INVALID_ARGUMENT', 'durable delivery carried no seq', { groupId: frame.groupId }));
      return;
    }
    if(this.onDemand&&BigInt(frame.seq)<=BigInt(group.joinedAfterSeq))return;
    const data = frame.data;
    const record: DurableRecord = {
      groupId: frame.groupId,
      seq: frame.seq,
      messageId: frame.messageId,
      clientMessageId: frame.clientMessageId,
      senderUserId: frame.senderUserId,
      data,
      dataHash: canonicalHash(data),
      receivedAtMs: this.wallNow(),
      localOrigin: false,
    };
    let result: AppendDurableResult;
    try {
      record.localOrigin = await this.isOwnDurable(frame.groupId, frame.clientMessageId, record.dataHash);
    if (this.closed || generation !== this.connectionGeneration) return;
      result = await this.store.appendDurable(record);
    } catch (cause) {
      if (isStorageError(cause)) {
        this.markGroupBlocked(frame.groupId, storageError(cause, `storing a durable delivery for ${frame.groupId} failed`));
        return;
      }
      this.report(toAgMessageError(cause, 'MESSAGE_CONFLICT', { groupId: frame.groupId }));
      return;
    }
  if (this.closed || generation !== this.connectionGeneration) return;
    if (result.gap) {
      if (this.onDemand) this.onDemand.needCatchup(frame.groupId,frame.seq);
      else void this.backfillGroup(frame.groupId, this.connectionGeneration);
    }
    if (!result.duplicate && !record.localOrigin) {
      const message = { ...this.toDeliveryMessage(record), verifiedConversationId: group.conversationId };
      for (const handler of this.receivedHandlers) { try { handler(message); } catch { /* advisory observer isolation */ } }
    }
    this.wakeApply(frame.groupId);
  }

  private enqueueTransient(frame: DeliveryFrame): void {
    const groupId = frame.groupId;
    let seen = this.transientSeen.get(groupId);
    if (!seen) {
      seen = new Set();
      this.transientSeen.set(groupId, seen);
    }
    if (seen.has(frame.messageId)) return;
    if (seen.size >= MAX_TRANSIENT_DEDUP) {
      const dedup = this.transientDedupOrder.get(groupId) ?? [];
      const oldest = dedup.shift();
      if (oldest) seen.delete(oldest);
      this.transientDedupOrder.set(groupId, dedup);
    }
    seen.add(frame.messageId);
    const dedup = this.transientDedupOrder.get(groupId) ?? [];
    dedup.push(frame.messageId);
    this.transientDedupOrder.set(groupId, dedup);

    const message: DeliveryMessage = {
      deliveryClass: 'transient',
      groupId,
      messageId: frame.messageId,
      clientMessageId: frame.clientMessageId,
      senderUserId: frame.senderUserId,
      seq: null,
      data: frame.data,
      localOrigin: false,
    };
    // Strictly-increasing internal order marker: the queue is FIFO and the
    // marker proves the drain never reorders or replays.
    const order = (this.transientNextOrder.get(groupId) ?? 0) + 1;
    this.transientNextOrder.set(groupId, order);
    const queue = this.transientQueue.get(groupId) ?? [];
    queue.push({ order, message });
    this.transientQueue.set(groupId, queue);
    this.wakeTransient(groupId);
  }

  /* ---------------------------------------------------------------------- */
  /* Stream receive (replay_v1)                                              */
  /* ---------------------------------------------------------------------- */

  /** One in-order stream packet (live or replayed) reaches the low-level FIFO and the opaque outlet. */
  private handleStreamPacket(packet: StreamDeliveryPacket): void {
    const message: DeliveryMessage = {
      deliveryClass: 'transient',
      groupId: packet.groupId,
      messageId: packet.messageId,
      clientMessageId: packet.clientMessageId,
      senderUserId: packet.senderUserId,
      seq: null,
      data: packet.data,
      localOrigin: false,
      ...(packet.phase === undefined ? {} : {
        stream: { id: packet.streamId, phase: packet.phase, seq: packet.seq, issuedAtMs: packet.issuedAtMs ?? 0 },
      }),
    };
    this.enqueueStreamDelivery(message);
    this.emitStreamEvent({ type: 'packet', packet });
  }

  /**
   * Stream packets reuse the existing transient FIFO so the low-level
   * onDelivery keeps receiving them in seq order. This deliberately duplicates
   * the ~15 lines of enqueueTransient's bounded dedup/queue logic so the
   * stream feature stays an append-only block in this shared file.
   */
  private enqueueStreamDelivery(message: DeliveryMessage): void {
    const groupId = message.groupId;
    let seen = this.transientSeen.get(groupId);
    if (!seen) {
      seen = new Set();
      this.transientSeen.set(groupId, seen);
    }
    if (seen.has(message.messageId)) return;
    if (seen.size >= MAX_TRANSIENT_DEDUP) {
      const dedup = this.transientDedupOrder.get(groupId) ?? [];
      const oldest = dedup.shift();
      if (oldest) seen.delete(oldest);
      this.transientDedupOrder.set(groupId, dedup);
    }
    seen.add(message.messageId);
    const dedup = this.transientDedupOrder.get(groupId) ?? [];
    dedup.push(message.messageId);
    this.transientDedupOrder.set(groupId, dedup);

    const order = (this.transientNextOrder.get(groupId) ?? 0) + 1;
    this.transientNextOrder.set(groupId, order);
    const queue = this.transientQueue.get(groupId) ?? [];
    queue.push({ order, message });
    this.transientQueue.set(groupId, queue);
    this.wakeTransient(groupId);
  }

  private emitStreamEvent(event: StreamEvent): void {
    for (const handler of [...this.streamEventHandlers]) {
      try { handler(event); } catch { /* stream observers may never break the client */ }
    }
  }

  private wakeApply(groupId: string): void {
    if (this.onDemand && !this.onDemand.isActive(groupId)) return;
    if(this.closed)return;
    if(this.applyRunning.has(groupId)){this.pendingApplyGroups.add(groupId);return;}
    this.pendingApplyGroups.delete(groupId);
    this.applyRunning.add(groupId);
    void this.applyDurable(groupId).finally(() => {
      this.applyRunning.delete(groupId);
      if(this.pendingApplyGroups.has(groupId)&&this.deliveryHandler&&!this.closed){this.pendingApplyGroups.delete(groupId);this.wakeApply(groupId);}
    });
  }

  /**
   * One group's apply worker: walks the contiguous inbox chain from
   * appliedSeq+1 and never advances past a handler failure. A local-origin
   * merge advances without invoking the handler.
   */
  private async applyDurable(groupId: string): Promise<void> {
  const generation = this.connectionGeneration;
    for (;;) {
      if (this.closed || generation !== this.connectionGeneration) return;
      if(this.onDemand&&!this.onDemand.isActive(groupId))return;
      const membershipEpoch=this.membershipEpochs.get(groupId);
      let cursors: GroupCursors;
      let records: DurableRecord[];
      try {
        cursors = await this.store.loadCursors(groupId);
        this.appliedAdvanced(groupId,cursors.appliedSeq);
        records = await this.store.loadDurable(groupId, cursors.appliedSeq, 1);
      } catch (cause) {
        this.markGroupBlocked(groupId, storageError(cause, `loading the durable inbox for ${groupId} failed`));
        return;
      }
      const record = records[0];
    if (this.closed || generation !== this.connectionGeneration) return;
      if (!record || record.seq !== nextSeq(cursors.appliedSeq)) return;
      if(this.onDemand&&(!this.onDemand.isActive(groupId)||membershipEpoch!==this.membershipEpochs.get(groupId)))return;
      if (record.localOrigin) {
        try {
          await this.store.markApplied(groupId, record.seq);
          this.appliedAdvanced(groupId, record.seq);
        } catch (cause) {
          this.markGroupBlocked(groupId, storageError(cause, `advancing appliedSeq for ${groupId} failed`));
          return;
        }
        continue;
      }
      const handler = this.deliveryHandler;
      if (!handler) {
        // A handler registered later re-wakes this group without reordering.
        this.pendingApplyGroups.add(groupId);
        return;
      }
      try {
        const group = await this.verifyGroup(groupId);
        await handler({ ...this.toDeliveryMessage(record), verifiedConversationId: group.status === 'ready' && group.visible ? group.conversationId : undefined });
      } catch (cause) {
        const attempt = (this.applyRetryAttempts.get(groupId) ?? 0) + 1;
        this.applyRetryAttempts.set(groupId, attempt);
        this.report(toAgMessageError(cause, 'INTERNAL', {
          message: `durable handler failed for group ${groupId} seq ${record.seq}; appliedSeq is blocked`,
          groupId,
        }));
        const delay = Math.min(
          this.options.timing.applyRetryMaxMs,
          this.options.timing.applyRetryMinMs * 2 ** Math.min(attempt - 1, 16),
        );
        await sleep(delay);
        continue;
      }
      this.applyRetryAttempts.delete(groupId);
    if (this.closed || generation !== this.connectionGeneration) return;
      if(this.onDemand&&(!this.onDemand.isActive(groupId)||membershipEpoch!==this.membershipEpochs.get(groupId)))return;
      try {
        await this.store.markApplied(groupId, record.seq);
        this.appliedAdvanced(groupId, record.seq);
      } catch (cause) {
        this.markGroupBlocked(groupId, storageError(cause, `advancing appliedSeq for ${groupId} failed`));
        return;
      }
    }
  }

  private toDeliveryMessage(record: DurableRecord): DeliveryMessage {
    return {
      deliveryClass: 'durable',
      groupId: record.groupId,
      messageId: record.messageId,
      clientMessageId: record.clientMessageId,
      senderUserId: record.senderUserId,
      seq: record.seq,
      data: record.data,
      localOrigin: record.localOrigin,
    };
  }

  private wakeTransient(groupId: string): void {
    if (this.closed || this.transientDraining.has(groupId)) return;
    this.transientDraining.add(groupId);
    void this.drainTransient(groupId).finally(() => {
      this.transientDraining.delete(groupId);
    });
  }

  /** Per-group FIFO transient drain. A handler failure is reported and the stream continues. */
  private async drainTransient(groupId: string): Promise<void> {
    let lastOrder = 0;
    for (;;) {
      if (this.closed) return;
      const handler = this.deliveryHandler;
      if (!handler) return;
      const queue = this.transientQueue.get(groupId);
      if (!queue || queue.length === 0) return;
      const entry = queue.shift()!;
      if (entry.order <= lastOrder) {
        this.report(agMessageError('INTERNAL', `transient order regressed for group ${groupId}`, { groupId }));
        return;
      }
      lastOrder = entry.order;
      try {
        await handler(entry.message);
      } catch (cause) {
        this.report(toAgMessageError(cause, 'INTERNAL', {
          message: `transient handler failed for group ${groupId} message ${entry.message.messageId}`,
          groupId,
        }));
      }
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Publish                                                                 */
  /* ---------------------------------------------------------------------- */

  async publish(options: PublishOptions): Promise<PublishReceipt> {
    if (options === null || typeof options !== 'object') {
      throw agMessageError('INVALID_ARGUMENT', 'publish requires an options object');
    }
    if (options.stream !== undefined) {
      if (options.deliveryClass !== 'transient' || options.stream === null || typeof options.stream !== 'object') {
        throw agMessageError('INVALID_ARGUMENT', 'stream requires transient and an id/phase object');
      }
      if (options.conversationId && options.conversationId !== `agc_${options.groupId?.slice(4)}`) {
        throw agMessageError('INVALID_ARGUMENT', 'stream group and conversation mismatch');
      }
      return this.publishStream({ groupId: options.groupId ?? '', streamId: options.stream.id, phase: options.stream.phase, data: options.data, clientMessageId: options.clientMessageId });
    }
    const groupId = typeof options.groupId === 'string' ? options.groupId : '';
    const conversationId = typeof options.conversationId === 'string' ? options.conversationId : '';
    if (groupId === '' && conversationId === '') {
      throw agMessageError('INVALID_ARGUMENT', 'groupId or conversationId is required');
    }
    if (groupId !== '' && !isVirtualGroupId(groupId)) {
      throw agMessageError('INVALID_ARGUMENT', `groupId must have the ${'agv_'} prefix`);
    }
    if (conversationId !== '' && !isVirtualConversationId(conversationId)) {
      throw agMessageError('INVALID_ARGUMENT', `conversationId must have the ${'agc_'} prefix`);
    }
    const deliveryClass = options.deliveryClass ?? 'durable';
    if (deliveryClass !== 'durable' && deliveryClass !== 'transient') {
      throw agMessageError('INVALID_ARGUMENT', "deliveryClass must be 'durable' or 'transient'");
    }
    const data = options.data;
    if (data === undefined) {
      throw agMessageError('INVALID_ARGUMENT', 'data is required; a missing value is not null');
    }
    // Throws INVALID_ARGUMENT / DATA_TOO_LARGE before anything is stored.
    validateOutboundData(data, this.effectivePublishDataBytes());
    let clientMessageId = options.clientMessageId ?? '';
    if (clientMessageId !== '' && (!/^[A-Za-z0-9._:-]{1,128}$/.test(clientMessageId))) {
      throw agMessageError('INVALID_ARGUMENT', 'clientMessageId must be 1..128 bytes of [A-Za-z0-9._:-]');
    }
    if (clientMessageId === '') clientMessageId = this.newId();
    const dataHash = canonicalHash(data);
    if (this.options.durableBatch !== null && deliveryClass === 'durable') {
      // 机器持久队列要求groupId；局部有序与恢复都以群为单位。
      if (!/^agv_[0-9a-f]{64}$/.test(groupId)) {
        throw agMessageError('INVALID_ARGUMENT', 'durable batch publishes require groupId');
      }
      const expectedConversationId = `${CONVERSATION_ID_PREFIX}${groupId.slice(GROUP_ID_PREFIX.length)}`;
      if (conversationId !== '' && conversationId !== expectedConversationId) {
        throw agMessageError('INVALID_ARGUMENT', 'groupId and conversationId mismatch');
      }
      return this.publishDurableBatch({
        groupId,
        conversationId: expectedConversationId,
        clientMessageId,
        data,
        dataHash,
        dataBytes: canonicalByteLength(data),
        createdAtMs: this.wallNow(),
      }, { signal: options.signal, timeoutMs: options.timeoutMs });
    }
    if (options.signal !== undefined || options.timeoutMs !== undefined) {
      throw agMessageError('INVALID_ARGUMENT', 'signal/timeoutMs are only supported by the machine durable batch queue');
    }

    let envelope: OutboundEnvelope;
    try {
      const existing = await this.store.loadOutbound(clientMessageId);
      if (existing) {
        if (existing.deliveryClass !== deliveryClass
          || (groupId !== '' && existing.groupId !== '' && existing.groupId !== groupId)
          || (conversationId !== '' && existing.conversationId !== '' && existing.conversationId !== conversationId)
          || existing.dataHash !== dataHash) {
          throw agMessageError('MESSAGE_CONFLICT', 'clientMessageId was already used with different content', {
            clientMessageId,
            groupId: existing.groupId,
            conversationId: existing.conversationId,
          });
        }
        envelope = existing;
        if (envelope.persisted) return receiptFromEnvelope(envelope);
        if (envelope.accepted) return receiptFromEnvelope(envelope);
      } else {
        envelope = {
          clientMessageId,
          groupId,
          conversationId,
          deliveryClass,
          data,
          dataHash,
          createdAtMs: this.wallNow(),
          serverMessageId: '',
          seq: null,
          persisted: false,
          accepted: false,
          state: '',
        };
        await this.store.saveOutbound(envelope);
      }
    } catch (cause) {
      throw toAgMessageError(cause, 'INTERNAL', { clientMessageId, groupId, conversationId });
    }

    if (!this.isGroupUsable()) {
      throw this.unknownPublish(envelope, 'the group message link is not connected');
    }

    const frameId = this.newId();
    let reply: AgMessageFrame;
    try {
      reply = await this.exchange('publish', publishFrame({
        frameId,
        groupId: groupId || undefined,
        conversationId: conversationId || undefined,
        clientMessageId,
        deliveryClass,
        data,
      }), { groupId, clientMessageId });
    } catch (cause) {
      const error = toAgMessageError(cause, 'INTERNAL');
      if (error.storage) {
        this.markGroupBlocked(groupId || null, error);
        throw error;
      }
      if (isDefinitePublishFailure(error.code)) {
        await this.saveEnvelopeState(envelope, 'failed');
        throw error;
      }
      // Timeouts, disconnects and server-unknown outcomes are never definite failures.
      throw this.unknownPublish(envelope, error.message);
    }
    const result = reply as PublishResultFrame;
    if (result.clientMessageId !== clientMessageId) {
      throw this.unknownPublish(envelope, 'publish_result clientMessageId mismatch');
    }
    if (result.deliveryClass !== deliveryClass) {
      throw this.unknownPublish(envelope, 'publish_result deliveryClass mismatch');
    }
    if (result.groupId !== undefined && groupId !== '' && result.groupId !== groupId) {
      throw this.unknownPublish(envelope, 'publish_result groupId mismatch');
    }
    if (result.conversationId !== undefined && conversationId !== '' && result.conversationId !== conversationId) {
      throw this.unknownPublish(envelope, 'publish_result conversationId mismatch');
    }
    const resolvedGroupId = result.groupId ?? groupId;
    const resolvedConversationId = result.conversationId ?? conversationId;
    envelope.groupId = resolvedGroupId;
    envelope.conversationId = resolvedConversationId;
    const receipt: PublishReceipt = {
      groupId: resolvedGroupId,
      conversationId: resolvedConversationId,
      clientMessageId,
      serverMessageId: result.serverMessageId,
      deliveryClass,
      seq: null,
      persisted: false,
      state: 'unknown',
    };
    if (deliveryClass === 'durable' && result.persisted) {
      if (result.seq === null) {
        throw this.unknownPublish(envelope, 'persisted publish_result carried no seq');
      }
      receipt.seq = result.seq;
      receipt.persisted = true;
      receipt.state = 'persisted';
      envelope.serverMessageId = result.serverMessageId;
      envelope.seq = result.seq;
      envelope.persisted = true;
      envelope.accepted = true;
      envelope.state = 'persisted';
      await this.saveEnvelope(envelope);
      await this.mergeOwnDurable(envelope, resolvedGroupId);
      return receipt;
    }
    if (deliveryClass === 'transient') {
      if (result.state !== 'accepted' && result.state !== 'internal') {
        throw this.unknownPublish(envelope, 'unexpected transient publish_result state');
      }
      receipt.state = result.state === 'accepted' ? 'accepted' : 'internal';
      envelope.serverMessageId = result.serverMessageId;
      envelope.accepted = true;
      envelope.state = receipt.state;
      await this.saveEnvelope(envelope);
      return receipt;
    }
    if (result.state === 'accepted') {
      receipt.state = 'accepted';
      envelope.serverMessageId = result.serverMessageId;
      envelope.accepted = true;
      envelope.state = 'accepted';
      await this.saveEnvelope(envelope);
      return receipt;
    }
    if (result.state === 'persisted' && result.seq === null) {
      throw this.unknownPublish(envelope, 'persisted publish_result carried no seq');
    }
    throw this.unknownPublish(envelope, 'the entry could not prove the publish outcome');
  }

  /**
   * 机器持久有序批量：先原子入队再等待整批accepted；返回逐条接收回执。
   * unknown只结束本次等待，绝不回写旧envelope状态或降级为单条发送。
   */
  private async publishDurableBatch(
    input: DurableBatchPublishInput,
    wait: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<PublishReceipt> {
    const sender = this.durableSender;
    if (!sender) {
      throw agMessageError('UNSUPPORTED_VERSION', 'durable batch mode is not configured for this client');
    }
    if (!this.durableBatchNegotiated) {
      throw agMessageError(
        'UNSUPPORTED_VERSION',
        'durableBatchMode=ordered_v1 was not negotiated on this connection; no batch was written',
        { groupId: input.groupId, clientMessageId: input.clientMessageId, conversationId: input.conversationId },
      );
    }
    if (!this.isGroupUsable()) {
      throw linkOfflineError({ groupId: input.groupId, clientMessageId: input.clientMessageId });
    }
    if (wait.timeoutMs !== undefined && (!Number.isSafeInteger(wait.timeoutMs) || wait.timeoutMs <= 0)) {
      throw agMessageError('INVALID_ARGUMENT', 'timeoutMs must be a positive integer');
    }
    if (wait.signal !== undefined && (!wait.signal || typeof wait.signal.aborted !== 'boolean'
      || typeof wait.signal.addEventListener !== 'function')) {
      throw agMessageError('INVALID_ARGUMENT', 'signal must be an AbortSignal');
    }
    try {
      return await sender.publish(input, wait);
    } catch (cause) {
      const error = toAgMessageError(cause, 'INTERNAL', {
        groupId: input.groupId,
        clientMessageId: input.clientMessageId,
        conversationId: input.conversationId,
      });
      if (error.storage) this.markGroupBlocked(input.groupId, error);
      throw error;
    }
  }

  /** 显式重试暂停群并优先恢复原未决批次；仅durableBatch机器客户端可用。 */
  async retryPendingDurableBatches(): Promise<void> {
    if (!this.durableSender) {
      throw agMessageError('INVALID_ARGUMENT', "retryPendingDurableBatches requires durableBatch on a machine client");
    }
    await this.durableSender.retryPending();
  }

  /**
   * Merges a persisted self-published durable message into the local inbox
   * with the original data and the confirmed seq. The handler is not invoked
   * for local-origin records: this is a local merge, never remote delivery.
   */
  private async mergeOwnDurable(envelope: OutboundEnvelope, groupId: string): Promise<void> {
    if (groupId === '' || !isVirtualGroupId(groupId) || envelope.seq === null) return;
    if(this.onDemand&&!this.onDemand.isActive(groupId)){this.onDemand.noteUpdate(groupId);return;}
    const record: DurableRecord = {
      groupId,
      seq: envelope.seq,
      messageId: envelope.serverMessageId,
      clientMessageId: envelope.clientMessageId,
      senderUserId: this.userIdValue ?? '',
      data: envelope.data,
      dataHash: envelope.dataHash,
      receivedAtMs: this.wallNow(),
      localOrigin: true,
    };
    try {
      const result = await this.store.appendDurable(record);
      if(result.gap){
        if(this.onDemand){if(this.onDemand.isActive(groupId))this.onDemand.needCatchup(groupId,record.seq);else this.onDemand.noteUpdate(groupId);}
        else void this.backfillGroup(groupId,this.connectionGeneration);
      }
    } catch (cause) {
      if (isStorageError(cause)) {
        this.markGroupBlocked(groupId, storageError(cause, `merging the local publish for ${groupId} failed`));
      } else {
        this.report(toAgMessageError(cause, 'MESSAGE_CONFLICT', { groupId }));
      }
      return;
    }
    this.wakeApply(groupId);
  }

  async getPublishState(clientMessageId: string): Promise<PublishState> {
    if (typeof clientMessageId !== 'string' || clientMessageId === '' || clientMessageId.length > 128) {
      throw agMessageError('INVALID_ARGUMENT', 'clientMessageId is required');
    }
    let envelope: OutboundEnvelope | null;
    try {
      envelope = await this.store.loadOutbound(clientMessageId);
    } catch (cause) {
      throw storageError(cause, 'loading the outbound envelope failed');
    }
    if (!envelope) return 'not_accepted';
    // 机器durable回执只来自本地队列事实；不能再用单条publish_state_get推断批次状态。
    if (this.options.durableBatch !== null && envelope.deliveryClass === 'durable') {
      return this.durableSender ? this.durableSender.localState(clientMessageId) : 'unknown';
    }
    if (envelope.persisted) return 'persisted';
    const knownAccepted = envelope.accepted;
    if (knownAccepted && envelope.deliveryClass === 'transient') return 'accepted';
    if (!this.isGroupUsable()) {
      return knownAccepted ? 'accepted' : 'unknown';
    }
    let reply: AgMessageFrame;
    try {
      reply = await this.exchange('publish_state_get', publishStateGetFrame(
        this.newId(),
        clientMessageId,
        envelope.groupId || undefined,
      ), { groupId: envelope.groupId, clientMessageId });
    } catch (cause) {
      this.report(toAgMessageError(cause, 'INTERNAL'));
      return knownAccepted ? 'accepted' : 'unknown';
    }
    const result = reply as PublishResultFrame;
    if (result.clientMessageId !== clientMessageId) {
      this.report(agMessageError('INVALID_ARGUMENT', 'publish_state_get clientMessageId mismatch', {
        clientMessageId,
      }));
      return knownAccepted ? 'accepted' : 'unknown';
    }
    envelope.groupId = result.groupId ?? envelope.groupId;
    envelope.conversationId = result.conversationId ?? envelope.conversationId;
    if (result.persisted && result.seq !== null) {
      envelope.persisted = true;
      envelope.accepted = true;
      envelope.seq = result.seq;
      envelope.serverMessageId = result.serverMessageId || envelope.serverMessageId;
      envelope.state = 'persisted';
      await this.saveEnvelope(envelope);
      await this.mergeOwnDurable(envelope, envelope.groupId);
      return 'persisted';
    }
    if (result.state === 'accepted') {
      envelope.accepted = true;
      envelope.serverMessageId = result.serverMessageId || envelope.serverMessageId;
      envelope.state = result.state;
      await this.saveEnvelope(envelope);
      return 'accepted';
    }
    return knownAccepted ? 'accepted' : 'unknown';
  }

  /* ---------------------------------------------------------------------- */
  /* Stream send (replay_v1)                                                 */
  /* ---------------------------------------------------------------------- */

  private requireStreaming(): void {
    if (!this.options.streaming) {
      throw agMessageError('UNSUPPORTED_VERSION', 'streaming is not enabled for this client');
    }
  }

  /** Serializes sends per (groupId, streamId); a failed task never poisons the chain. */
  private streamSendChain<T>(groupId: string, streamId: string, task: () => Promise<T>): Promise<T> {
    const key = `${groupId}\u0000${streamId}`;
    const previous = this.streamSendChains.get(key) ?? Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.then(() => undefined, () => undefined);
    this.streamSendChains.set(key, tail);
    void tail.then(() => { if (this.streamSendChains.get(key) === tail) this.streamSendChains.delete(key); });
    return run;
  }

  /**
   * Send one stream packet. The SDK allocates `seq` (contiguous from 1) and
   * `issuedAtMs` exactly once and freezes them in the persisted envelope:
   * retrying the same clientMessageId re-sends the frozen metadata and data
   * verbatim, never a new seq. `end` is only accepted after every earlier
   * packet has a definite accepted outcome, and a packet whose outcome is
   * unknown blocks new seqs until it is retried — both enforced atomically by
   * the store. Stream packets are transient and never touch the durable inbox.
   */
  async publishStream(options: StreamPublishOptions): Promise<PublishReceipt> {
    if (options === null || typeof options !== 'object') {
      throw agMessageError('INVALID_ARGUMENT', 'publishStream requires an options object');
    }
    this.requireStreaming();
    const groupId = typeof options.groupId === 'string' ? options.groupId : '';
    if (!isVirtualGroupId(groupId)) {
      throw agMessageError('INVALID_ARGUMENT', `groupId must have the ${GROUP_ID_PREFIX} prefix`);
    }
    const streamId = typeof options.streamId === 'string' ? options.streamId : '';
    assertStreamId(streamId);
    const phase = options.phase;
    if (phase !== 'start' && phase !== 'delta' && phase !== 'end') {
      throw agMessageError('INVALID_ARGUMENT', "phase must be 'start', 'delta' or 'end'");
    }
    const data = options.data;
    if (data === undefined) {
      throw agMessageError('INVALID_ARGUMENT', 'data is required; a missing value is not null');
    }
    // Throws INVALID_ARGUMENT / DATA_TOO_LARGE before anything is stored.
    validateOutboundData(data, this.effectivePublishDataBytes());
    let clientMessageId = options.clientMessageId ?? '';
    if (clientMessageId !== '' && (!/^[A-Za-z0-9._:-]{1,128}$/.test(clientMessageId))) {
      throw agMessageError('INVALID_ARGUMENT', 'clientMessageId must be 1..128 bytes of [A-Za-z0-9._:-]');
    }
    if (clientMessageId === '') clientMessageId = this.newId();
    if (!this.isGroupUsable()) {
      throw linkOfflineError({ groupId, clientMessageId });
    }
    if (!this.streamNegotiated) {
      throw agMessageError('UNSUPPORTED_VERSION', 'the server did not negotiate streamMode=replay_v1 on this connection');
    }
    const dataHash = canonicalHash(data);
    const dataBytes = utf8ByteLength(canonicalize(data));
    if (this.streamBatchNegotiated && this.store.beginStreamBatch && this.store.settleStreamBatch) {
      return this.enqueueStreamBatch(groupId, streamId, phase, data, dataHash, dataBytes, clientMessageId);
    }
    return this.streamSendChain(groupId, streamId, () =>
      this.runPublishStream(groupId, streamId, phase, data, dataHash, dataBytes, clientMessageId));
  }

  private streamBatchCutoffBytes(): number {
    if (this.dataLimit256K && this.maxPublishDataBytes > DEFAULT_PUBLISH_DATA_BYTES) {
      return STREAM_BATCH_EXPANDED_CUTOFF_BYTES;
    }
    return STREAM_BATCH_LEGACY_CUTOFF_BYTES;
  }

  private enqueueStreamBatch(
    groupId: string,
    streamId: string,
    phase: StreamPhase,
    data: JSONValue,
    dataHash: string,
    dataBytes: number,
    clientMessageId: string,
  ): Promise<PublishReceipt> {
    const key = `${groupId}\u0000${streamId}`;
    return new Promise<PublishReceipt>((resolve, reject) => {
      let lane = this.streamBatchLanes.get(key);
      if (!lane) {
        lane = { inFlight: false, pending: [] };
        this.streamBatchLanes.set(key, lane);
      }
      lane.pending.push({ groupId, streamId, phase, data, dataHash, dataBytes, clientMessageId, resolve, reject });
      if (!lane.inFlight) {
        lane.inFlight = true;
        void this.drainStreamBatchLane(key, lane);
      }
    });
  }

  private async drainStreamBatchLane(
    key: string,
    lane: {
      inFlight: boolean;
      pending: Array<{
        groupId: string;
        streamId: string;
        phase: StreamPhase;
        data: JSONValue;
        dataHash: string;
        dataBytes: number;
        clientMessageId: string;
        resolve: (receipt: PublishReceipt) => void;
        reject: (error: unknown) => void;
      }>;
    },
  ): Promise<void> {
    try {
      while (lane.pending.length > 0 && !this.closed) {
        const first = lane.pending[0]!;
        const cutoff = this.streamBatchCutoffBytes();
        const nextBatch: typeof lane.pending = [];
        const seenClientIds = new Set<string>();
        let estBytes = 128 + first.groupId.length + first.streamId.length;
        while (nextBatch.length < lane.pending.length && nextBatch.length < STREAM_BATCH_MAX_ITEMS) {
          const cand = lane.pending[nextBatch.length]!;
          if (seenClientIds.has(cand.clientMessageId)) break;
          if (nextBatch.length > 0 && cand.phase === 'start') break;
          const itemBytes = cand.dataBytes + cand.clientMessageId.length + cand.streamId.length + 128;
          if (nextBatch.length > 0 && estBytes + itemBytes > cutoff) break;
          estBytes += itemBytes;
          nextBatch.push(cand);
          seenClientIds.add(cand.clientMessageId);
          if (cand.phase === 'end') break;
        }
        lane.pending.splice(0, nextBatch.length);
        try {
          await this.streamSendChain(first.groupId, first.streamId, () => this.flushStreamBatch(nextBatch));
        } catch (cause) {
          const err = toAgMessageError(cause, 'INTERNAL');
          for (const entry of nextBatch) {
            entry.reject(err);
          }
        }
      }
    } finally {
      lane.inFlight = false;
      if (this.closed) {
        const dropped = lane.pending.splice(0, lane.pending.length);
        this.streamBatchLanes.delete(key);
        for (const entry of dropped) {
          entry.reject(agMessageError('INTERNAL', 'agMessage client is closed', {
            clientMessageId: entry.clientMessageId,
            groupId: entry.groupId,
          }));
        }
      } else if (lane.pending.length === 0) {
        this.streamBatchLanes.delete(key);
      } else {
        lane.inFlight = true;
        void this.drainStreamBatchLane(key, lane);
      }
    }
  }

  private async flushStreamBatch(
    batch: Array<{
      groupId: string;
      streamId: string;
      phase: StreamPhase;
      data: JSONValue;
      dataHash: string;
      dataBytes: number;
      clientMessageId: string;
      resolve: (receipt: PublishReceipt) => void;
      reject: (error: unknown) => void;
    }>,
  ): Promise<void> {
    const first = batch[0]!;
    type BatchEntry = typeof first;
    type Chunk =
      | { kind: 'existing'; items: Array<{ entry: BatchEntry; env: OutboundEnvelope }> }
      | { kind: 'new'; entries: BatchEntry[] };
    const chunks: Chunk[] = [];
    for (const entry of batch) {
      try {
        const existing = await this.store.loadOutbound(entry.clientMessageId);
        if (existing) {
          if (existing.deliveryClass !== 'transient'
            || existing.groupId !== entry.groupId
            || existing.dataHash !== entry.dataHash
            || existing.stream === undefined
            || existing.stream.id !== entry.streamId
            || existing.stream.phase !== entry.phase) {
            entry.reject(agMessageError('MESSAGE_CONFLICT', 'clientMessageId was already used with different content', {
              clientMessageId: entry.clientMessageId,
              groupId: existing.groupId || entry.groupId,
            }));
            continue;
          }
          if (existing.persisted || existing.accepted) {
            await this.settleStreamState(existing, entry.phase === 'end' ? 'closed' : null);
            entry.resolve(receiptFromEnvelope(existing));
            continue;
          }
          const last = chunks[chunks.length - 1];
          const prevEnv = last?.kind === 'existing' ? last.items[last.items.length - 1]?.env : undefined;
          const canMerge = prevEnv?.stream !== undefined
            && prevEnv.stream.phase !== 'end'
            && BigInt(existing.stream.seq) === BigInt(prevEnv.stream.seq) + 1n;
          if (last?.kind === 'existing' && canMerge) {
            last.items.push({ entry, env: existing });
          } else {
            chunks.push({ kind: 'existing', items: [{ entry, env: existing }] });
          }
          continue;
        }
        const last = chunks[chunks.length - 1];
        if (last?.kind === 'new') {
          last.entries.push(entry);
        } else {
          chunks.push({ kind: 'new', entries: [entry] });
        }
      } catch (cause) {
        entry.reject(toAgMessageError(cause, 'INTERNAL'));
      }
    }

    for (const chunk of chunks) {
      let active: Array<{ entry: BatchEntry; env: OutboundEnvelope }>;
      if (chunk.kind === 'existing') {
        active = chunk.items;
      } else {
        if (!this.store.beginStreamBatch) {
          for (const entry of chunk.entries) {
            entry.reject(agMessageError('INTERNAL', 'the configured store cannot atomically allocate stream batches'));
          }
          continue;
        }
        try {
          const nowMs = this.wallNow();
          const issuedAtMs = this.serverNow();
          const allocatedEnvs = await this.store.beginStreamBatch(chunk.entries.map((entry) => ({
            groupId: entry.groupId,
            streamId: entry.streamId,
            phase: entry.phase,
            issuedAtMs,
            nowMs,
            dataBytes: entry.dataBytes,
            envelope: {
              clientMessageId: entry.clientMessageId,
              groupId: entry.groupId,
              conversationId: '',
              deliveryClass: 'transient',
              data: entry.data,
              dataHash: entry.dataHash,
              createdAtMs: nowMs,
              serverMessageId: '',
              seq: null,
              persisted: false,
              accepted: false,
              state: '',
            },
          })));
          active = chunk.entries.map((entry, i) => ({ entry, env: allocatedEnvs[i]! }));
        } catch (cause) {
          const err = toAgMessageError(cause, 'INTERNAL');
          for (const entry of chunk.entries) entry.reject(err);
          continue;
        }
      }
      // 纵深防御：按严格连续 seq 且唯一 clientMessageId 且 end 仅在批尾切片发送。
      let start = 0;
      const seen = new Set<string>([active[0]!.env.clientMessageId]);
      for (let i = 1; i <= active.length; i += 1) {
        let shouldSplit = i === active.length;
        if (!shouldSplit) {
          const prev = active[i - 1]!.env;
          const cur = active[i]!.env;
          shouldSplit = prev.stream === undefined || cur.stream === undefined
            || prev.stream.phase === 'end'
            || BigInt(cur.stream.seq) !== BigInt(prev.stream.seq) + 1n
            || seen.has(cur.clientMessageId);
        }
        if (shouldSplit) {
          await this.sendStreamBatchChunk(first.groupId, first.streamId, active.slice(start, i));
          start = i;
          seen.clear();
        }
        if (i < active.length) seen.add(active[i]!.env.clientMessageId);
      }
    }
  }

  private async sendStreamBatchChunk(
    groupId: string,
    streamId: string,
    active: Array<{
      entry: {
        resolve: (receipt: PublishReceipt) => void;
        reject: (error: unknown) => void;
      };
      env: OutboundEnvelope;
    }>,
  ): Promise<void> {
    if (active.length === 0) return;
    const request = {
      groupId,
      streamId,
      items: active.map(({ env }) => ({
        clientMessageId: env.clientMessageId,
        stream: {
          id: env.stream!.id,
          phase: env.stream!.phase,
          seq: env.stream!.seq,
          issuedAtMs: env.stream!.issuedAtMs,
        },
        data: env.data,
      })),
    };
    try {
      const reply = await this.exchange('call', callFrame({
        frameId: this.newId(),
        operation: STREAM_BATCH_OPERATION,
        request,
      }), { groupId });
      const result = (reply as CallResultFrame).result as {
        groupId?: string;
        conversationId?: string;
        state?: string;
        items?: Array<{ clientMessageId?: string; serverMessageId?: string; seq?: string }>;
      };
      if (result.state !== 'accepted' || !Array.isArray(result.items) || result.items.length !== active.length) {
        for (const { entry, env } of active) {
          entry.reject(this.unknownPublish(env, 'stream batch call_result malformed'));
        }
        return;
      }
      const settledEnvs: OutboundEnvelope[] = [];
      const resolvedEntries: typeof active = [];
      for (let i = 0; i < active.length; i += 1) {
        const { entry, env } = active[i]!;
        const item = result.items[i]!;
        if (item.clientMessageId !== env.clientMessageId || item.seq !== env.stream!.seq) {
          entry.reject(this.unknownPublish(env, 'stream batch item mismatch'));
          continue;
        }
        env.groupId = result.groupId || env.groupId;
        env.conversationId = result.conversationId || env.conversationId;
        env.serverMessageId = item.serverMessageId ?? '';
        env.accepted = true;
        env.state = 'accepted';
        settledEnvs.push(env);
        resolvedEntries.push({ entry, env });
      }
      if (settledEnvs.length > 0 && this.store.settleStreamBatch && this.store.loadStreamSend) {
        try {
          const curState = await this.store.loadStreamSend(groupId, streamId);
          if (curState) {
            const settledIds = new Set(settledEnvs.map((e) => e.clientMessageId));
            const prevIds = curState.unresolvedClientMessageIds
              ?? (curState.unresolvedClientMessageId ? [curState.unresolvedClientMessageId] : []);
            const remaining = prevIds.filter((id) => !settledIds.has(id));
            const nextState: StreamSendState = {
              ...curState,
              status: curState.status === 'broken' ? 'broken' : (settledEnvs.some((e) => e.stream?.phase === 'end') ? 'closed' : curState.status),
              unresolvedClientMessageId: remaining[0] ?? null,
              unresolvedClientMessageIds: remaining.length > 0 ? remaining : undefined,
              updatedAtMs: this.wallNow(),
            };
            await this.store.settleStreamBatch(nextState, settledEnvs);
          }
        } catch (storeCause) {
          const storeErr = toAgMessageError(storeCause, 'INTERNAL');
          if (storeErr.storage) this.markGroupBlocked(groupId, storeErr);
          this.report(storeErr);
          for (const { entry, env } of resolvedEntries) {
            entry.reject(this.unknownPublish(env, `stream batch accepted but local settle failed: ${storeErr.message}`));
          }
          return;
        }
      }
      for (const { entry, env } of resolvedEntries) {
        entry.resolve(receiptFromEnvelope(env));
      }
    } catch (cause) {
      const err = toAgMessageError(cause, 'PERSISTENCE_UNKNOWN');
      if (err.code === 'OVERLOADED') {
        for (const { entry, env } of active) {
          try {
            await this.saveEnvelopeState(env, 'failed');
          } catch (storeCause) {
            const storeErr = toAgMessageError(storeCause, 'INTERNAL');
            if (storeErr.storage) this.markGroupBlocked(groupId, storeErr);
            this.report(storeErr);
          }
          entry.reject(toAgMessageError(err, 'OVERLOADED', {
            clientMessageId: env.clientMessageId,
            groupId: env.groupId,
            conversationId: env.conversationId,
            retryable: true,
            retry: {
              clientMessageId: env.clientMessageId,
              groupId: env.groupId,
              conversationId: env.conversationId,
              deliveryClass: env.deliveryClass,
              dataHash: env.dataHash,
            },
          }));
        }
        return;
      }
      const expiredTail = err.code === 'CONFLICT'
        && active.some(({ env }) => env.stream?.phase === 'end' && this.serverNow() - env.stream.issuedAtMs > 30_000);
      const definite = expiredTail || [
        'MESSAGE_CONFLICT', 'INVALID_ARGUMENT', 'DATA_TOO_LARGE', 'NOT_VIRTUAL_GROUP_MEMBER',
        'VIRTUAL_GROUP_CLOSED', 'STALE_MEMBER_REVISION', 'UNAUTHORIZED', 'NOT_FOUND',
        'CONFLICT', 'UNSUPPORTED_VERSION',
      ].includes(err.code);
      let settleFailed: AgMessageError | null = null;
      if (definite && this.store.settleStreamBatch && this.store.loadStreamSend) {
        try {
          const curState = await this.store.loadStreamSend(groupId, streamId);
          if (curState) {
            const failedEnvs = active.map(({ env }) => ({ ...env, state: 'failed' }));
            const failedIds = new Set(failedEnvs.map((e) => e.clientMessageId));
            const prevIds = curState.unresolvedClientMessageIds
              ?? (curState.unresolvedClientMessageId ? [curState.unresolvedClientMessageId] : []);
            const remaining = prevIds.filter((id) => !failedIds.has(id));
            await this.store.settleStreamBatch(
              {
                ...curState,
                status: 'broken',
                unresolvedClientMessageId: remaining[0] ?? null,
                unresolvedClientMessageIds: remaining.length > 0 ? remaining : undefined,
                updatedAtMs: this.wallNow(),
              },
              failedEnvs,
            );
          }
        } catch (storeCause) {
          settleFailed = toAgMessageError(storeCause, 'INTERNAL');
          if (settleFailed.storage) this.markGroupBlocked(groupId, settleFailed);
          this.report(settleFailed);
        }
      }
      for (const { entry, env } of active) {
        if (definite && !settleFailed) {
          entry.reject(toAgMessageError(err, err.code, {
            clientMessageId: env.clientMessageId,
            groupId: env.groupId,
            conversationId: env.conversationId,
          }));
        } else {
          const msg = settleFailed
            ? `${err.message}; local settle failed: ${settleFailed.message}`
            : err.message;
          entry.reject(this.unknownPublish(env, msg));
        }
      }
    }
  }

  private async runPublishStream(
    groupId: string,
    streamId: string,
    phase: StreamPhase,
    data: JSONValue,
    dataHash: string,
    dataBytes: number,
    clientMessageId: string,
  ): Promise<PublishReceipt> {
    let envelope: OutboundEnvelope;
    try {
      const existing = await this.store.loadOutbound(clientMessageId);
      if (existing) {
        // A retry must repeat the frozen metadata/data verbatim; anything else
        // under the same clientMessageId is a conflict, never a new packet.
        if (existing.deliveryClass !== 'transient'
          || existing.groupId !== groupId
          || existing.dataHash !== dataHash
          || existing.stream === undefined
          || existing.stream.id !== streamId
          || existing.stream.phase !== phase) {
          throw agMessageError('MESSAGE_CONFLICT', 'clientMessageId was already used with different content', {
            clientMessageId,
            groupId: existing.groupId || groupId,
          });
        }
        envelope = existing;
        if (envelope.persisted || envelope.accepted) {
          // Recover a settlement that previously failed storage, then report
          // the already-known outcome; nothing is re-sent on the wire.
          // `phase` already equals the frozen metadata (checked above).
          await this.settleStreamState(envelope, phase === 'end' ? 'closed' : null);
          return receiptFromEnvelope(envelope);
        }
      } else {
        if (!this.store.beginStreamPacket) {
          throw agMessageError('INTERNAL', 'the configured store cannot persist stream send state');
        }
        const issuedAtMs = this.serverNow();
        const baseEnvelope: OutboundEnvelope = {
          clientMessageId,
          groupId,
          conversationId: '',
          deliveryClass: 'transient',
          data,
          dataHash,
          createdAtMs: this.wallNow(),
          serverMessageId: '',
          seq: null,
          persisted: false,
          accepted: false,
          state: '',
        };
        const allocated = await this.store.beginStreamPacket({
          groupId,
          streamId,
          phase,
          issuedAtMs,
          nowMs: this.wallNow(),
          dataBytes,
          envelope: baseEnvelope,
        });
        envelope = { ...baseEnvelope, stream: { id: streamId, phase, seq: allocated.lastSeq, issuedAtMs } };
      }
    } catch (cause) {
      const error = cause instanceof AgMessageError
        ? cause
        : toAgMessageError(cause, 'INTERNAL', { clientMessageId, groupId });
      if (error.storage) {
        this.markGroupBlocked(groupId, error);
      }
      throw error;
    }

    if (!this.isGroupUsable()) {
      throw this.unknownStreamPublish(envelope, 'the group message link is not connected');
    }
    const frameId = this.newId();
    let reply: AgMessageFrame;
    try {
      reply = await this.exchange('publish', publishFrame({
        frameId,
        groupId,
        clientMessageId,
        deliveryClass: 'transient',
        data,
        stream: envelope.stream,
      }), { groupId, clientMessageId });
    } catch (cause) {
      const error = toAgMessageError(cause, 'INTERNAL');
      if (error.storage) {
        this.markGroupBlocked(groupId, error);
        throw error;
      }
      if (error.code === 'OVERLOADED') {
        // 过载只拒绝本次尝试；保留原包及未决序号，禁止后续包越过它。
        // 即使ID由SDK生成，也向调用方返回稳定重试信息，不把整条流标为broken。
        await this.saveEnvelopeState(envelope, 'failed');
        throw toAgMessageError(error, 'OVERLOADED', {
          clientMessageId: envelope.clientMessageId,
          groupId: envelope.groupId,
          conversationId: envelope.conversationId,
          retryable: true,
          retry: {
            clientMessageId: envelope.clientMessageId,
            groupId: envelope.groupId,
            conversationId: envelope.conversationId,
            deliveryClass: envelope.deliveryClass,
            dataHash: envelope.dataHash,
          },
        });
      }
      if (isDefinitePublishFailure(error.code)) {
        envelope.state = 'failed';
        await this.saveEnvelope(envelope);
        await this.settleStreamState(envelope, 'broken');
        throw error;
      }
      // Timeouts, disconnects and server-unknown outcomes are never definite failures.
      throw this.unknownStreamPublish(envelope, error.message);
    }
    const result = reply as PublishResultFrame;
    if (result.clientMessageId !== clientMessageId) {
      throw this.unknownStreamPublish(envelope, 'publish_result clientMessageId mismatch');
    }
    if (result.deliveryClass !== 'transient') {
      throw this.unknownStreamPublish(envelope, 'publish_result deliveryClass mismatch');
    }
    if (result.groupId !== undefined && result.groupId !== groupId) {
      throw this.unknownStreamPublish(envelope, 'publish_result groupId mismatch');
    }
    const frozen = envelope.stream;
    if (frozen !== undefined && result.stream !== undefined
      && (result.stream.id !== frozen.id || result.stream.phase !== frozen.phase
        || result.stream.seq !== frozen.seq || result.stream.issuedAtMs !== frozen.issuedAtMs)) {
      throw this.unknownStreamPublish(envelope, 'publish_result stream metadata mismatch');
    }
    if (result.state !== 'accepted') {
      throw this.unknownStreamPublish(envelope, 'stream publish_result did not confirm Kafka acceptance');
    }
    envelope.serverMessageId = result.serverMessageId;
    envelope.accepted = true;
    envelope.state = 'accepted';
    await this.saveEnvelope(envelope);
    await this.settleStreamState(envelope, phase === 'end' ? 'closed' : null);
    return {
      groupId,
      conversationId: '',
      clientMessageId,
      serverMessageId: result.serverMessageId,
      deliveryClass: 'transient',
      seq: null,
      persisted: false,
      state: envelope.state as PublishState,
    };
  }

  /**
   * Clears the unresolved marker of the packet that produced this envelope and
   * optionally finalizes the stream (`closed` after end, `broken` after a
   * definitive failure). Storage failures are reported, never fabricated away.
   */
  private async settleStreamState(envelope: OutboundEnvelope, status: 'closed' | 'broken' | null): Promise<void> {
    const meta = envelope.stream;
    if (!meta || !this.store.loadStreamSend || !this.store.settleStreamPacket) return;
    try {
      const state = await this.store.loadStreamSend(envelope.groupId, meta.id);
      if (!state) return;
      const prevIds = state.unresolvedClientMessageIds
        ?? (state.unresolvedClientMessageId ? [state.unresolvedClientMessageId] : []);
      if (!prevIds.includes(envelope.clientMessageId)) return;
      const remaining = prevIds.filter((id) => id !== envelope.clientMessageId);
      const settled: StreamSendState = {
        ...state,
        unresolvedClientMessageId: remaining[0] ?? null,
        unresolvedClientMessageIds: remaining.length > 0 ? remaining : undefined,
        updatedAtMs: this.wallNow(),
      };
      if (status !== null) settled.status = status;
      await this.store.settleStreamPacket(settled, envelope);
    } catch (cause) {
      this.report(storageError(cause, `settling the stream send state for ${meta.id} failed`));
    }
  }

  private unknownStreamPublish(envelope: OutboundEnvelope, reason: string): AgMessageError {
    envelope.state = 'unknown';
    void this.saveEnvelope(envelope);
    const retry: PublishRetryHandle = {
      clientMessageId: envelope.clientMessageId,
      groupId: envelope.groupId,
      conversationId: envelope.conversationId,
      deliveryClass: envelope.deliveryClass,
      dataHash: envelope.dataHash,
    };
    return agMessageError('PERSISTENCE_UNKNOWN', `stream publish outcome is unknown: ${reason}`, {
      // 原信封已冻结；允许同ID重试，不在这里新建重试循环。
      retryable: true,
      clientMessageId: envelope.clientMessageId,
      groupId: envelope.groupId,
      retry,
    });
  }

  private requireStreamQuery(query: unknown): { groupId: string; senderUserId: string; streamId: string } {
    if (query === null || typeof query !== 'object') {
      throw agMessageError('INVALID_ARGUMENT', 'a stream query object is required');
    }
    const source = query as { groupId?: unknown; senderUserId?: unknown; streamId?: unknown };
    const groupId = typeof source.groupId === 'string' ? source.groupId : '';
    if (!isVirtualGroupId(groupId)) {
      throw agMessageError('INVALID_ARGUMENT', `groupId must have the ${GROUP_ID_PREFIX} prefix`);
    }
    const senderUserId = typeof source.senderUserId === 'string' ? source.senderUserId : '';
    if (senderUserId === '' || senderUserId.length > 128) {
      throw agMessageError('INVALID_ARGUMENT', 'senderUserId is required');
    }
    const streamId = typeof source.streamId === 'string' ? source.streamId : '';
    assertStreamId(streamId);
    return { groupId, senderUserId, streamId };
  }

  /** Read-only stream directory of one virtual group (replay_v1). */
  async streamList(query: StreamListQuery): Promise<StreamListResult> {
    this.requireStreaming();
    if (query === null || typeof query !== 'object') {
      throw agMessageError('INVALID_ARGUMENT', 'streamList requires a query object');
    }
    const groupId = typeof query.groupId === 'string' ? query.groupId : '';
    if (!isVirtualGroupId(groupId)) {
      throw agMessageError('INVALID_ARGUMENT', `groupId must have the ${GROUP_ID_PREFIX} prefix`);
    }
    const request: { [key: string]: JSONValue } = { groupId };
    if (query.limit !== undefined) {
      if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > STREAM_DEFAULTS.historyMaxRecords) {
        throw agMessageError('INVALID_ARGUMENT', `limit must be within [1,${STREAM_DEFAULTS.historyMaxRecords}]`);
      }
      request.limit = query.limit;
    }
    if (query.cursor !== undefined) {
      if (typeof query.cursor !== 'string' || query.cursor.length > 512) {
        throw agMessageError('INVALID_ARGUMENT', 'cursor must be a string of at most 512 characters');
      }
      request.cursor = query.cursor;
    }
    const reply = await this.exchange('call', callFrame({
      frameId: this.newId(),
      operation: 'stream_list',
      request,
    }), { groupId });
    const result = parseStreamListResult((reply as CallResultFrame).result, { groupId });
    for (const state of result.streams) this.streamReceive.observeKnown(state);
    return result;
  }

  /** Read-only state of one sender's stream (replay_v1). */
  async streamState(query: StreamStateQuery): Promise<StreamState> {
    this.requireStreaming();
    const { groupId, senderUserId, streamId } = this.requireStreamQuery(query);
    const reply = await this.exchange('call', callFrame({
      frameId: this.newId(),
      operation: 'stream_state',
      request: { groupId, senderUserId, streamId },
    }), { groupId });
    const state = parseStreamState((reply as CallResultFrame).result, { groupId, senderUserId, streamId });
    this.streamReceive.observe(state);
    return state;
  }

  /** Read-only bounded replay of one sender's stream (replay_v1). */
  async streamHistory(query: StreamHistoryQuery): Promise<StreamHistoryPage> {
    this.requireStreaming();
    const { groupId, senderUserId, streamId } = this.requireStreamQuery(query);
    const afterSeq = query.afterSeq ?? ZERO_SEQ;
    if (typeof afterSeq !== 'string' || !/^[0-9]{1,16}$/.test(afterSeq) || BigInt(afterSeq) > 9007199254740991n) {
      throw agMessageError('INVALID_ARGUMENT', 'afterSeq must be a decimal string');
    }
    let maxRecords = query.maxRecords ?? STREAM_DEFAULTS.historyDefaultLimit;
    if (!Number.isInteger(maxRecords) || maxRecords < 1) {
      throw agMessageError('INVALID_ARGUMENT', 'maxRecords must be a positive integer');
    }
    if (maxRecords > STREAM_DEFAULTS.historyMaxRecords) maxRecords = STREAM_DEFAULTS.historyMaxRecords;
    const page = await this.fetchStreamHistory({ groupId, senderUserId, streamId, afterSeq, maxRecords });
    this.streamReceive.observe(page.state);
    return page;
  }

  /** Internal replay port used by the receive pipeline; same read-only call, no client-level gate. */
  private async fetchStreamHistory(query: {
    groupId: string;
    senderUserId: string;
    streamId: string;
    afterSeq: string;
    maxRecords: number;
  }): Promise<StreamHistoryPage> {
    const reply = await this.exchange('call', callFrame({
      frameId: this.newId(),
      operation: 'stream_history',
      request: {
        groupId: query.groupId,
        senderUserId: query.senderUserId,
        streamId: query.streamId,
        afterSeq: query.afterSeq,
        maxRecords: query.maxRecords,
      },
    }), { groupId: query.groupId });
    return parseStreamHistoryResult((reply as CallResultFrame).result, query);
  }

  /* ---------------------------------------------------------------------- */
  /* History                                                                 */
  /* ---------------------------------------------------------------------- */

  /** Exactly one IM page, read-only. Used by independent full-history readers with their own bounded snapshot loop. */
  async readHistoryPage(query:HistoryQuery):Promise<HistoryPage>{
    if(!query||typeof query!=='object'||typeof query.groupId!=='string'||!isVirtualGroupId(query.groupId)||
      query.afterSeq!==undefined&&!/^[0-9]{1,20}$/.test(query.afterSeq)||query.limit!==undefined&&(!Number.isInteger(query.limit)||query.limit<1||query.limit>AGMSG_DEFAULTS.historyPageMaxLimit))
      throw agMessageError('INVALID_ARGUMENT','Invalid history page query');
    if(!this.isGroupUsable())throw linkOfflineError({groupId:query.groupId});
    const reply=await this.exchange('history_get',historyGetFrame(this.newId(),query.groupId,query.afterSeq??ZERO_SEQ,query.limit??AGMSG_DEFAULTS.historyPageDefaultLimit),{groupId:query.groupId}) as HistoryPageFrame;
    if(reply.groupId!==query.groupId)throw agMessageError('CONFLICT','history_page groupId mismatch',{groupId:query.groupId});
    return {groupId:reply.groupId,records:reply.records.map(record=>({seq:record.seq,messageId:record.messageId,clientMessageId:record.clientMessageId??'',senderUserId:record.senderUserId,data:record.data})),snapshotMaxSeq:reply.snapshotMaxSeq,nextAfterSeq:reply.nextAfterSeq,more:reply.more};
  }

  async getHistory(query: HistoryQuery): Promise<HistoryPage> {
    if (query === null || typeof query !== 'object') {
      throw agMessageError('INVALID_ARGUMENT', 'getHistory requires a query object');
    }
    const groupId = query.groupId;
    if (typeof groupId !== 'string' || !isVirtualGroupId(groupId)) {
      throw agMessageError('INVALID_ARGUMENT', 'groupId must have the agv_ prefix');
    }
    const afterSeq = query.afterSeq ?? ZERO_SEQ;
    if (!/^[0-9]{1,20}$/.test(afterSeq)) {
      throw agMessageError('INVALID_ARGUMENT', 'afterSeq must be a decimal string');
    }
    let limit = query.limit ?? AGMSG_DEFAULTS.historyPageDefaultLimit;
    if (!Number.isInteger(limit) || limit < 1) {
      throw agMessageError('INVALID_ARGUMENT', 'limit must be a positive integer');
    }
    if (limit > AGMSG_DEFAULTS.historyPageMaxLimit) limit = AGMSG_DEFAULTS.historyPageMaxLimit;
    if (!this.isGroupUsable()) throw linkOfflineError({ groupId });

    const records: HistoryRecord[] = [];
    let cursor = afterSeq;
    let snapshotMaxSeq = ZERO_SEQ;
    let nextAfterSeq = afterSeq;
    let more = false;
    for (let page = 0; page < MAX_HISTORY_PAGES && records.length < limit; page += 1) {
      const pageSize = Math.min(limit - records.length, AGMSG_DEFAULTS.historyPageDefaultLimit);
      const reply = await this.exchange('history_get', historyGetFrame(this.newId(), groupId, cursor, pageSize), { groupId });
      const frame = reply as HistoryPageFrame;
      if (frame.groupId !== groupId) {
        throw agMessageError('CONFLICT', 'history_page groupId mismatch', { groupId });
      }
      for (const record of frame.records) {
        if (records.length >= limit) break;
        records.push({
          seq: record.seq,
          messageId: record.messageId,
          clientMessageId: record.clientMessageId ?? '',
          senderUserId: record.senderUserId,
          data: record.data,
        });
      }
      snapshotMaxSeq = frame.snapshotMaxSeq;
      nextAfterSeq = frame.nextAfterSeq;
      more = frame.more;
      if (!frame.more || compareSeq(frame.nextAfterSeq, cursor) <= 0) break;
      cursor = frame.nextAfterSeq;
    }
    return { groupId, records, snapshotMaxSeq, nextAfterSeq, more };
  }

  /* ---------------------------------------------------------------------- */
  /* Group projection queries                                                */
  /* ---------------------------------------------------------------------- */

  /** Visible groups. A failed live refresh falls back to the persisted list. */
  async listGroups(options: { refresh?: boolean } = {}): Promise<VisibleGroup[]> {
    if (options.refresh !== false && this.isGroupUsable()) {
      try {
        await this.refreshVisibleGroups();
      } catch (cause) {
        this.report(toAgMessageError(cause, 'INTERNAL', { message: 'listGroups refresh failed; returning local state' }));
      }
    }
    const records = await this.store.loadVisibleGroups();
    return records
      .filter((record) => record.status !== 'closing' && record.status !== 'closed')
      .map((record) => ({
        groupId: record.groupId,
        conversationId: record.conversationId,
        conversationIdIm: record.conversationIdIm,
        status: record.status,
        memberRevision: record.memberRevision,
        membershipGeneration: record.membershipGeneration,
        joinedAfterSeq: record.joinedAfterSeq,
        persistedSeq: record.persistedSeq,
        groupName: record.groupName,
        faceURL: record.faceURL,
    createdAtMs: record.createdAtMs, lastMessageAtMs: record.lastMessageAtMs, activityAtMs: record.activityAtMs,
        localState: this.blockedGroups.has(record.groupId) ? 'store_blocked' : 'ok',
      }));
  }

  /** OWNER-authorized CID-first locator; the optional controller is a tie-breaker only. */
  async resolveConversationGroup(conversationId:string,controllerUserId?:string):Promise<VisibleGroup>{
    await this.waitForGroupDirectory();
    if(typeof conversationId!=='string'||!conversationId||conversationId.length>256||controllerUserId!==undefined&&(typeof controllerUserId!=='string'||!controllerUserId||controllerUserId.length>256))
      throw agMessageError('INVALID_ARGUMENT','Invalid conversation locator');
    const generation=this.directoryGeneration;
    const reply=await this.directoryRequests.run(generation,false,()=>{
      this.assertDirectoryContext(generation);
      return this.exchange('call',callFrame({frameId:this.newId(),operation:'resolve_virtual_group_v1',request:{conversationId,...(controllerUserId?{controllerUserId}:{})}}));
    });
    this.assertDirectoryContext(generation);
    const groups=this.parseDirectoryGroups([(reply as CallResultFrame).result]);
    if(groups.length!==1||groups[0].conversationId!==conversationId||groups[0].status!=='ready')throw agMessageError('CONFLICT','Invalid conversation locator response');
    await this.cacheDirectoryRecords(groups);this.assertDirectoryContext(generation);
    return toVisibleGroup(groups[0]);
  }

  /** One bounded owner-scoped presence batch, independent from AG Runtime sessions. */
  async relayGetPresence(userIds:string[],callOptions:RelayCallOptions={}){
    return (await this.readyRelay(callOptions)).getPresence(userIds,callOptions);
  }

  /** Read recent activity without activating, storing or synchronizing any group. */
  async listRecentDirectory(limit: number): Promise<VisibleGroup[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw agMessageError('INVALID_ARGUMENT', 'Recent group limit must be within [1,100]');
    }
    await this.waitForGroupDirectory();
    const generation = this.directoryGeneration;
    return this.directoryRequests.run(generation, false, async () => {
      this.assertDirectoryContext(generation);
      const records = await this.loadRecentSelection(this.connectionGeneration, limit);
      this.assertDirectoryContext(generation);
      return records.map(toVisibleGroup);
    });
  }

  /** 远端目录一页；只发一次请求，空页+hasMore由业务决定是否继续。 */
  async listDirectoryPage(query: { cursor?: string; limit?: number; controllerUserId?: string; controllerClientInstanceId?: string; conversationId?: string } = {}): Promise<DirectoryPage> {
    const page = await this.fetchDirectoryPage(query);
    return { groups: page.groups.map(toVisibleGroup), nextCursor: page.nextCursor, hasMore: page.hasMore };
  }

  private async fetchDirectoryPage(query: { cursor?: string; limit?: number; controllerUserId?: string; controllerClientInstanceId?: string; conversationId?: string } = {}, background = false): Promise<{ groups: VisibleGroupRecord[]; nextCursor: string | null; hasMore: boolean }> {
    if (!this.isGroupUsable()) throw linkOfflineError();
    const generation = this.directoryGeneration;
    if (query === null || typeof query !== 'object') throw agMessageError('INVALID_ARGUMENT', 'listDirectoryPage requires a query object');
    const limit = query.limit ?? AGMSG_DEFAULTS.memberListDefaultLimit;
    if (!Number.isInteger(limit) || limit < 1 || limit > AGMSG_DEFAULTS.memberListMaxLimit)
      throw agMessageError('INVALID_ARGUMENT', `directory limit must be 1..${AGMSG_DEFAULTS.memberListMaxLimit}`);
    const request: { [key: string]: JSONValue } = { limit };
    for (const key of ['cursor', 'controllerUserId', 'controllerClientInstanceId', 'conversationId'] as const) {
      const value = query[key];
      if (value === undefined) continue;
      if (typeof value !== 'string' || value.length === 0 || value.length > 512)
        throw agMessageError('INVALID_ARGUMENT', `${key} must be a non-empty string`);
      request[key] = value;
    }
    if (query.conversationId !== undefined && query.controllerUserId === undefined)
      throw agMessageError('INVALID_ARGUMENT', 'conversationId requires a controllerUserId scope');
    const reply = await this.directoryExchange('list_virtual_groups_v1', request, background);
    this.assertDirectoryContext(generation);
    const result = (reply as CallResultFrame).result as { [key: string]: JSONValue };
    const groups = this.parseDirectoryGroups(result.groups);
    if (typeof result.more !== 'boolean' || typeof result.nextCursor !== 'string' || groups.length>limit
      || result.more && (!result.nextCursor || result.nextCursor===query.cursor)
      || groups.some(group=>query.controllerUserId!==undefined&&group.controllerUserId!==query.controllerUserId
        || query.conversationId!==undefined&&group.conversationId!==query.conversationId))
      throw agMessageError('CONFLICT', 'invalid directory page response');
    await this.cacheDirectoryRecords(groups);
    this.assertDirectoryContext(generation);
    const nextCursor = typeof result.nextCursor === 'string' && result.nextCursor !== '' ? result.nextCursor : null;
    return { groups, nextCursor, hasMore: result.more };
  }

  /** 对账/变化复核批量权威读；基础设施异常整体失败，不当作缺失。 */
  async getDirectoryGroups(groupIds: string[]): Promise<DirectoryBatchResult> {
    const result = await this.fetchDirectoryBatch(groupIds);
    return { groups: result.groups.map(toVisibleGroup), unavailable: result.unavailable };
  }

  private async fetchDirectoryBatch(groupIds: string[], background = false): Promise<{ groups: VisibleGroupRecord[]; unavailable: { groupId: string; code: string }[] }> {
    if (!this.isGroupUsable()) throw linkOfflineError();
    const generation=this.directoryGeneration;
    if (!Array.isArray(groupIds) || groupIds.length < 1 || groupIds.length > 50 || groupIds.some(id => typeof id !== 'string' || !isVirtualGroupId(id)))
      throw agMessageError('INVALID_ARGUMENT', 'groupIds must contain 1..50 virtual group ids');
    const reply = await this.directoryExchange('get_virtual_groups_v1', { groupIds }, background);
    this.assertDirectoryContext(generation);
    const result = (reply as CallResultFrame).result as { [key: string]: JSONValue };
    const groups = this.parseDirectoryGroups(result.groups);
    if (!Array.isArray(result.unavailable)) throw agMessageError('CONFLICT', 'invalid batch group response');
    const unavailable: { groupId: string; code: string }[] = [];
    for (const entry of result.unavailable) {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) throw agMessageError('CONFLICT', 'invalid batch group response');
      const raw = entry as { [key: string]: JSONValue };
      if (typeof raw.groupId !== 'string' || !isVirtualGroupId(raw.groupId) || typeof raw.code !== 'string' || !raw.code)
        throw agMessageError('CONFLICT', 'invalid batch group response');
      unavailable.push({ groupId: raw.groupId, code: raw.code });
    }
    const requested=new Set(groupIds),returned=[...groups.map(group=>group.groupId),...unavailable.map(item=>item.groupId)];
    if(requested.size!==groupIds.length||returned.length!==groupIds.length||new Set(returned).size!==returned.length||returned.some(id=>!requested.has(id)))
      throw agMessageError('CONFLICT','directory batch must cover each requested group exactly once');
    await this.cacheDirectoryRecords(groups);
    this.assertDirectoryContext(generation);
    return { groups, unavailable };
  }

  /** 增量变化一页；游标无效/epoch变化由 resetRequired 明确表达，不回退全量。 */
  async listDirectoryChanges(query: { cursor?: string; limit?: number } = {}): Promise<DirectoryChangesPage> {
    return this.fetchDirectoryChanges(query, false);
  }

  private async fetchDirectoryChanges(query: { cursor?: string; limit?: number } = {}, background = false): Promise<DirectoryChangesPage> {
    if (!this.isGroupUsable()) throw linkOfflineError();
    const generation=this.directoryGeneration;
    const limit = query.limit ?? AGMSG_DEFAULTS.memberListDefaultLimit;
    if (!Number.isInteger(limit) || limit < 1 || limit > AGMSG_DEFAULTS.memberListMaxLimit)
      throw agMessageError('INVALID_ARGUMENT', `change limit must be 1..${AGMSG_DEFAULTS.memberListMaxLimit}`);
    const request: { [key: string]: JSONValue } = { limit };
    if (query.cursor !== undefined) {
      if (typeof query.cursor !== 'string' || !query.cursor) throw agMessageError('INVALID_ARGUMENT', 'cursor must be a non-empty string');
      request.cursor = query.cursor;
    }
    const reply = await this.directoryExchange('list_group_changes_v1', request, background);
    this.assertDirectoryContext(generation);
    const result = (reply as CallResultFrame).result as { [key: string]: JSONValue };
    if (!Array.isArray(result.changes) || typeof result.more !== 'boolean' || typeof result.resetRequired !== 'boolean'
      || typeof result.nextCursor !== 'string' || !Number.isSafeInteger(result.serverTimeMs) || Number(result.serverTimeMs) < 0)
      throw agMessageError('CONFLICT', 'invalid directory change response');
    const changes: DirectoryChange[] = [];
    for (const entry of result.changes) {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) throw agMessageError('CONFLICT', 'invalid directory change');
      const raw = entry as { [key: string]: JSONValue };
      if (raw.t !== 'group_changed' || typeof raw.groupId !== 'string' || !isVirtualGroupId(raw.groupId)
        || !['joined', 'removed', 'closed'].includes(String(raw.event))
        || !Number.isSafeInteger(raw.membershipGeneration) || Number(raw.membershipGeneration) < 1
        || !Number.isSafeInteger(raw.memberRevision) || Number(raw.memberRevision) < 1
        || !Number.isSafeInteger(raw.joinedAtMs) || Number(raw.joinedAtMs) < 0)
        throw agMessageError('CONFLICT', 'invalid directory change');
      changes.push({ t: 'group_changed', groupId: raw.groupId, event: raw.event as DirectoryChange['event'],
        membershipGeneration: Number(raw.membershipGeneration), memberRevision: Number(raw.memberRevision), joinedAtMs: Number(raw.joinedAtMs) });
    }
    if (!result.nextCursor || changes.length>limit || result.more && result.nextCursor===query.cursor
      || result.resetRequired && (changes.length !== 0 || result.more)) throw agMessageError('CONFLICT', 'invalid directory change cursor or reset');
    return { changes, nextCursor: result.nextCursor, hasMore: result.more, resetRequired: result.resetRequired, serverTimeMs: Number(result.serverTimeMs) };
  }

  private parseDirectoryGroups(raw: JSONValue): VisibleGroupRecord[] {
    if (!Array.isArray(raw)) throw agMessageError('CONFLICT', 'directory response groups must be an array');
    const groups: VisibleGroupRecord[] = [];
    const seen=new Set<string>();
    for (const entry of raw) {
      const group = toVisibleGroupRecord(entry);
      if (!group || group.membershipGeneration<1 || !Number.isSafeInteger(group.membershipGeneration) || seen.has(group.groupId)) throw agMessageError('CONFLICT', 'invalid directory group projection');
      seen.add(group.groupId);
      if (group.status === 'closing' || group.status === 'closed') continue;
      groups.push(group);
    }
    return groups;
  }

  /**
   * 一页目录/批读的权威元数据落盘：先写群状态，再单次合并可见目录。
   * 只并入本页，不把本页替换成完整目录，也不清除其他已知群。
   */
  private async cacheDirectoryRecords(groups: VisibleGroupRecord[]): Promise<void> {
    const generation = this.directoryGeneration;
    this.assertDirectoryContext(generation);
    if (this.store.mergeDirectoryRecords) {
      const accepted = await this.store.mergeDirectoryRecords(groups);
      this.assertDirectoryContext(generation);
      for (const group of accepted) {
        this.membershipEpochs.set(group.groupId, Math.max(group.membershipGeneration, this.membershipEpochs.get(group.groupId) ?? 0));
        if(group.status==='ready')this.noLongerEntitled.delete(group.groupId);
      }
      return;
    }
    const accepted: VisibleGroupRecord[] = [];
    for (const group of groups) {
      try { await this.cacheGroupRecord(group); accepted.push(group); }
      catch (cause) {
        const code = (cause as { code?: string })?.code;
        // 页内旧代际不能阻断整页；记录冲突但仍返回权威结果。
        if (code === 'STALE_MEMBER_REVISION' || code === 'NOT_VIRTUAL_GROUP_MEMBER' || code === 'VIRTUAL_GROUP_CLOSED') this.report(toAgMessageError(cause, 'CONFLICT'));
        else throw cause;
      }
    }
    if (accepted.length === 0) return;
    const current = new Map((await this.store.loadVisibleGroups()).map(group => [group.groupId, group]));
    for (const group of accepted) {
      const old = current.get(group.groupId);
      if (!old || group.membershipGeneration >= old.membershipGeneration) current.set(group.groupId, group);
    }
    await this.store.saveVisibleGroups([...current.values()]);
  }

  /* ---------------------------------------------------------------------- */
  /* Incremental directory and low-frequency reconciliation                  */
  /* ---------------------------------------------------------------------- */

  /**
   * 目录后台任务：同一时刻只跑一个，每次最多推进一步（一页变化或一页对账），
   * 失败退避后重试；断线暂停但不丢持久游标，重连不重置对账到期时间。
   */
  private runDirectoryTask(): Promise<void> {
    // 同一WS的管理RPC仍有排队成本，首次热点Ready前不发后台目录请求。
    if (this.closed || this.directoryDisabled || !this.onDemand || !this.isGroupUsable() || this.groupState !== 'ready') return Promise.resolve();
    if (this.directoryTask) return this.directoryTask;
    if (this.wallNow() < this.directoryBackoffUntilMs) return Promise.resolve();
    const generation = this.directoryGeneration;
    const base = (async () => {
      this.assertDirectoryContext(generation);
      if (!this.directoryStateLoaded) await this.bootstrapDirectory(generation);
      else await this.runDirectoryStep(generation);
      this.assertDirectoryContext(generation);
      this.directoryFailures = 0;
      this.directoryBackoffUntilMs = 0;
    })().catch(error => this.directoryFailure(error, generation));
    let tracked: Promise<void>;
    tracked = base.finally(() => {
      if (this.directoryTask !== tracked) return;
      this.directoryTask = null;
      // 旧代际任务被放弃后，在新连接上补一次调度入口；不继承旧响应写入。
      if (!this.closed && this.directoryGeneration !== generation && this.isGroupUsable()) void this.runDirectoryTask();
    });
    this.directoryTask = tracked;
    return tracked;
  }

  /** 只后台查询限速；不把限速参数暴露为业务必须理解的协议。 */
  private directoryExchange(operation: 'list_virtual_groups_v1' | 'get_virtual_groups_v1' | 'list_group_changes_v1', request: { [key: string]: JSONValue }, background: boolean): Promise<AgMessageFrame> {
    const generation = this.directoryGeneration;
    const send = () => this.directoryRequests.run(generation,background,() => {
      this.assertDirectoryContext(generation);
      return this.exchange(background ? 'directory' : 'call', callFrame({ frameId: this.newId(), operation, request }));
    });
    if (!background) return send();
    const lane = this.directoryLane;
    if (!lane) return Promise.reject(new StaleDirectoryTaskError());
    return lane.run(send).catch(error => { this.assertDirectoryContext(generation); throw error; });
  }

  private assertDirectoryContext(generation: number): void {
    if (this.closed || generation !== this.directoryGeneration
      || !this.isGroupUsable() || this.boundUserId === null)
      throw new StaleDirectoryTaskError();
  }

  /**
   * 首次后台 bootstrap：恢复持久游标/待处理页；无游标时只建立 tail 起点，
   * 不枚举完整目录，也不等待热点消息 Ready。
   */
  private async bootstrapDirectory(generation: number): Promise<void> {
    await this.initialDirectoryRestore?.catch(()=>undefined);
    this.assertDirectoryContext(generation);
    const load = this.store.loadDirectorySyncState;
    const canPersist = typeof load === 'function' && typeof this.store.saveDirectorySyncState === 'function';
    const saved = canPersist ? await load.call(this.store) : null;
    this.assertDirectoryContext(generation);
    const state = this.normalizeDirectoryState(saved, this.wallNow());
    // 中断的扫描没有可靠的重启态 seen 集合，只能从头重扫；partial 永不作为基线。
    if (state.reconcileStartedAtMs > 0) {
      state.reconcileStartedAtMs = 0;
      state.reconcileCursor = '';
      this.directoryScanDone = false;
      this.directoryReconcileRevoked = [];
    }
    this.directoryState = state;
    this.directoryStateLoaded = true;
    if (!canPersist && !this.directoryPersistenceReported) {
      this.directoryPersistenceReported = true;
      this.report(agMessageError('INTERNAL', 'custom store cannot persist directory cursors; incremental recovery is limited to this process'));
    }
    await this.saveDirectoryState(state, generation);
    if (state.pending.length > 0) {
      await this.applyPendingDirectoryChanges(generation);
      await this.commitPendingCursor(state, generation);
    }
    await this.recoverPendingSync(state, generation);
    await this.prunePendingSync(state,generation);
    if (!state.changeCursor && !state.rebuildRequired) {
      // 无游标只取当前 tail（changes 必须为空），不复用旧全量列群游标。
      try {
        const page = await this.fetchDirectoryChanges({ limit: DIRECTORY_CHANGE_LIMIT }, true);
        this.assertDirectoryContext(generation);
        if (page.changes.length !== 0) throw agMessageError('CONFLICT', 'an initial directory cursor must not carry changes');
        state.changeCursor = page.nextCursor;
        if (page.resetRequired) state.resetPending = true;
        await this.saveDirectoryState(state, generation);
      } catch (error) {
        if (error instanceof StaleDirectoryTaskError) throw error;
        // Redis/游标不可用不能阻止低频元数据对账；保留重建标志并稍后重试游标。
        this.assertDirectoryContext(generation);
        state.rebuildRequired = true;
        this.directoryCursorRetryAtMs = this.wallNow() + this.directoryCursorRetryDelay();
        await this.saveDirectoryState(state, generation);
        this.report(toAgMessageError(error, 'INTERNAL', { message: 'directory change cursor is unavailable; metadata reconciliation continues' }));
      }
    }
  }

  private directoryCursorRetryDelay(): number {
    return Math.min(300_000, Math.max(30_000, Math.floor(this.options.directory.reconcileIntervalMs / 4)));
  }

  /** 首次启动的持久serverStart边界；进程内已有状态优先，避免重连扩大“新群”窗口。 */
  private async loadDirectoryServerStart(): Promise<number> {
    if (this.directoryState) {
      this.onDemand?.rememberRecovery([...this.directoryState.pendingSync,...this.directoryState.pending]);
      return this.directoryState.serverStartMs;
    }
    const load = this.store.loadDirectorySyncState;
    if (load) {
      const saved = await load.call(this.store);
      const value = (saved as { serverStartMs?: unknown } | null)?.serverStartMs;
      if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {this.directoryState=this.normalizeDirectoryState(saved,this.wallNow());this.onDemand?.rememberKnown(saved?.knownMemberships??{});this.onDemand?.rememberRecovery([...this.directoryState.pendingSync,...this.directoryState.pending]);return value;}
    }
    // 首次发现边界在热点开始前本地保存，防止另一标签页较晚的时间覆盖它。
    this.directoryState=this.normalizeDirectoryState(null,this.wallNow());
    this.onDemand?.rememberRecovery([]);
    if(this.store.saveDirectorySyncState){try{await this.store.saveDirectorySyncState(this.directoryState);}catch(error){this.report(toAgMessageError(error,'INTERNAL'));}}
    return this.groupWelcomeServerTimeMs;
  }

  /** 仅恢复已落盘的未完成任务，不扫描目录/读Redis，也不等待这些任务才让热点Ready。 */
  private restoreInitialDirectoryTasks(): void {
    const state=this.directoryState;if(!state?.pendingSync.length)return;
    const generation=this.directoryGeneration,previous=this.initialDirectoryRestore;
    const task=(async()=>{await previous?.catch(()=>undefined);this.assertDirectoryContext(generation);await this.recoverPendingSync(state,generation);})()
      .catch(error=>{if(!(error instanceof StaleDirectoryTaskError))this.report(toAgMessageError(error,'INTERNAL'));});
    this.initialDirectoryRestore=task;
    void task.finally(()=>{if(this.initialDirectoryRestore===task)this.initialDirectoryRestore=null;});
  }

  private async runDirectoryStep(generation: number): Promise<void> {
    const state = this.directoryState;
    if (!state) return;
    this.assertDirectoryContext(generation);
    if (state.pending.length > 0) await this.replayPendingChanges(generation);
    await this.prunePendingSync(state, generation);
    // 首群Ready不代表热点已补齐。全量目录让热点先完成；增量通知仍可发现新入群。
    const progress = this.onDemand!.progress();
    const hotComplete = progress.priorityCompleted >= progress.priorityTotal;
    if (state.reconcileStartedAtMs > 0) {
      if (!hotComplete) return;
      if (this.directoryScanDone) await this.continueDirectoryCatchup(generation);
      else await this.reconcileDirectoryPage(generation);
      return;
    }
    await this.enqueuePendingSync(state, generation);
    const now = this.wallNow();
    // Redis长期故障时仍按低频运行元数据对账；游标重试本身有独立节流。
    if (state.rebuildRequired && now >= this.directoryCursorRetryAtMs) {
      try {
        await this.bootstrapChangeCursor(state, generation);
      } catch (error) {
        if (error instanceof StaleDirectoryTaskError) throw error;
        this.assertDirectoryContext(generation);
        state.rebuildRequired = true;
        this.directoryCursorRetryAtMs = now + this.directoryCursorRetryDelay();
        this.report(toAgMessageError(error, 'INTERNAL', { message: 'directory change cursor is still unavailable' }));
      }
    }
    // RESET 未到退避截止时不重扫，也不继续消费增量；到点后与到期对账合并为一个任务。
    const resetDue = state.resetPending && now >= state.resetNotBeforeMs;
    const intervalDue = !state.resetPending
      && now - state.lastReconcileAtMs >= this.options.directory.reconcileIntervalMs + this.directoryStaggerMs;
    if (resetDue || intervalDue) {
      if (hotComplete) { await this.startDirectoryReconcile(generation); return; }
    }
    if (state.resetPending || state.rebuildRequired) return;
    await this.pullDirectoryChanges(generation);
  }

  private async bootstrapChangeCursor(state: DirectorySyncState, generation: number): Promise<void> {
    const continuityLost = state.rebuildRequired;
    const page = await this.fetchDirectoryChanges({ limit: DIRECTORY_CHANGE_LIMIT }, true);
    this.assertDirectoryContext(generation);
    if (page.changes.length !== 0) throw agMessageError('CONFLICT', 'an initial directory cursor must not carry changes');
    state.changeCursor = page.nextCursor;
    if (page.resetRequired || continuityLost) state.resetPending = true;
    state.rebuildRequired = false;
    this.directoryCursorRetryAtMs = 0;
    await this.saveDirectoryState(state, generation);
  }

  private async startDirectoryReconcile(generation: number): Promise<void> {
    const state = this.directoryState!;
    this.assertDirectoryContext(generation);
    this.directorySeen.clear();
    this.directoryScanDone = false;
    this.directoryReconcileRevoked = [];
    state.reconcileStartedAtMs = this.wallNow();
    state.reconcileCursor = '';
    state.resetPending = false;
    await this.saveDirectoryState(state, generation);
    await this.reconcileDirectoryPage(generation);
  }

  /** 低频全量对账按独立游标分页，无固定总页数上限；每 tick 只推进一页让行。 */
  private async reconcileDirectoryPage(generation: number): Promise<void> {
    const state = this.directoryState!;
    this.assertDirectoryContext(generation);
    if (this.directoryScanDone) { await this.continueDirectoryCatchup(generation); return; }
    const previous = state.reconcileCursor;
    let page: { groups: VisibleGroupRecord[]; nextCursor: string | null; hasMore: boolean };
    try {
      page = await this.fetchDirectoryPage({ cursor: previous || undefined, limit: DIRECTORY_PAGE_LIMIT }, true);
    } catch (error) {
      if (!this.isGroupUsable()) return;
      this.assertDirectoryContext(generation);
      // 目录游标过期/条件变化无法续跑时，本轮从头重扫；不提交部分结果。
      if ((error as { code?: string })?.code === 'CONFLICT') {
        state.reconcileStartedAtMs = 0;
        state.reconcileCursor = '';
        this.directoryScanDone = false;
        await this.saveDirectoryState(state, generation);
      }
      throw error;
    }
    this.assertDirectoryContext(generation);
    for (const group of page.groups) this.directorySeen.add(group.groupId);
    const next = page.hasMore ? page.nextCursor ?? '' : '';
    if (page.hasMore && (!next || next === previous))
      throw agMessageError('CONFLICT', 'directory reconcile cursor did not advance');
    state.reconcileCursor = next;
    await this.saveDirectoryState(state, generation);
    if (page.hasMore) return;
    await this.finishDirectoryReconcile(generation);
  }

  /**
   * 扫描结束后：先对已知但未出现的群做 batch 权威确认（只有明确不可见/关闭
   * 才撤销），再补消费扫描期间的变化，最后一次性提交完整基线与完成时间。
   */
  private async finishDirectoryReconcile(generation: number): Promise<void> {
    const state = this.directoryState!;
    this.assertDirectoryContext(generation);
    const visible = await this.store.loadVisibleGroups();
    this.assertDirectoryContext(generation);
    const baseline = await (this.store.loadDirectoryBaseline?.() ?? Promise.resolve(null));
    this.assertDirectoryContext(generation);
    const known = new Set<string>();
    for (const group of visible) known.add(group.groupId);
    for (const group of baseline ?? []) known.add(group.groupId);
    // 已登记任务即使在可见缓存/基线中缺失，也必须被本轮权威扫描覆盖或明确撤销。
    for (const entry of state.pendingSync) known.add(entry.groupId);
    const missing = [...known].filter(id => !this.directorySeen.has(id));
    const revoked: string[] = [];
    for (let offset = 0; offset < missing.length; offset += 50) {
      const batch = await this.fetchDirectoryBatch(missing.slice(offset, offset + 50), true);
      this.assertDirectoryContext(generation);
      for (const group of batch.groups) this.directorySeen.add(group.groupId);
      for (const item of batch.unavailable) {
        if (!DIRECTORY_REVOKE_CODES.has(item.code))
          throw agMessageError('CONFLICT', 'directory batch verification is inconclusive');
        revoked.push(item.groupId);
      }
    }
    this.directoryReconcileRevoked = revoked;
    this.directoryScanDone = true;
    await this.continueDirectoryCatchup(generation);
  }

  /**
   * 扫描完成后从 C0 衔接增量。达到单时间片页数仍有更多变化时停留在本阶段，
   * 下个时间片继续；只有真正追平才允许提交完整基线与完成时间。
   */
  private async continueDirectoryCatchup(generation: number): Promise<void> {
    const state = this.directoryState!;
    this.assertDirectoryContext(generation);
    // Redis旁路不可用不阻断已完成的OTS元数据扫描；连续性仍标记待重建。
    if (state.rebuildRequired) { await this.completeDirectoryReconcile(generation); return; }
    let remaining = false;
    for (let page = 0; page < DIRECTORY_POST_SCAN_PAGES; page += 1) {
      let outcome: { hasMore: boolean; reset: boolean };
      try { outcome = await this.pullDirectoryChanges(generation); }
      catch (error) {
        this.assertDirectoryContext(generation);
        if ((error as {code?:string})?.code !== 'INTERNAL') throw error;
        state.rebuildRequired = true;
        this.directoryCursorRetryAtMs = this.wallNow() + this.directoryCursorRetryDelay();
        await this.saveDirectoryState(state, generation);
        this.report(toAgMessageError(error,'INTERNAL'));
        await this.completeDirectoryReconcile(generation);
        return;
      }
      this.assertDirectoryContext(generation);
      if (outcome.reset) {
        // 扫描期间 epoch 再次变化：不提交“已完整恢复”，退避后重扫。
        this.directoryScanDone = false;
        this.directoryReconcileRevoked = [];
        state.reconcileStartedAtMs = 0;
        state.reconcileCursor = '';
        this.scheduleResetBackoff(state);
        await this.saveDirectoryState(state, generation);
        return;
      }
      remaining = outcome.hasMore;
      if (!remaining) break;
    }
    if (remaining) return;
    await this.completeDirectoryReconcile(generation);
  }

  private async completeDirectoryReconcile(generation: number): Promise<void> {
    const state = this.directoryState!;
    this.assertDirectoryContext(generation);
    // 撤销前对缺失群再做一次权威复核；扫描/衔接期间重新加入的代际不得被旧快照清掉。
    const revoked: string[] = [];
    const checked = [...new Set(this.directoryReconcileRevoked)];
    const revokeVersions=new Map((await this.store.loadVisibleGroups()).map(group=>[group.groupId,group.membershipGeneration]));
    this.assertDirectoryContext(generation);
    for(const id of checked)revokeVersions.set(id,Math.max(revokeVersions.get(id)??0,this.membershipEpochs.get(id)??0,this.onDemand?.get(id)?.membershipGeneration??0));
    for (let offset = 0; offset < checked.length; offset += 50) {
      const batch = await this.fetchDirectoryBatch(checked.slice(offset, offset + 50), true);
      this.assertDirectoryContext(generation);
      for (const group of batch.groups) this.directorySeen.add(group.groupId);
      for (const item of batch.unavailable) {
        if (!DIRECTORY_REVOKE_CODES.has(item.code))
          throw agMessageError('CONFLICT', 'directory revoke verification is inconclusive');
        revoked.push(item.groupId);
      }
    }
    const latest = await this.store.loadVisibleGroups();
    this.assertDirectoryContext(generation);
    const baseline = await (this.store.loadDirectoryBaseline?.() ?? Promise.resolve(null));
    this.assertDirectoryContext(generation);
    await this.registerSnapshotSync(state, latest, baseline, generation);
    const revokedIds = new Set(revoked.filter(id=>(this.membershipEpochs.get(id)??0)<=(revokeVersions.get(id)??0)));
    if (revokedIds.size > 0) {
      const keep = state.pendingSync.filter(entry => !revokedIds.has(entry.groupId));
      if (keep.length !== state.pendingSync.length) {
        state.pendingSync = keep;
        await this.saveDirectoryState(state, generation);
      }
    }
    const complete = latest.filter(group => !revokedIds.has(group.groupId));
    await this.onDemand?.completeReconcile(complete, [...revokedIds], revokeVersions);
    this.assertDirectoryContext(generation);
    state.reconcileStartedAtMs = 0;
    state.reconcileCursor = '';
    state.lastReconcileAtMs = this.wallNow();
    state.resetAttempts = 0;
    state.resetNotBeforeMs = 0;
    this.directoryScanDone = false;
    this.directoryReconcileRevoked = [];
    await this.saveDirectoryState(state, generation);
    this.directorySeen.clear();
  }

  /** 拉取一页变化；pending 页先落盘（WAL），处理后与目标游标一次性提交。 */
  private async pullDirectoryChanges(generation: number): Promise<{ hasMore: boolean; reset: boolean }> {
    const state = this.directoryState!;
    this.assertDirectoryContext(generation);
    if (!this.isGroupUsable()) throw linkOfflineError();
    if (state.pending.length > 0) await this.replayPendingChanges(generation);
    const page = await this.fetchDirectoryChanges({ cursor: state.changeCursor || undefined, limit: DIRECTORY_CHANGE_LIMIT }, true);
    this.assertDirectoryContext(generation);
    if (page.resetRequired) {
      state.changeCursor = page.nextCursor;
      state.resetPending = true;
      await this.saveDirectoryState(state, generation);
      return { hasMore: false, reset: true };
    }
    const merged = new Map<string, DirectoryChange>();
    for (const change of page.changes) mergeDirectoryChange(merged, change);
    if (merged.size === 0) {
      state.changeCursor = page.nextCursor;
      await this.saveDirectoryState(state, generation);
      return { hasMore: page.hasMore, reset: false };
    }
    state.pending = [...merged.values()];
    state.pendingCursor = page.nextCursor;
    // WAL：先持久化待处理页，任何崩溃后重放同一页都不会跳过变化。
    await this.saveDirectoryState(state, generation);
    await this.applyPendingDirectoryChanges(generation);
    await this.commitPendingCursor(state, generation);
    return { hasMore: page.hasMore, reset: false };
  }

  private async replayPendingChanges(generation: number): Promise<void> {
    const state = this.directoryState!;
    await this.applyPendingDirectoryChanges(generation);
    await this.commitPendingCursor(state, generation);
  }

  private async commitPendingCursor(state: DirectorySyncState, generation: number): Promise<void> {
    this.assertDirectoryContext(generation);
    if (state.pending.length === 0) return;
    if (state.pendingCursor) state.changeCursor = state.pendingCursor;
    state.pending = [];
    state.pendingCursor = '';
    await this.saveDirectoryState(state, generation);
  }

  /**
   * 待处理页的批量权威复核：先批读群与成员，再合并/撤销，最后才允许推进游标。
   * at-least-once：崩溃后重放同一页不会降级更新代际，也不会重复登记任务。
   */
  private async applyPendingDirectoryChanges(generation: number): Promise<void> {
    const state = this.directoryState;
    if (!state || state.pending.length === 0) return;
    this.assertDirectoryContext(generation);
    if (!this.isGroupUsable()) throw linkOfflineError();
    const events = new Map<string, DirectoryChange>();
    for (const change of state.pending) mergeDirectoryChange(events, change);
    const expected = new Map([...events.values()].map(change => [change.groupId, change.membershipGeneration]));
    const records = new Map<string, VisibleGroupRecord>();
    const unavailable = new Map<string, string>();
    const ids = [...events.keys()];
    for (let offset = 0; offset < ids.length; offset += 50) {
      const batch = await this.fetchDirectoryBatch(ids.slice(offset, offset + 50), true);
      this.assertDirectoryContext(generation);
      for (const group of batch.groups) records.set(group.groupId, group);
      for (const item of batch.unavailable) unavailable.set(item.groupId, item.code);
    }
    const revoked: string[] = [];
    for (const [groupId, event] of events) {
      const record = records.get(groupId);
      const code = unavailable.get(groupId);
      if (record) {
        // 权威记录落后于事件代际时停止推进，等待下一轮权威读，避免旧代际覆盖。
        if (record.membershipGeneration < event.membershipGeneration)
          throw agMessageError('CONFLICT', 'authoritative directory generation lags the membership change');
        continue;
      }
      if (code === undefined) throw agMessageError('CONFLICT', 'directory batch response omitted a requested group');
      if (!DIRECTORY_REVOKE_CODES.has(code))
        throw agMessageError('CONFLICT', 'directory batch verification is inconclusive');
      if((this.membershipEpochs.get(groupId)??0)>event.membershipGeneration)continue;
      revoked.push(groupId);
    }
    const revokedIds = new Set(revoked);
    // 只有越过持久serverStart边界的新joined才激活；延迟旧通知不能拉起历史群。
    const activate = new Set<string>();
    for (const [groupId, event] of events) {
      if (event.event !== 'joined') continue;
      const record = records.get(groupId);
      if (!record) continue;
      if (!this.onDemand?.shouldActivate(record)) continue;
      activate.add(groupId);
    }
    // 目录页及其重放属于后台；实时group_changed独立走OnDemand.changed，仍保留前台名额。
    // 先把“已确认待同步/已撤销”可靠落盘，再激活内存任务；崩溃后由pendingSync恢复。
    await this.updatePendingRegistry(state, [...records.values()].filter(record => activate.has(record.groupId)), revokedIds, expected, generation);
    await this.onDemand?.applyDirectory(
      [...records.values()].filter(group => !revokedIds.has(group.groupId)), revoked, expected, activate, 'background');
    this.assertDirectoryContext(generation);
  }

  /**
   * pendingSync 是跨重启的可靠任务登记：先落盘再enqueue，群Ready或权威撤销后才清除。
   * 同一群只保留更高代际；更旧的事件不能降级已登记任务。
   */
  private async updatePendingRegistry(
    state: DirectorySyncState,
    records: VisibleGroupRecord[],
    revoked: Set<string>,
    expected: Map<string, number> | undefined,
    generation: number,
    joinedAt?: Map<string, number>,
  ): Promise<void> {
    const byId = new Map(state.pendingSync.map(entry => [entry.groupId, entry]));
    let changed = false;
    for (const groupId of revoked) {
      if(expected?.has(groupId)&&(byId.get(groupId)?.membershipGeneration??0)>expected.get(groupId)!)continue;
      if (byId.delete(groupId)) changed = true;
    }
    for (const group of records) {
      if (revoked.has(group.groupId)) continue;
      const min = expected?.get(group.groupId);
      const entry: DirectoryPendingSync = {
        groupId: group.groupId,
        membershipGeneration: group.membershipGeneration,
        joinedAtMs: group.joinedAtMs ?? joinedAt?.get(group.groupId) ?? 0,
      };
      // 事件声明的代际更高而权威记录更旧：不登记，等下一轮权威复核。
      if (min !== undefined && entry.membershipGeneration < min) continue;
      const old = byId.get(entry.groupId);
      if (!old || entry.membershipGeneration > old.membershipGeneration) {
        byId.set(entry.groupId, entry);
        changed = true;
      }
    }
    // 上次落盘失败可能已修改内存对象；重试时即使内容相同也要先确认持久化再激活。
    if (!changed) { if(records.length>0||revoked.size>0)await this.saveDirectoryState(state,generation); return; }
    state.pendingSync = [...byId.values()];
    await this.saveDirectoryState(state, generation);
  }

  /** 群已完整Ready或权威撤销后清除登记；其余任务跨重启保留。 */
  private async prunePendingSync(state: DirectorySyncState, generation: number): Promise<void> {
    if (!this.onDemand) return;
    const known={...state.knownMemberships};let changed=false;
    for(const [id,member] of Object.entries(this.onDemand.completedMemberships()))if((known[id]??0)<member){known[id]=member;changed=true;}
    state.knownMemberships=known;this.onDemand.rememberKnown(known);
    const keep = state.pendingSync.filter(entry => {
      const sync = this.onDemand!.get(entry.groupId);
      if (!sync) return true;
      if (sync.state === 'revoked' && sync.membershipGeneration >= entry.membershipGeneration) return false;
      if (sync.state === 'ready') return !(sync.membershipGeneration >= entry.membershipGeneration);
      // deferred仍可能是尚未从持久登记恢复的任务，不能据此删除恢复意图。
      return true;
    });
    if (!changed&&keep.length === state.pendingSync.length) return;
    state.pendingSync = keep;
    await this.saveDirectoryState(state, generation);
  }

  /** 把OnDemand当前未完成的激活任务（含热点首轮）登记为持久任务。 */
  private async enqueuePendingSync(state: DirectorySyncState, generation: number): Promise<void> {
    if(state.pendingSync.some(item=>!this.onDemand?.isActive(item.groupId)))await this.recoverPendingSync(state,generation);
  }

  /**
   * 重启恢复：批量权威复核已登记任务。仍可用的重新激活；明确撤销的清除；
   * 权威结果落后/不完整时保留登记并在下一轮重试。旧历史群不会仅因登记而激活。
   */
  private async recoverPendingSync(state: DirectorySyncState, generation: number): Promise<void> {
    if (state.pendingSync.length === 0 || !this.onDemand) return;
    const expected = new Map(state.pendingSync.filter(entry=>!this.onDemand!.isActive(entry.groupId)).map(entry => [entry.groupId, entry.membershipGeneration]));
    if(expected.size===0)return;
    const joinedAt = new Map(state.pendingSync.map(entry => [entry.groupId, entry.joinedAtMs]));
    const ids = [...expected.keys()];
    const records = new Map<string, VisibleGroupRecord>();
    const unavailable = new Map<string, string>();
    for (let offset = 0; offset < ids.length; offset += 50) {
      const batch = await this.fetchDirectoryBatch(ids.slice(offset, offset + 50), true);
      this.assertDirectoryContext(generation);
      for (const group of batch.groups) records.set(group.groupId, group);
      for (const item of batch.unavailable) unavailable.set(item.groupId, item.code);
    }
    const applied: VisibleGroupRecord[] = [];
    const revoked = new Set<string>();
    for (const id of ids) {
      const record = records.get(id);
      const code = unavailable.get(id);
      const min = expected.get(id)!;
      if (record) {
        if (record.membershipGeneration < min) continue;
        applied.push(record);
        continue;
      }
      if (code === undefined) throw agMessageError('CONFLICT', 'directory recovery response omitted a requested group');
      if (!DIRECTORY_REVOKE_CODES.has(code))
        throw agMessageError('CONFLICT', 'directory recovery verification is inconclusive');
      revoked.add(id);
    }
    await this.updatePendingRegistry(state, applied, revoked, expected, generation, joinedAt);
    // 已登记任务显式恢复，包括不在最近热点中的手动同步群；仍受权威代际校验。
    await this.onDemand.applyDirectory(applied, [...revoked], expected, new Set(applied.map(group => group.groupId)), 'background');
    this.assertDirectoryContext(generation);
    await this.prunePendingSync(state, generation);
  }

  /** 完整扫描提交前登记新激活群，崩溃后仍能恢复其消息同步任务。 */
  private async registerSnapshotSync(
    state: DirectorySyncState,
    latest: VisibleGroupRecord[],
    baseline: VisibleGroupRecord[] | null,
    generation: number,
  ): Promise<void> {
    const records = latest.filter(group => this.onDemand?.shouldActivate(group));
    await this.updatePendingRegistry(state, records, new Set(), undefined, generation);
  }

  /** RESET 反复出现时持久退避，避免每个tick都从头重扫；成功追平后清零。 */
  private scheduleResetBackoff(state: DirectorySyncState): void {
    state.resetAttempts = Math.min(state.resetAttempts + 1, 16);
    const exponent = Math.min(state.resetAttempts - 1, 8);
    const backoff = Math.min(DIRECTORY_BACKOFF_MAX_MS, DIRECTORY_BACKOFF_INITIAL_MS * 2 ** exponent);
    state.resetPending = true;
    state.resetNotBeforeMs = this.wallNow() + backoff + Math.floor(Math.random() * Math.min(1_000, backoff / 4));
  }

  private normalizeDirectoryState(saved: DirectorySyncState | null, now: number): DirectorySyncState {
    const serverStart = this.groupWelcomeServerTimeMs > 0 ? this.groupWelcomeServerTimeMs : now;
    if (saved === null || typeof saved !== 'object') {
      return {
        serverStartMs: serverStart, changeCursor: '', reconcileCursor: '', reconcileStartedAtMs: 0,
        lastReconcileAtMs: now, pending: [], pendingCursor: '', resetPending: false,
        rebuildRequired: false, resetAttempts: 0, resetNotBeforeMs: 0, pendingSync: [],
      };
    }
    const text = (value: unknown) => typeof value === 'string' ? value : '';
    const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
    const pending: DirectoryChange[] = [];
    for (const entry of Array.isArray(saved.pending) ? saved.pending : []) {
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const raw = entry as unknown as { [key: string]: unknown };
      if (raw.t !== 'group_changed' || typeof raw.groupId !== 'string' || !isVirtualGroupId(raw.groupId)
        || (raw.event !== 'joined' && raw.event !== 'removed' && raw.event !== 'closed')
        || !Number.isSafeInteger(raw.membershipGeneration) || (raw.membershipGeneration as number) < 0
        || !Number.isSafeInteger(raw.memberRevision) || (raw.memberRevision as number) < 0
        || !Number.isSafeInteger(raw.joinedAtMs) || (raw.joinedAtMs as number) < 0) continue;
      pending.push({
        t: 'group_changed', groupId: raw.groupId, event: raw.event,
        membershipGeneration: raw.membershipGeneration as number,
        memberRevision: raw.memberRevision as number, joinedAtMs: raw.joinedAtMs as number,
      });
    }
    const pendingSync: DirectoryPendingSync[] = [];
    for (const entry of Array.isArray(saved.pendingSync) ? saved.pendingSync : []) {
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const raw = entry as unknown as { [key: string]: unknown };
      if (typeof raw.groupId !== 'string' || !isVirtualGroupId(raw.groupId)
        || !Number.isSafeInteger(raw.membershipGeneration) || (raw.membershipGeneration as number) < 0
        || !Number.isSafeInteger(raw.joinedAtMs) || (raw.joinedAtMs as number) < 0) continue;
      pendingSync.push({
        groupId: raw.groupId,
        membershipGeneration: raw.membershipGeneration as number,
        joinedAtMs: raw.joinedAtMs as number,
      });
    }
    return {
      serverStartMs: count(saved.serverStartMs) || serverStart,
      changeCursor: text(saved.changeCursor),
      reconcileCursor: text(saved.reconcileCursor),
      reconcileStartedAtMs: count(saved.reconcileStartedAtMs),
      lastReconcileAtMs: count(saved.lastReconcileAtMs),
      pending,
      pendingCursor: text(saved.pendingCursor),
      resetPending: saved.resetPending === true,
      rebuildRequired: saved.rebuildRequired === true,
      resetAttempts: count(saved.resetAttempts),
      resetNotBeforeMs: count(saved.resetNotBeforeMs),
      pendingSync,
      knownMemberships: saved.knownMemberships??{},
    };
  }

  /**
   * 目录状态的每次落盘都绑定连接/身份代际：旧连接在await返回后不得回写新会话。
   * 落盘前后各断言一次；同一用户重连时内存状态仍是同一Store，可安全续跑。
   */
  private async saveDirectoryState(state: DirectorySyncState, generation: number): Promise<void> {
    this.assertDirectoryContext(generation);
    const save = this.store.saveDirectorySyncState;
    if (!save) return;
    await save.call(this.store, {
      ...state,
      pending: state.pending.map(change => ({ ...change })),
      pendingSync: state.pendingSync.map(entry => ({ ...entry })),
    });
    this.assertDirectoryContext(generation);
  }

  private directoryFailure(error: unknown, generation: number): void {
    if (error instanceof StaleDirectoryTaskError) return;
    if (this.closed || generation !== this.directoryGeneration) return;
    const agError = toAgMessageError(error, 'INTERNAL', { message: 'directory synchronization failed' });
    if (agError.code === 'UNSUPPORTED_VERSION') {
      this.directoryDisabled = true;
      this.report(agError);
      return;
    }
    // 断线期间停止请求且不累计失败；重连后从持久边界继续。
    if (!this.isGroupUsable()) return;
    this.directoryFailures += 1;
    const exponent = Math.min(this.directoryFailures - 1, 8);
    const backoff = Math.min(DIRECTORY_BACKOFF_MAX_MS, DIRECTORY_BACKOFF_INITIAL_MS * 2 ** exponent);
    this.directoryBackoffUntilMs = this.wallNow() + backoff + Math.floor(Math.random() * Math.min(1_000, backoff / 4));
    this.report(agError);
  }

  /** One visible group by groupId or controller-scoped conversationId. */
  async getGroup(query: { groupId?: string; conversationId?: string }): Promise<VisibleGroup | null> {
    if (query === null || typeof query !== 'object') {
      throw agMessageError('INVALID_ARGUMENT', 'getGroup requires a query object');
    }
    const groupId = query.groupId ?? '';
    const conversationId = query.conversationId ?? '';
    if (groupId === '' && conversationId === '') {
      throw agMessageError('INVALID_ARGUMENT', 'groupId or conversationId is required');
    }
    if (groupId !== '' && !isVirtualGroupId(groupId)) {
      throw agMessageError('INVALID_ARGUMENT', 'groupId must have the agv_ prefix');
    }
    // conversationId 是 AG 原始业务 ID，不要求 agc_ 前缀；groupId 才做 agv_ 校验。
    if (conversationId.length > 512) {
      throw agMessageError('INVALID_ARGUMENT', 'conversationId is too long');
    }
    if (this.isGroupUsable()) {
      try {
        const request: { [key: string]: JSONValue } = {};
        if (groupId !== '') request.groupId = groupId;
        if (conversationId !== '') request.conversationId = conversationId;
        const reply = await this.exchange('call', callFrame({
          frameId: this.newId(),
          operation: 'get_virtual_group',
          request,
        }), { groupId });
        const record = toVisibleGroupRecord((reply as CallResultFrame).result);
        if (record) {
          if (record.status === 'closing' || record.status === 'closed') {
            await this.removeGroup(record.groupId);
            return null;
          }
          await this.cacheGroupRecord(record);
          return {
            groupId: record.groupId,
            conversationId: record.conversationId,
            conversationIdIm: record.conversationIdIm,
            status: record.status,
            memberRevision: record.memberRevision,
            membershipGeneration: record.membershipGeneration,
            joinedAfterSeq: record.joinedAfterSeq,
            persistedSeq: record.persistedSeq,
            groupName: record.groupName,
            faceURL: record.faceURL,
            localState: this.blockedGroups.has(record.groupId) ? 'store_blocked' : 'ok',
          };
        }
      } catch (cause) {
        const error = toAgMessageError(cause, 'INTERNAL', { message: 'getGroup failed' });
        // 在线时服务端/权限错误直接返回，绝不回退旧缓存掩盖撤权；仅离线时读本地投影。
        if (this.isGroupUsable()) throw error;
        this.report(error);
      }
    }
    const records = await this.store.loadVisibleGroups();
    const matches = records.filter((entry) => (groupId !== '' ? entry.groupId === groupId : entry.conversationId === conversationId));
    // 同一conversationId可能对应多个AG/旧代际记录，不能取第一条冒充唯一结果。
    if (matches.length > 1) {
      throw agMessageError('CONFLICT', 'conversationId matches multiple local directory entries');
    }
    const record = matches[0];
    if (!record || record.status === 'closing' || record.status === 'closed') return null;
    return {
      groupId: record.groupId,
      conversationId: record.conversationId,
      conversationIdIm: record.conversationIdIm,
      status: record.status,
      memberRevision: record.memberRevision,
      membershipGeneration: record.membershipGeneration,
      joinedAfterSeq: record.joinedAfterSeq,
      persistedSeq: record.persistedSeq,
      groupName: record.groupName,
      faceURL: record.faceURL,
      localState: this.blockedGroups.has(record.groupId) ? 'store_blocked' : 'ok',
    };
  }

  /* ---------------------------------------------------------------------- */
  /* Internal helpers                                                        */
  /* ---------------------------------------------------------------------- */

  private async saveEnvelope(envelope: OutboundEnvelope): Promise<void> {
    try {
      await this.store.saveOutbound(envelope);
    } catch (cause) {
      this.report(storageError(cause, 'storing the outbound envelope failed'));
    }
  }

  private async saveEnvelopeState(envelope: OutboundEnvelope, state: string): Promise<void> {
    envelope.state = state;
    await this.saveEnvelope(envelope);
  }

  private unknownPublish(envelope: OutboundEnvelope, reason: string): AgMessageError {
    envelope.state = 'unknown';
    void this.saveEnvelope(envelope);
    const retry: PublishRetryHandle = {
      clientMessageId: envelope.clientMessageId,
      groupId: envelope.groupId,
      conversationId: envelope.conversationId,
      deliveryClass: envelope.deliveryClass,
      dataHash: envelope.dataHash,
    };
    return agMessageError('PERSISTENCE_UNKNOWN', `publish outcome is unknown: ${reason}`, {
      // 原信封已冻结；允许同ID重试，不在这里新建重试循环。
      retryable: true,
      clientMessageId: envelope.clientMessageId,
      groupId: envelope.groupId,
      conversationId: envelope.conversationId,
      retry,
    });
  }
}

/* -------------------------------------------------------------------------- */
/* Module helpers                                                              */
/* -------------------------------------------------------------------------- */

function validateOutboundData(data: JSONValue, maxBytes: number = AGMSG_DEFAULTS.dataBytes): void {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw agMessageError('INVALID_ARGUMENT', 'data must be a JSON object');
  }
  const type = (data as { type?: JSONValue }).type;
  if (typeof type !== 'string' || type.length === 0) {
    throw agMessageError('INVALID_ARGUMENT', 'data must contain a non-empty string type');
  }
  let canonical: string;
  try {
    canonical = canonicalize(data);
  } catch (cause) {
    throw agMessageError('INVALID_ARGUMENT', `data is not canonicalizable: ${cause instanceof Error ? cause.message : 'unknown'}`);
  }
  if (utf8Length(canonical) > maxBytes) {
    throw agMessageError('DATA_TOO_LARGE', `data exceeds the ${maxBytes} byte canonical JSON limit`);
  }
}

function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length
      && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

function isDefinitePublishFailure(code: string): boolean {
  return code === 'MESSAGE_CONFLICT' || code === 'INVALID_ARGUMENT' || code === 'DATA_TOO_LARGE'
    || code === 'NOT_VIRTUAL_GROUP_MEMBER' || code === 'VIRTUAL_GROUP_CLOSED'
    || code === 'STALE_MEMBER_REVISION' || code === 'UNAUTHORIZED' || code === 'NOT_FOUND'
    || code === 'CONFLICT' || code === 'UNSUPPORTED_VERSION' || code === 'OVERLOADED';
}

function mapWireCode(code: string): string {
  const known = new Set([
    'INVALID_ARGUMENT', 'DATA_TOO_LARGE', 'NOT_VIRTUAL_GROUP_MEMBER', 'VIRTUAL_GROUP_CLOSED',
    'MESSAGE_CONFLICT', 'STALE_MEMBER_REVISION', 'PERSISTENCE_UNKNOWN', 'NOT_FOUND',
    'UNAUTHORIZED', 'CONFLICT', 'UNSUPPORTED_VERSION', 'OVERLOADED', 'INTERNAL',
  ]);
  return known.has(code) ? code : 'INTERNAL';
}

function receiptFromEnvelope(envelope: OutboundEnvelope): PublishReceipt {
  const state: PublishState = envelope.state === ''
    ? 'accepted'
    : envelope.state as PublishState;
  return {
    groupId: envelope.groupId,
    conversationId: envelope.conversationId,
    clientMessageId: envelope.clientMessageId,
    serverMessageId: envelope.serverMessageId,
    deliveryClass: envelope.deliveryClass,
    seq: envelope.seq,
    persisted: envelope.persisted,
    state: envelope.persisted ? 'persisted' : state,
  };
}

function storageError(cause: unknown, message: string): AgMessageError {
  if (cause instanceof AgMessageError && cause.storage) return cause;
  if (isStorageError(cause)) {
    return new AgMessageError({ code: 'INTERNAL', message, storage: true, cause });
  }
  return toAgMessageError(cause, 'INTERNAL', { message });
}

function toNumber(value: JSONValue | undefined, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function toText(value: JSONValue | undefined, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function toSafeSeq(value: JSONValue): string {
  if (typeof value === 'string' && /^[0-9]{1,20}$/.test(value)) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  return ZERO_SEQ;
}

/** 同群多事件按成员代际/revision 合并；同版本时移除/关闭不能被旧加入覆盖。 */
function mergeDirectoryChange(target: Map<string, DirectoryChange>, change: DirectoryChange): void {
  const old = target.get(change.groupId);
  if (!old) { target.set(change.groupId, change); return; }
  if (change.membershipGeneration > old.membershipGeneration) { target.set(change.groupId, change); return; }
  if (change.membershipGeneration < old.membershipGeneration) return;
  if (change.memberRevision > old.memberRevision) { target.set(change.groupId, change); return; }
  if (change.memberRevision < old.memberRevision) return;
  const terminal = (event: DirectoryChange['event']) => event === 'joined' ? 0 : 1;
  if (terminal(change.event) > terminal(old.event)) target.set(change.groupId, change);
}

function toVisibleGroup(record: VisibleGroupRecord): VisibleGroup {
  return {
    controllerUserId: record.controllerUserId,
    groupId: record.groupId, conversationId: record.conversationId, conversationIdIm: record.conversationIdIm,
    status: record.status, memberRevision: record.memberRevision, membershipGeneration: record.membershipGeneration,
    joinedAfterSeq: record.joinedAfterSeq, persistedSeq: record.persistedSeq, groupName: record.groupName, faceURL: record.faceURL,
    createdAtMs: record.createdAtMs, lastMessageAtMs: record.lastMessageAtMs, activityAtMs: record.activityAtMs,
    joinedAtMs: record.joinedAtMs, localState: 'ok',
  };
}

function toVisibleGroupRecord(raw: JSONValue): VisibleGroupRecord | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const group = raw as { [key: string]: JSONValue };
  const groupId = toText(group.groupId);
  if (!isVirtualGroupId(groupId)) return null;
  return {
    groupId,
  createdAtMs: toNumber(group.createdAtMs),
  lastMessageAtMs: toNumber(group.lastMessageAtMs),
  activityAtMs: toNumber(group.activityAtMs),
  joinedAtMs: toNumber(group.joinedAtMs),
  controllerUserId: toText(group.controllerUserId),
    conversationId: toText(group.conversationId),
    conversationIdIm: toText(group.conversationIdIm),
    status: toText(group.status, 'ready'),
    memberRevision: toNumber(group.memberRevision),
    membershipGeneration: toNumber(group.membershipGeneration, toNumber(group.generation)),
    joinedAfterSeq: toSafeSeq(group.joinedAfterSeq),
    persistedSeq: toSafeSeq(group.persistedSeq),
    groupName: toText(group.groupName),
    faceURL: toText(group.faceURL, toText(group.faceUrl)),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    (timer as { unref?: () => void }).unref?.();
  });
}
