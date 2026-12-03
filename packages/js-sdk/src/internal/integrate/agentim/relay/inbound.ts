/**
 * Inbound delivery registry (receiver side).
 *
 * Keying rules from doc 05 §3 / §7.4:
 *  - the primary key is the server-assigned `deliveryId`;
 *  - `(requesterUserId, requestId)` is cross-referenced, because a `requestId`
 *    is only unique per sender and a request can legitimately be redelivered to
 *    a new session under a new `deliveryId`;
 *  - a duplicate delivery with the same payload fingerprint never re-enters the
 *    business handler and re-sends the identical response instead;
 *  - a duplicate delivery for the same `deliveryId` with a different payload is
 *    a protocol error;
 *  - `delivery_release` is sent only after the local inbound slot has actually
 *    been released (including handler failure), at most once per deliveryId;
 *  - 未同时协商 server_once_v1/session_seq_v1 或来源无凭据时保留原按窗口防重规则；缓存满时显式拒收；
 *  - 双协商且每条携带源凭据后，IM负责同一投递最多入目标会话一次，热表只保留在途与待确认记录，
 *    完成记录不会累计形成准入上限。它不承诺对任意人工注入的旧帧永久防重。
 */

import type { RelayMode, TimeoutPolicy } from './types';
import type { DeliveryFrame, ResponseFrame } from './protocol';

export interface InboundDeliveryInput {
  deliveryId: string;
  requestId: string;
  requesterUserId: string;
  groupId: string;
  mode: RelayMode;
  timeoutPolicy: TimeoutPolicy | null;
  /** Frozen business deadline in server milliseconds (sync only). */
  deadlineAt: number | null;
  persist: boolean;
  allowHistoryPull: boolean;
  /** Local fingerprint of the immutable request content. */
  payloadHash: string;
  /** Server milliseconds when the delivery was accepted. */
  acceptedAt: number;
  /** Local monotonic milliseconds when this process saw the delivery. */
  receivedAtMono: number;
  /** The decoded delivery frame, kept so a queued record can be started later. */
  sourceFrame: DeliveryFrame;
  /** 本次投递所属连接代际；旧回调不得向新连接写入。 */
  generation?: number;
}

export type InboundRecordState = 'queued' | 'running' | 'completed';

export interface InboundRecord {
  readonly deliveryId: string;
  readonly requestId: string;
  readonly requesterUserId: string;
  readonly groupId: string;
  readonly mode: RelayMode;
  readonly timeoutPolicy: TimeoutPolicy | null;
  readonly deadlineAt: number | null;
  readonly persist: boolean;
  readonly allowHistoryPull: boolean;
  readonly payloadHash: string;
  readonly acceptedAt: number;
  readonly receivedAtMono: number;
  /** Immutable delivery frame (kept for queued dispatch). */
  readonly sourceFrame: DeliveryFrame;
  readonly generation: number;
  /** 仅服务端协商一次投递后，完成记录才允许立即移出热表。 */
  readonly serverOnce: boolean;
  state: InboundRecordState;
  /** 回调结束与回包确认是两份独立额度，均只归还一次。 */
  handlerFinished: boolean;
  /** Last response written for this delivery content, replayed on duplicates. */
  response: ResponseFrame | null;
  cancelRequested: boolean;
  /** Local inbound slot returned exactly once. */
  slotReleased: boolean;
  /** A `delivery_release` frame was written for this record's deliveryId. */
  releaseSent: boolean;
  /** Local dedup lifetime end (monotonic). */
  dedupUntilMono: number;
  controller: AbortController | null;
  /** Delivery ids that share this content (cross-session redelivery). */
  readonly aliases: Set<string>;
}

export type InboundDecision =
  | { kind: 'start'; record: InboundRecord }
  | { kind: 'queued'; record: InboundRecord }
  | { kind: 'duplicate-running'; record: InboundRecord }
  | { kind: 'duplicate-completed'; record: InboundRecord }
  | { kind: 'conflict'; record: InboundRecord | null }
  | { kind: 'overloaded' };

export interface InboundRegistryOptions {
  /** Bounded concurrent business handlers (default 8, max 64). */
  concurrency: number;
  /** Queue + running capacity (default 64). */
  capacity: number;
  /** Local dedup cache bound (default 1024). */
  dedupMax: number;
  /** Local dedup lifetime, aligned with the server request dedup window (24h). */
  dedupTtlMs: number;
  monotonicNow: () => number;
}

export class InboundRegistry {
  private readonly options: InboundRegistryOptions;
  private readonly byDelivery = new Map<string, InboundRecord>();
  private readonly bySenderRequest = new Map<string, InboundRecord>();
  private readonly queued: InboundRecord[] = [];
  private running = 0;
  private active = 0;
  private serverOnce = false;
  /** 旧来源记录单独计数，不让它们挡住带凭据的新来源；真实在途仍共用capacity。 */
  private legacyEntries = 0;

  /** enabled须代表每条连接双能力均已协商，不能凭SDK版本或单个旧mode推定。 */
  setServerOnce(enabled: boolean): void { this.serverOnce = enabled; }

  constructor(options: InboundRegistryOptions) {
    this.options = options;
  }

  get activeCount(): number { return this.active; }

  get runningCount(): number {
    return this.running;
  }

  get queuedCount(): number {
    return this.queued.length;
  }

  get size(): number {
    return this.byDelivery.size;
  }

  private senderKey(requesterUserId: string, requestId: string): string {
    // Length-prefixed so ids cannot be glued into an ambiguous key.
    return `${requesterUserId.length}:${requesterUserId}\u0000${requestId}`;
  }

  /** Decide what to do with an inbound delivery, without running any business code. */
  begin(input: InboundDeliveryInput): InboundDecision {
    this.prune();

    // 同一接收会话也可能混入旧来源；双协商只是必要条件，逐条凭据才可安全回收。
    const safeToForget = this.serverOnce && input.sourceFrame.requestFence !== undefined;
    const sameFence = (record: InboundRecord): boolean => {
      const left = record.sourceFrame.requestFence, right = input.sourceFrame.requestFence;
      return left === undefined ? right === undefined
        : right !== undefined && left.sessionId === right.sessionId && left.sequence === right.sequence;
    };
    const exact = this.byDelivery.get(input.deliveryId);
    if (exact) {
      exact.aliases.add(input.deliveryId);
      if (exact.payloadHash !== input.payloadHash || !sameFence(exact)) return { kind: 'conflict', record: exact };
      if (exact.state === 'completed') return { kind: 'duplicate-completed', record: exact };
      return { kind: 'duplicate-running', record: exact };
    }

    const shared = this.bySenderRequest.get(this.senderKey(input.requesterUserId, input.requestId));
    if (shared) {
      if (shared.payloadHash !== input.payloadHash || !sameFence(shared)) return { kind: 'conflict', record: shared };
      shared.aliases.add(input.deliveryId);
      return shared.state === 'completed'
        ? { kind: 'duplicate-completed', record: shared }
        : { kind: 'duplicate-running', record: shared };
    }

    if (!safeToForget && this.legacyEntries >= this.options.dedupMax) return { kind: 'overloaded' };
    if (this.active >= this.options.capacity) return { kind: 'overloaded' };

    const record: InboundRecord = {
      deliveryId: input.deliveryId,
      requestId: input.requestId,
      requesterUserId: input.requesterUserId,
      groupId: input.groupId,
      mode: input.mode,
      timeoutPolicy: input.timeoutPolicy,
      deadlineAt: input.deadlineAt,
      persist: input.persist,
      allowHistoryPull: input.allowHistoryPull,
      payloadHash: input.payloadHash,
      acceptedAt: input.acceptedAt,
      receivedAtMono: input.receivedAtMono,
      sourceFrame: input.sourceFrame,
      generation: input.generation ?? 0,
      serverOnce: safeToForget,
      state: 'queued',
      handlerFinished: false,
      response: null,
      cancelRequested: false,
      slotReleased: false,
      releaseSent: false,
      dedupUntilMono: input.receivedAtMono + this.options.dedupTtlMs,
      controller: null,
      aliases: new Set([input.deliveryId]),
    };
    this.active += 1;
    this.byDelivery.set(record.deliveryId, record);
    if (!record.serverOnce) this.legacyEntries += 1;
    this.bySenderRequest.set(this.senderKey(record.requesterUserId, record.requestId), record);

    if (this.running < this.options.concurrency) return { kind: 'start', record: this.markRunning(record) };
    this.queued.push(record);
    return { kind: 'queued', record };
  }

  /** Mark the record as running and bind its cancellation signal. */
  markRunning(record: InboundRecord): InboundRecord {
    if (record.state === 'queued') {
      const index = this.queued.indexOf(record);
      if (index >= 0) this.queued.splice(index, 1);
      record.state = 'running';
      this.running += 1;
    }
    if (!record.controller) record.controller = new AbortController();
    return record;
  }

  /** 确认等待结束后归还总在途额度；尚未释放的执行槽一并收尾。 */
  complete(record: InboundRecord, response: ResponseFrame | null): InboundRecord | null {
    if (record.state === 'completed') return null;
    if (record.state === 'running' && !record.handlerFinished) this.running -= 1;
    record.handlerFinished = true;
    this.active -= 1;
    record.state = 'completed';
    if (response) record.response = response;
    // once 模式下历史防重由 IM 的不可逆投递 CAS 承担；只保留真实在途记录。
    if (record.serverOnce) this.forget(record);
    return this.takeNextQueued();
  }

  /** 仅释放业务执行槽；总在途、正文和防重关联仍保留到回包确认结束。 */
  finishHandler(record: InboundRecord): InboundRecord | null {
    if (record.state !== 'running' || record.handlerFinished) return null;
    record.handlerFinished = true;
    this.running -= 1;
    return this.takeNextQueued();
  }

  /** 只删除当前记录本身，旧代际的完成回调不能误删新的同名记录。 */
  private forget(record: InboundRecord): void {
    if (this.byDelivery.get(record.deliveryId) === record) {
      this.byDelivery.delete(record.deliveryId);
      if (!record.serverOnce) this.legacyEntries -= 1;
    }
    const key = this.senderKey(record.requesterUserId, record.requestId);
    if (this.bySenderRequest.get(key) === record) this.bySenderRequest.delete(key);
  }

  /** Next queued delivery to run, honoring the concurrency bound. */
  takeNextQueued(): InboundRecord | null {
    if (this.running >= this.options.concurrency) return null;
    const next = this.queued.shift();
    if (!next) return null;
    return this.markRunning(next);
  }

  /**
   * Return the local inbound slot for a record. Returns true only for the first
   * call, so the caller sends exactly one `delivery_release` per deliveryId and
   * only after the local slot is really free.
   */
  releaseSlot(record: InboundRecord): boolean {
    if (record.slotReleased) return false;
    record.slotReleased = true;
    return true;
  }

  markReleaseSent(record: InboundRecord): void {
    record.releaseSent = true;
  }

  /** Look up a record by its primary deliveryId. */
  get(deliveryId: string): InboundRecord | undefined {
    return this.byDelivery.get(deliveryId);
  }

  /** Remember the response written for a delivery so a duplicate can resend it verbatim. */
  setResponse(deliveryId: string, response: ResponseFrame): void {
    const record = this.byDelivery.get(deliveryId);
    if (record) record.response = response;
  }

  /** Request cancellation of the running handler for a delivery. */
  requestCancel(deliveryId: string): InboundRecord | null {
    const record = this.byDelivery.get(deliveryId) ?? null;
    if (!record) return null;
    record.cancelRequested = true;
    record.controller?.abort();
    return record;
  }

  /** Kill all running handlers (client close): local waiters stop, business may not. */
  abortAll(): void {
    for (const record of this.byDelivery.values()) record.controller?.abort();
  }

  /** Drop dedup entries whose window has passed. */
  prune(): void {
    const now = this.options.monotonicNow();
    for (const [deliveryId, record] of this.byDelivery) {
      if (record.state !== 'completed') continue;
      if (record.dedupUntilMono > now) continue;
      this.forget(record);
    }
  }
}
