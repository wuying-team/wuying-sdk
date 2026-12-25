/**
 * Machine durable ordered batch sender.
 *
 * One logical queue per group: at most one frozen batch in flight, a bounded
 * number of groups in parallel, and everything is written to the identity
 * scoped IndexedDB queue before it can reach the network. Retries always
 * replay the frozen batchId/batchHash/items; an unknown outcome never gets
 * split into single messages.
 *
 * This module has no timer or socket of its own: the client injects the
 * existing `call` exchange, wall clock and id generator.
 */

import { agMessageError, clientClosedError, isStorageError, linkOfflineError, type AgMessageError } from './errors';
import {
  DURABLE_BATCH_LEGACY_MAX_REQUEST_BYTES, DURABLE_BATCH_MAX_REQUEST_BYTES,
  DURABLE_BATCH_OPERATION, assertSendableBatch, buildDurableBatchRequest, durableBatchRequestBytes,
  parseDurableBatchResult, validateDurableBatchRecord,
  type DurableBatchRecord, type DurableBatchResultItem,
} from './durable-batch';
import { callFrame, type CallFrame, type CallResultFrame } from './protocol';
import { isDurableBatchWriterStale, type DurableBatchStore, type OutboundEnvelope } from './store';
import type { JSONValue, NormalizedDurableBatchOptions, PublishReceipt, PublishRetryHandle } from './types';

const ACCEPTED_STATE = 'accepted' as const;
/** 服务端拒绝当前尝试；无法排除更早的未知尝试，必须保留原批并暂停。 */
const DEFINITE_REJECTION_CODES = new Set([
  'INVALID_ARGUMENT', 'DATA_TOO_LARGE', 'MESSAGE_CONFLICT', 'STALE_MEMBER_REVISION',
  'NOT_FOUND', 'CONFLICT', 'UNSUPPORTED_VERSION', 'UNAUTHORIZED',
  'NOT_VIRTUAL_GROUP_MEMBER', 'VIRTUAL_GROUP_CLOSED',
]);

export interface DurableBatchSenderPorts {
  /** 只有当前连接已协商 ordered_v1 且socket可用时才为true。 */
  isOnline(): boolean;
  /** 复用Client现有call exchange；超时/断线必须以错误拒绝。 */
  call(frame: CallFrame): Promise<CallResultFrame>;
  newFrameId(): string;
  now(): number;
  random(): number;
  report(error: AgMessageError): void;
}

export interface DurableBatchPublishInput {
  groupId: string;
  conversationId: string;
  clientMessageId: string;
  data: JSONValue;
  dataHash: string;
  dataBytes: number;
  createdAtMs: number;
}

export interface DurableBatchPublishWait {
  signal?: AbortSignal;
  timeoutMs?: number;
}

interface PublishWaiter {
  input: DurableBatchPublishInput;
  resolve(receipt: PublishReceipt): void;
  reject(error: AgMessageError): void;
  settled: boolean;
  cleanup(): void;
}

interface ClaimState {
  generation: number;
}

function receiptFor(
  input: Pick<DurableBatchPublishInput, 'groupId' | 'conversationId' | 'clientMessageId'>,
  serverMessageId: string,
): PublishReceipt {
  return {
    groupId: input.groupId,
    conversationId: input.conversationId,
    clientMessageId: input.clientMessageId,
    serverMessageId,
    deliveryClass: 'durable',
    seq: null,
    persisted: false,
    state: ACCEPTED_STATE,
  };
}

function retryHandle(input: DurableBatchPublishInput): PublishRetryHandle {
  return {
    clientMessageId: input.clientMessageId,
    groupId: input.groupId,
    conversationId: input.conversationId,
    deliveryClass: 'durable',
    dataHash: input.dataHash,
  };
}

function unknownError(input: DurableBatchPublishInput, reason: string): AgMessageError {
  return agMessageError('PERSISTENCE_UNKNOWN', `durable batch outcome is unknown: ${reason}`, {
    clientMessageId: input.clientMessageId,
    groupId: input.groupId,
    conversationId: input.conversationId,
    retryable: true,
    retry: retryHandle(input),
  });
}

function cancelledError(input: DurableBatchPublishInput, reason: string): AgMessageError {
  return agMessageError('CONFLICT', `durable publish ${reason}; the message was not queued`, {
    clientMessageId: input.clientMessageId,
    groupId: input.groupId,
    conversationId: input.conversationId,
  });
}

/**
 * Per-group ordered scheduler. Construction performs no I/O.
 */
export class DurableBatchSender {
  private readonly store: DurableBatchStore;
  private readonly options: NormalizedDurableBatchOptions;
  private readonly ownerId: string;
  private readonly ports: DurableBatchSenderPorts;

  private started = false;
  private stopped = false;
  private claim: ClaimState | null = null;
  private claimTask: Promise<void> | null = null;
  private claimBlocked: AgMessageError | null = null;
  private claimReported = false;
  private claimRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private renewTimer: ReturnType<typeof setInterval> | null = null;
  private renewing = false;

  private readonly waiters = new Map<string, Set<PublishWaiter>>();
  private readonly inflightGroups = new Set<string>();
  private readonly activeTasks = new Set<Promise<void>>();
  private readonly enqueueTasks = new Set<Promise<unknown>>();
  private readonly retryCounts = new Map<string, number>();
  private readonly groupDue = new Map<string, number>();
  private readonly groupTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly pausedGroups = new Set<string>();
  private readonly reportedProtocolBatches = new Set<string>();
  private pumpScheduled = false;
  private pumpRunning = false;
  private pumpAgain = false;
  private rotation = 0;
  private readonly explicitMaxRequestBytes: boolean;
  /** 自适应短等待只看当前并发调用数，不充当持久队列事实。 */
  private activePublishers = 0;
  private negotiatedMaxRequestBytes: number | null = null;

  /**
   * 仅当服务端显式回显 dataLimitMode='256k_v1' 且 maxPublishDataBytes > 32768 时
   * 放宽封批上限（默认配置直接升至 480 KiB；显式指定上限则取 max(custom, dataCap+4 KiB) 封顶 480 KiB）；
   * 否则严格守住 192 KiB，确保阶段 1/2 可单步回滚。
   */
  setNegotiatedDataLimit(dataLimit256K: boolean, maxPublishDataBytes: number): void {
    if (dataLimit256K && maxPublishDataBytes > 32768) {
      this.negotiatedMaxRequestBytes = this.explicitMaxRequestBytes
        ? Math.min(
          DURABLE_BATCH_MAX_REQUEST_BYTES,
          Math.max(this.options.maxRequestBytes, maxPublishDataBytes + 4096),
        )
        : DURABLE_BATCH_MAX_REQUEST_BYTES;
      return;
    }
    this.negotiatedMaxRequestBytes = Math.min(this.options.maxRequestBytes, DURABLE_BATCH_LEGACY_MAX_REQUEST_BYTES);
  }

  private effectiveMaxRequestBytes(): number {
    if (this.negotiatedMaxRequestBytes !== null) {
      return this.negotiatedMaxRequestBytes;
    }
    return Math.min(this.options.maxRequestBytes, DURABLE_BATCH_LEGACY_MAX_REQUEST_BYTES);
  }

  constructor(init: {
    store: DurableBatchStore;
    options: NormalizedDurableBatchOptions;
    ownerId: string;
    ports: DurableBatchSenderPorts;
    explicitMaxRequestBytes?: boolean;
  }) {
    this.store = init.store;
    this.options = init.options;
    this.ownerId = init.ownerId;
    this.ports = init.ports;
    this.explicitMaxRequestBytes = init.explicitMaxRequestBytes ?? false;
  }

  /** welcome后调用：取得单写权、恢复暂停群并按原批次优先继续。 */
  start(): void {
    if (this.stopped || this.started) return;
    this.started = true;
    this.claimBlocked = null;
    this.retryCounts.clear();
    this.reportedProtocolBatches.clear();
    this.clearGroupTimers();
    // 重连必须重新claim：旧lease可能在离线期间过期并被另一实例以更高代际接管。
    this.stopRenew();
    this.claim = null;
    void this.boot();
  }

  /** 连接断开：停止发送与退避，保留claim和全部未决数据等待下一连接。 */
  suspend(): void {
    if (this.stopped) return;
    this.started = false;
    this.clearGroupTimers();
    this.clearClaimRetry();
    this.claimBlocked = null;
    this.claimReported = false;
    this.retryCounts.clear();
  }

  /** Close：停止后台网络重试并结束所有等待；数据保留给下一Client。 */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.started = false;
    this.clearGroupTimers();
    this.clearClaimRetry();
    this.stopRenew();
    const error = clientClosedError({
      message: 'the client was closed; pending durable batches are retained for the next client',
    });
    for (const id of [...this.waiters.keys()]) this.rejectAll(id, error);
    this.inflightGroups.clear();
  }

  /** 等待所有在途批次任务停止写Store（由Client在Close时调用）。 */
  async drain(): Promise<void> {
    await this.claimTask?.catch(() => undefined);
    await Promise.all([...this.enqueueTasks].map(task => task.catch(() => undefined)));
    while (this.activeTasks.size > 0) {
      await Promise.all([...this.activeTasks].map(task => task.catch(() => undefined)));
    }
  }

  /** 释放本地单写权；应在drain之后调用。 */
  async release(): Promise<void> {
    this.stopRenew();
    const claim = this.claim;
    this.claim = null;
    if (!claim) return;
    try {
      await this.store.releaseDurableBatchWriter(this.ownerId, claim.generation);
    } catch (cause) {
      this.ports.report(toStorageReport(cause, 'releasing the durable batch writer failed'));
    }
  }

  /**
   * 入队并等待整批accepted。消息在写网络前已持久化；取消/超时只结束等待，
   * 封批后SDK仍按原批次恢复。
   */
  async publish(input: DurableBatchPublishInput, wait: DurableBatchPublishWait = {}): Promise<PublishReceipt> {
    this.activePublishers += 1;
    try { return await this.publishQueued(input, wait); }
    finally { this.activePublishers -= 1; }
  }

  private async publishQueued(input: DurableBatchPublishInput, wait: DurableBatchPublishWait): Promise<PublishReceipt> {
    // 在第一个await前冻结调用方对象，不能保存内容摘要后又接受调用方的异步修改。
    input = { ...input, data: JSON.parse(JSON.stringify(input.data)) as JSONValue };
    if (this.stopped) throw clientClosedError({ groupId: input.groupId, clientMessageId: input.clientMessageId });
    if (wait.signal?.aborted) throw cancelledError(input, 'was cancelled before it was queued');
    const startedAt = this.ports.now();
    const generation = await this.ensureWritable(input);
    if (wait.signal?.aborted) throw cancelledError(input, 'was cancelled before it was queued');
    if (wait.timeoutMs !== undefined && this.ports.now() - startedAt >= wait.timeoutMs) {
      throw cancelledError(input, 'timed out before it was queued');
    }
    let result;
    const enqueueTask = this.store.enqueueDurableBatchMessage(
      this.ownerId, generation, input,
      { maxQueuedItems: this.options.maxQueuedItems, maxQueuedBytes: this.options.maxQueuedBytes, maxGroups: this.options.maxGroups },
      this.ports.now(), this.options.claimLeaseMs,
    );
    this.enqueueTasks.add(enqueueTask);
    try {
      result = await enqueueTask;
    } catch (cause) {
      if (isDurableBatchWriterStale(cause)) this.loseClaim(generation);
      throw toStorageReport(cause, 'enqueuing a durable batch message failed', input);
    } finally {
      this.enqueueTasks.delete(enqueueTask);
    }
    const envelope = result.envelope;
    if (envelope.persisted || envelope.accepted) return receiptFromEnvelope(envelope);
    if (this.stopped) throw clientClosedError({ clientMessageId: input.clientMessageId, groupId: input.groupId });
    if (this.pausedGroups.has(input.groupId)) {
      // 数据已保留但队列暂停；不能让调用方无限等待，也不能假装未受理。
      throw unknownError(input, 'the group queue is paused; the message is retained until reconnect or explicit retry');
    }
    const aborted = wait.signal?.aborted === true;
    const expired = wait.timeoutMs !== undefined && this.ports.now() - startedAt >= wait.timeoutMs;
    if (aborted || expired) {
      return this.cancelAfterEnqueue(input, aborted ? 'was cancelled' : 'timed out');
    }
    return this.waitForAccepted(input, wait, startedAt, result.enqueued, result.groupCount);
  }

  /** 显式重试：清空暂停与退避，原未决批次必须先于新消息恢复。 */
  async retryPending(): Promise<void> {
    if (this.stopped) throw clientClosedError();
    if (!this.started) throw linkOfflineError();
    this.retryCounts.clear();
    this.reportedProtocolBatches.clear();
    this.clearGroupTimers();
    this.claimBlocked = null;
    this.claimReported = false;
    if (!this.claim) await this.acquire();
    if (!this.claim) throw this.claimBlocked ?? agMessageError('CONFLICT', 'durable batch writer is unavailable');
    const claim = this.claim;
    try {
      const resumed = await this.store.resumeDurableBatchGroups(
        this.ownerId, claim.generation, this.ports.now(), this.options.claimLeaseMs,
      );
      if (this.claim !== claim) return;
      for (const groupId of resumed) this.pausedGroups.delete(groupId);
    } catch (cause) {
      if (isDurableBatchWriterStale(cause)) {
        this.loseClaim(claim.generation);
        throw agMessageError('CONFLICT', 'durable batch writer is stale; another client instance owns the queue');
      }
      throw toStorageReport(cause, 'resuming durable batch groups failed');
    }
    this.kick();
  }

  /** 供机器getPublishState使用：只读本地事实，不查询单条服务端状态。 */
  async localState(clientMessageId: string): Promise<'not_accepted' | 'accepted' | 'persisted' | 'unknown'> {
    let envelope: OutboundEnvelope | null;
    try {
      envelope = await this.store.loadOutbound(clientMessageId);
    } catch (cause) {
      throw toStorageReport(cause, 'loading the outbound envelope failed');
    }
    if (!envelope) return 'not_accepted';
    if (envelope.persisted) return 'persisted';
    if (envelope.accepted) return 'accepted';
    if (envelope.durableBatchState === 'failed') return 'not_accepted';
    if (envelope.durableBatchState === 'queued' || envelope.durableBatchState === 'batched') return 'unknown';
    return envelope.state === 'failed' ? 'not_accepted' : 'unknown';
  }

  /* ---------------------------------------------------------------------- */
  /* Claim                                                                   */
  /* ---------------------------------------------------------------------- */

  private async ensureWritable(input: DurableBatchPublishInput): Promise<number> {
    if (this.stopped) throw clientClosedError({ groupId: input.groupId, clientMessageId: input.clientMessageId });
    if (!this.started) throw linkOfflineError({ groupId: input.groupId, clientMessageId: input.clientMessageId });
    if (!this.claim) {
      if (this.claimTask) await this.claimTask;
      if (!this.claim) {
        const blocked = this.claimBlocked ?? agMessageError('CONFLICT', 'durable batch writer is not claimed');
        throw agMessageError(blocked.code, blocked.message, {
          clientMessageId: input.clientMessageId,
          groupId: input.groupId,
          conversationId: input.conversationId,
        });
      }
    }
    return this.claim!.generation;
  }

  private async boot(): Promise<void> {
    await this.acquire();
    if (!this.isActive() || !this.claim) return;
    const claim = this.claim;
    try {
      const resumed = await this.store.resumeDurableBatchGroups(
        this.ownerId, claim.generation, this.ports.now(), this.options.claimLeaseMs,
      );
      if (this.claim !== claim) return;
      for (const groupId of resumed) this.pausedGroups.delete(groupId);
    } catch (cause) {
      if (isDurableBatchWriterStale(cause)) {
        this.loseClaim(claim.generation);
        return;
      }
      this.ports.report(toStorageReport(cause, 'resuming durable batch groups failed'));
    }
    if (!this.isActive()) return;
    this.kick();
  }

  private async acquire(): Promise<void> {
    if (this.claim || !this.started || this.stopped) return;
    if (this.claimTask) { await this.claimTask; return; }
    const task = this.runAcquire();
    this.claimTask = task;
    try { await task; } finally { if (this.claimTask === task) this.claimTask = null; }
  }

  private async runAcquire(): Promise<void> {
    try {
      const lease = await this.store.claimDurableBatchWriter(
        this.ownerId, this.ports.now(), this.options.claimLeaseMs,
      );
      if (this.stopped || !this.started) {
        if (lease) {
          await this.store.releaseDurableBatchWriter(this.ownerId, lease.generation).catch(() => undefined);
        }
        return;
      }
      if (!lease) {
        if (!this.claimReported) {
          this.claimReported = true;
          this.claimBlocked = agMessageError(
            'CONFLICT',
            'durable batch queue is owned by another client instance; nothing was sent',
          );
          this.ports.report(this.claimBlocked);
        }
        this.scheduleClaimRetry();
        return;
      }
      this.claim = { generation: lease.generation };
      this.claimBlocked = null;
      this.claimReported = false;
      this.clearClaimRetry();
      this.armRenew();
      this.kick();
    } catch (cause) {
      if (this.stopped) return;
      this.ports.report(toStorageReport(cause, 'claiming the durable batch writer failed'));
      this.scheduleClaimRetry();
    }
  }

  private scheduleClaimRetry(): void {
    if (this.stopped || !this.started || this.claimRetryTimer !== null) return;
    const delay = Math.max(250, Math.min(5_000, Math.floor(this.options.claimLeaseMs / 2)));
    const timer = setTimeout(() => {
      this.claimRetryTimer = null;
      void this.acquire().then(() => {
        if (this.isActive()) this.kick();
      });
    }, delay);
    (timer as { unref?: () => void }).unref?.();
    this.claimRetryTimer = timer;
  }

  private clearClaimRetry(): void {
    if (this.claimRetryTimer !== null) {
      clearTimeout(this.claimRetryTimer);
      this.claimRetryTimer = null;
    }
  }

  private armRenew(): void {
    if (this.renewTimer !== null || this.stopped) return;
    const interval = Math.max(100, Math.floor(this.options.claimLeaseMs / 3));
    const timer = setInterval(() => { void this.renewClaim(); }, interval);
    (timer as { unref?: () => void }).unref?.();
    this.renewTimer = timer;
  }

  private stopRenew(): void {
    if (this.renewTimer !== null) {
      clearInterval(this.renewTimer);
      this.renewTimer = null;
    }
  }

  private async renewClaim(): Promise<void> {
    const claim = this.claim;
    if (!claim || this.stopped || this.renewing) return;
    this.renewing = true;
    try {
      const lease = await this.store.renewDurableBatchWriter(
        this.ownerId, claim.generation, this.ports.now(), this.options.claimLeaseMs,
      );
      if (!lease) this.loseClaim(claim.generation);
    } catch (cause) {
      if (isDurableBatchWriterStale(cause)) {
        this.loseClaim(claim.generation);
      } else {
        this.ports.report(toStorageReport(cause, 'renewing the durable batch writer failed'));
      }
    } finally {
      this.renewing = false;
    }
  }

  /**
   * 被更高代际接管：旧实例立即停止入队/封批/确认；已入队数据保留，
   * 等待新实例按原批次恢复。
   */
  private loseClaim(expectedGeneration: number): void {
    // 所有异步失败只影响发起操作的代际；旧Promise不能清掉重连后新取得的写权。
    if (!this.claim || this.claim.generation !== expectedGeneration) return;
    this.claim = null;
    this.clearGroupTimers();
    this.stopRenew();
    const error = agMessageError(
      'PERSISTENCE_UNKNOWN',
      'durable batch writer was taken over by another client instance; pending messages are retained',
      { retryable: true },
    );
    this.ports.report(error);
    for (const id of [...this.waiters.keys()]) {
      for (const waiter of this.takeWaiters(id)) {
        this.settleError(waiter, unknownError(waiter.input, error.message));
      }
    }
    this.claimBlocked = agMessageError('CONFLICT', 'another client instance owns the durable batch queue');
    this.claimReported = true;
    this.scheduleClaimRetry();
  }

  /* ---------------------------------------------------------------------- */
  /* Scheduling                                                              */
  /* ---------------------------------------------------------------------- */

  private isActive(): boolean {
    return this.started && !this.stopped && this.claim !== null && this.ports.isOnline();
  }

  private kick(): void {
    if (!this.isActive() || this.pumpScheduled) return;
    this.pumpScheduled = true;
    void Promise.resolve().then(() => {
      this.pumpScheduled = false;
      void this.pump();
    });
  }

  private scheduleGroup(groupId: string, delayMs: number): void {
    if (this.stopped) return;
    const due = this.ports.now() + Math.max(0, delayMs);
    const existing = this.groupDue.get(groupId);
    if (existing !== undefined && existing <= due) return;
    const timer = this.groupTimers.get(groupId);
    if (timer !== undefined) clearTimeout(timer);
    this.groupDue.set(groupId, due);
    const next = setTimeout(() => {
      this.groupTimers.delete(groupId);
      this.groupDue.delete(groupId);
      this.kick();
    }, Math.max(0, due - this.ports.now()));
    (next as { unref?: () => void }).unref?.();
    this.groupTimers.set(groupId, next);
  }

  private clearGroupTimers(): void {
    for (const timer of this.groupTimers.values()) clearTimeout(timer);
    this.groupTimers.clear();
    this.groupDue.clear();
  }

  private async pump(): Promise<void> {
    if (!this.isActive()) return;
    if (this.pumpRunning) { this.pumpAgain = true; return; }
    const claim = this.claim!;
    this.pumpRunning = true;
    try {
      const slots = this.options.maxInFlightGroups - this.inflightGroups.size;
      if (slots <= 0) return;
      const [groups, pending] = await Promise.all([
        this.store.listDurableBatchGroups(),
        this.store.listDurableBatches(),
      ]);
      if (!this.isActive() || this.claim !== claim) return;
      const byId = new Map(groups.map(group => [group.groupId, group]));
      const ordered: string[] = [];
      const seen = new Set<string>();
      for (const batch of pending) {
        if (seen.has(batch.groupId)) continue;
        seen.add(batch.groupId);
        ordered.push(batch.groupId);
      }
      const rotated = this.rotate(groups);
      for (const group of rotated) {
        if (seen.has(group.groupId)) continue;
        seen.add(group.groupId);
        ordered.push(group.groupId);
      }
      let started = 0;
      const now = this.ports.now();
      for (const groupId of ordered) {
        if (started >= slots) break;
        if (this.inflightGroups.has(groupId) || this.pausedGroups.has(groupId)) continue;
        const due = this.groupDue.get(groupId);
        if (due !== undefined && due > now) continue;
        const group = byId.get(groupId);
        if (group?.paused) {
          this.pausedGroups.add(groupId);
          continue;
        }
        const hasPending = pending.some(batch => batch.groupId === groupId);
        if (!hasPending && (!group || group.count <= 0)) continue;
        this.startGroup(groupId);
        started += 1;
      }
    } catch (cause) {
      if (isDurableBatchWriterStale(cause)) this.loseClaim(claim.generation);
      else this.ports.report(toStorageReport(cause, 'loading durable batch queues failed'));
    } finally {
      this.pumpRunning = false;
      if (this.pumpAgain) {
        this.pumpAgain = false;
        this.kick();
      }
    }
  }

  private rotate(groups: { groupId: string }[]): { groupId: string }[] {
    if (groups.length === 0) return groups;
    const offset = this.rotation % groups.length;
    this.rotation = (this.rotation + 1) % Math.max(1, groups.length);
    return [...groups.slice(offset), ...groups.slice(0, offset)];
  }

  private startGroup(groupId: string): void {
    if (!this.isActive() || this.inflightGroups.has(groupId)) return;
    this.inflightGroups.add(groupId);
    let task: Promise<void>;
    task = this.executeGroup(groupId)
      .catch((cause: unknown) => {
        this.ports.report(toStorageReport(cause, `durable batch group ${groupId} failed`));
      })
      .finally(() => {
        this.inflightGroups.delete(groupId);
        this.activeTasks.delete(task);
        this.kick();
      });
    this.activeTasks.add(task);
  }

  /* ---------------------------------------------------------------------- */
  /* One group: pending batch first, then freeze new prefix                  */
  /* ---------------------------------------------------------------------- */

  private async executeGroup(groupId: string): Promise<void> {
    const claim = this.claim;
    if (!claim || !this.isActive()) return;
    const generation = claim.generation;
    const stillCurrent = () => this.isActive() && this.claim === claim;
    let record = await this.store.loadDurableBatch(groupId);
    if (!stillCurrent()) return;
    if (!record) {
      if (this.pausedGroups.has(groupId)) return;
      record = await this.store.freezeDurableBatch(
        this.ownerId,
        generation,
        {
          groupId,
          batchId: this.ports.newFrameId(),
          nowMs: this.ports.now(),
          maxItems: this.options.maxItems,
          maxRequestBytes: this.effectiveMaxRequestBytes(),
        },
        this.ports.now(),
        this.options.claimLeaseMs,
      );
      if (!record) return;
    } else {
      try {
        validateDurableBatchRecord(record);
        assertSendableBatch(record);
      } catch (cause) {
        await this.exhaustGroup(groupId, 'the frozen durable batch is invalid', cause);
        return;
      }
    }
    if (!stillCurrent()) return;
    const request = buildDurableBatchRequest({
      batchId: record.batchId,
      groupId: record.groupId,
      items: record.items,
    });
    if (durableBatchRequestBytes(request) > this.effectiveMaxRequestBytes()) {
      await this.exhaustGroup(groupId, 'the frozen durable batch exceeds the configured request budget');
      return;
    }
    try {
      // 发送前续租并再次fence：lease过期被接管后旧代际不得继续发网络帧。
      const lease = await this.store.renewDurableBatchWriter(
        this.ownerId, generation, this.ports.now(), this.options.claimLeaseMs,
      );
      if (!lease) {
        this.loseClaim(generation);
        return;
      }
    } catch (cause) {
      if (!stillCurrent()) return;
      if (isDurableBatchWriterStale(cause)) {
        this.loseClaim(generation);
        return;
      }
      if (isStorageError(cause)) {
        this.ports.report(toStorageReport(cause, 'renewing the durable batch writer failed'));
        await this.retryLater(groupId, 'renewing the durable batch writer failed');
        return;
      }
      await this.retryLater(groupId, 'renewing the durable batch writer failed');
      return;
    }
    if (!stillCurrent()) return;
    let reply: CallResultFrame;
    try {
      const frame = callFrame({
        frameId: this.ports.newFrameId(),
        operation: DURABLE_BATCH_OPERATION,
        request: request as unknown as { [key: string]: JSONValue },
      });
      reply = await this.ports.call(frame);
    } catch (cause) {
      if (stillCurrent()) await this.handleSendFailure(groupId, cause, generation);
      return;
    }
    if (!stillCurrent()) return;
    let parsedItems: DurableBatchResultItem[];
    try {
      if (reply.t !== 'call_result' || reply.operation !== DURABLE_BATCH_OPERATION) {
        throw agMessageError('INVALID_ARGUMENT', 'durable batch reply is not a matching call_result');
      }
      const parsed = parseDurableBatchResult(reply.result, record);
      parsedItems = parsed.items;
    } catch (cause) {
      this.reportProtocolFailure(record, cause);
      await this.retryLater(groupId, 'the server returned an incomplete or malformed batch receipt');
      return;
    }
    try {
      await this.store.acceptDurableBatch(
        this.ownerId,
        generation,
        {
          groupId: record.groupId,
          batchId: record.batchId,
          batchHash: record.batchHash,
          items: parsedItems,
          nowMs: this.ports.now(),
        },
        this.options.claimLeaseMs,
      );
    } catch (cause) {
      if (!stillCurrent()) return;
      if (isDurableBatchWriterStale(cause)) {
        this.loseClaim(generation);
        return;
      }
      if (isStorageError(cause)) {
        // 服务端已accepted但本地未落盘：保留原批次，原样重试直到本地确认。
        await this.retryLater(groupId, 'local durable batch confirmation failed');
        return;
      }
      await this.exhaustGroup(groupId, 'local durable batch confirmation conflicted', cause);
      return;
    }
    if (!stillCurrent()) return;
    this.retryCounts.delete(groupId);
    this.resolveAccepted(record, parsedItems);
  }

  private async handleSendFailure(groupId: string, cause: unknown, generation: number): Promise<void> {
    if (!this.isActive() || this.claim?.generation !== generation) return;
    if (isDurableBatchWriterStale(cause)) {
      this.loseClaim(generation);
      return;
    }
    const error = cause instanceof Error && 'code' in cause
      ? cause as AgMessageError
      : agMessageError('INTERNAL', cause instanceof Error ? cause.message : 'durable batch send failed');
    if (isStorageError(error)) {
      this.ports.report(toStorageReport(error, 'durable batch storage failed'));
      await this.retryLater(groupId, 'local storage failed while sending the batch');
      return;
    }
    if (DEFINITE_REJECTION_CODES.has(error.code)) {
      // 当前尝试被拒绝不能证明先前未知尝试没有入Kafka；保持原批，禁止后批越过。
      await this.exhaustGroup(groupId, `attempt rejected with ${error.code}; original batch retained`, error);
      return;
    }
    await this.retryLater(groupId, `the batch send failed with ${error.code}`);
  }

  private async retryLater(groupId: string, reason: string): Promise<void> {
    if (!this.isActive()) return;
    const count = (this.retryCounts.get(groupId) ?? 0) + 1;
    this.retryCounts.set(groupId, count);
    if (count > this.options.maxRetriesPerConnection) {
      await this.exhaustGroup(groupId, reason);
      return;
    }
    const base = Math.min(
      this.options.retryMaxBackoffMs,
      this.options.retryInitialBackoffMs * 2 ** Math.min(count - 1, 20),
    );
    const jitter = Math.floor(this.ports.random() * Math.min(base, 200));
    this.scheduleGroup(groupId, base + jitter);
  }

  private async exhaustGroup(groupId: string, reason: string, cause?: unknown): Promise<void> {
    const claim = this.claim;
    if (claim) {
      try {
        await this.store.pauseDurableBatchGroup(
          this.ownerId, claim.generation, groupId, reason, this.ports.now(), this.options.claimLeaseMs,
        );
      } catch (pauseCause) {
        if (isDurableBatchWriterStale(pauseCause)) {
          this.loseClaim(claim.generation);
          return;
        }
        this.ports.report(toStorageReport(pauseCause, 'pausing the durable batch group failed'));
      }
    }
    if (this.claim !== claim) return;
    this.pausedGroups.add(groupId);
    const error = agMessageError(
      'PERSISTENCE_UNKNOWN',
      `durable batch group paused after recovery was exhausted: ${reason}`,
      { groupId, cause },
    );
    this.ports.report(error);
    this.rejectGroupWaiters(groupId, error);
  }

  private reportProtocolFailure(record: DurableBatchRecord, cause: unknown): void {
    if (this.reportedProtocolBatches.has(record.batchId)) return;
    this.reportedProtocolBatches.add(record.batchId);
    this.ports.report(toStorageReport(
      cause,
      'the server returned an incomplete or malformed durable batch receipt; the original batch is retained',
      { groupId: record.groupId },
    ));
  }

  /* ---------------------------------------------------------------------- */
  /* Waiters                                                                 */
  /* ---------------------------------------------------------------------- */

  private waitForAccepted(
    input: DurableBatchPublishInput,
    wait: DurableBatchPublishWait,
    startedAt: number,
    enqueued: boolean,
    groupCount: number,
  ): Promise<PublishReceipt> {
    return new Promise<PublishReceipt>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      let onAbort: (() => void) | null = null;
      const waiter: PublishWaiter = {
        input,
        resolve,
        reject,
        settled: false,
        cleanup: () => {
          if (timer !== null) { clearTimeout(timer); timer = null; }
          if (onAbort !== null && wait.signal) wait.signal.removeEventListener('abort', onAbort);
          onAbort = null;
        },
      };
      const cancel = (reason: string) => {
        if (waiter.settled) return;
        waiter.cleanup();
        void this.cancelQueued(input, reason).then((unknown) => {
          if (waiter.settled) return;
          this.settleError(waiter, unknown);
        });
      };
      onAbort = () => cancel('was cancelled');
      if (wait.signal) wait.signal.addEventListener('abort', onAbort, { once: true });
      if (wait.timeoutMs !== undefined) {
        const remaining = Math.max(0, startedAt + wait.timeoutMs - this.ports.now());
        timer = setTimeout(() => {
          timer = null;
          cancel('timed out');
        }, remaining);
        (timer as { unref?: () => void }).unref?.();
      }
      this.addWaiter(waiter);
      // 单个同步调用不存在可等待的后续输入，不能固定多等2ms；并发时保留合批窗口。
      const waitMs = this.activePublishers > 1 ? this.options.waitMs : 0;
      if (enqueued) {
        if (groupCount >= this.options.maxItems) this.scheduleGroup(input.groupId, 0);
        else this.scheduleGroup(input.groupId, waitMs);
      } else if (!this.groupDue.has(input.groupId)) {
        // 重启后的重复消息：若已有未决批次由恢复逻辑处理，否则按短等待重新调度。
        this.scheduleGroup(input.groupId, waitMs);
      }
    });
  }

  /**
   * 封批前取消：原子移除并明确未入队；已封批/已accepted：只结束本次等待，
   * 不移除批次成员，也不把它当作未发送。
   */
  private async cancelQueued(input: DurableBatchPublishInput, reason: string): Promise<AgMessageError> {
    const claim = this.claim;
    if (!claim) return unknownError(input, `${reason} after the client lost the durable batch writer`);
    try {
      const result = await this.store.cancelQueuedDurableMessage(
        this.ownerId, claim.generation, input.clientMessageId, this.ports.now(), this.options.claimLeaseMs,
      );
      if (result.cancelled) {
        const error = cancelledError(input, reason);
        for (const waiter of this.takeWaiters(input.clientMessageId)) this.settleError(waiter, error);
        this.kick();
        return error;
      }
      if (result.accepted) {
        const envelope = await this.store.loadOutbound(input.clientMessageId);
        if (envelope && (envelope.accepted || envelope.persisted)) {
          this.resolveAll(input.clientMessageId, receiptFromEnvelope(envelope));
          return unknownError(input, 'already accepted while cancelling');
        }
      }
      if (result.frozen) {
        return unknownError(input, `${reason} after the batch was frozen; the SDK continues recovery`);
      }
      const envelope = await this.store.loadOutbound(input.clientMessageId);
      if (envelope && (envelope.accepted || envelope.persisted)) {
        this.resolveAll(input.clientMessageId, receiptFromEnvelope(envelope));
        return unknownError(input, 'already accepted while cancelling');
      }
      return cancelledError(input, reason);
    } catch (cause) {
      if (isDurableBatchWriterStale(cause)) {
        this.loseClaim(claim.generation);
        return unknownError(input, `${reason} after the client lost the durable batch writer`);
      }
      if (isStorageError(cause)) {
        this.ports.report(toStorageReport(cause, 'cancelling a durable batch message failed'));
        return unknownError(input, `${reason} while local cancellation could not be proved`);
      }
      return unknownError(input, `${reason} while the queue state could not be proved`);
    }
  }

  private async cancelAfterEnqueue(
    input: DurableBatchPublishInput,
    reason: string,
  ): Promise<PublishReceipt> {
    const error = await this.cancelQueued(input, reason);
    throw error;
  }

  private addWaiter(waiter: PublishWaiter): void {
    const set = this.waiters.get(waiter.input.clientMessageId) ?? new Set<PublishWaiter>();
    set.add(waiter);
    this.waiters.set(waiter.input.clientMessageId, set);
  }

  private takeWaiters(clientMessageId: string): PublishWaiter[] {
    const set = this.waiters.get(clientMessageId);
    if (!set) return [];
    this.waiters.delete(clientMessageId);
    return [...set];
  }

  private settleError(waiter: PublishWaiter, error: AgMessageError): void {
    if (waiter.settled) return;
    waiter.settled = true;
    waiter.cleanup();
    waiter.reject(error);
  }

  private settleReceipt(waiter: PublishWaiter, receipt: PublishReceipt): void {
    if (waiter.settled) return;
    waiter.settled = true;
    waiter.cleanup();
    waiter.resolve(receipt);
  }

  private rejectAll(clientMessageId: string, error: AgMessageError): void {
    for (const waiter of this.takeWaiters(clientMessageId)) this.settleError(waiter, error);
  }

  private resolveAll(clientMessageId: string, receipt: PublishReceipt): void {
    for (const waiter of this.takeWaiters(clientMessageId)) this.settleReceipt(waiter, receipt);
  }

  private rejectGroupWaiters(groupId: string, error: AgMessageError): void {
    for (const [clientMessageId, set] of [...this.waiters]) {
      for (const waiter of [...set]) {
        if (waiter.input.groupId !== groupId) continue;
        set.delete(waiter);
        if (set.size === 0) this.waiters.delete(clientMessageId);
        const reason = error.message;
        this.settleError(waiter, unknownError(waiter.input, reason));
      }
    }
  }

  private resolveAccepted(record: DurableBatchRecord, items: DurableBatchResultItem[]): void {
    const serverIds = new Map(items.map(item => [item.clientMessageId, item.serverMessageId]));
    for (const item of record.items) {
      const serverMessageId = serverIds.get(item.clientMessageId);
      if (serverMessageId === undefined) continue;
      for (const waiter of this.takeWaiters(item.clientMessageId)) {
        this.settleReceipt(waiter, receiptFor(waiter.input, serverMessageId));
      }
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

function receiptFromEnvelope(envelope: OutboundEnvelope): PublishReceipt {
  return {
    groupId: envelope.groupId,
    conversationId: envelope.conversationId,
    clientMessageId: envelope.clientMessageId,
    serverMessageId: envelope.serverMessageId,
    deliveryClass: envelope.deliveryClass,
    seq: envelope.seq,
    persisted: envelope.persisted,
    state: envelope.persisted ? 'persisted' : (envelope.state as PublishReceipt['state'] || 'accepted'),
  };
}

function withBatchContext(error: AgMessageError, clientMessageId: string, groupId: string): AgMessageError {
  return agMessageError(error.code, error.message, {
    clientMessageId,
    groupId,
    retryable: error.retryable,
  });
}

function toStorageReport(
  cause: unknown,
  message: string,
  context: { groupId?: string; clientMessageId?: string; conversationId?: string } = {},
): AgMessageError {
  if (cause instanceof Error && 'code' in cause && isStorageError(cause)) {
    const error = cause as AgMessageError;
    return agMessageError(error.code, error.message, {
      groupId: context.groupId ?? error.groupId,
      clientMessageId: context.clientMessageId ?? error.clientMessageId,
      conversationId: context.conversationId ?? error.conversationId,
      storage: true,
    });
  }
  if (cause instanceof Error && 'code' in cause) return cause as AgMessageError;
  return agMessageError('INTERNAL', message, { ...context, cause, storage: isStorageError(cause) });
}

/** 供Client区分机器批量与普通publish；不扩展协议错误码集合。 */
export function isDurableBatchPublishEnvelope(envelope: OutboundEnvelope): boolean {
  return envelope.durableBatchState !== undefined || envelope.durableBatchSeq !== undefined;
}
