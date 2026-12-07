/** 在途请求与已结算请求的轻量关联；受理窗口和回包预算由同一登记处管理。 */

import { RelayError } from './errors';
import { utf8ByteLength } from './canonical';
import { OutboundBudget, OUTBOUND_BUDGET_LIMITS } from './outbound-budget';
import type {
  Acceptance, CancelAckState, CancelState, RelayMode, RelayResult, RetryEnvelope, SendReceipt, TimeoutPolicy,
} from './types';
import type { RequestFrame } from './protocol';

export interface PendingOutboundRecord {
  /** 只绑定逻辑回包地址与冻结期限，不保存恢复 Token。 */
  readonly memoryEndpointId?: string;
  readonly rootDeadlineMono?: number;
  memoryRequestExpiresAt?: number;
  memoryReplyExpiresAt?: number;
  readonly requestId: string;
  /** 原始不可变请求帧。 */
  readonly frame: RequestFrame;
  /** 可保存的重试材料，保留原身份、期限及载荷，不含 Token。 */
  readonly retryEnvelope: RetryEnvelope;
  readonly mode: RelayMode;
  readonly timeoutMs: number | null;
  readonly timeoutPolicy: TimeoutPolicy | null;
  /** 发起请求的本地单调时间。 */
  readonly sentAtMono: number;
  acceptance: Acceptance;
  cancelState: CancelState;
  cancelAckState: CancelAckState | null;
  groupId: string | null;
  deliveryId: string | null;
  dedupExpiresAt: number | null;
  /** 沿用现有 ACK 截止时间估算，不由预算逻辑重置期限。 */
  deadlineMono: number | null;
  /** 首个终态生效，后续帧不能重写结果。 */
  settled: boolean;
  /** 仅用于本地诊断的结算原因。 */
  settleReason: string | null;
  /** Promise 与计时器由客户端管理。 */
  resolve: ((value: RelayResult | SendReceipt) => void) | null;
  reject: ((error: RelayError) => void) | null;
}

export class PendingOutboundRegistry {
  private readonly budget = new OutboundBudget();
  private readonly active = new Map<string, PendingOutboundRecord>();
  private readonly staged = new Map<string, object>();
  /** 最多保留有限条已结算元数据，支持晚回包通知，不重复结算。 */
  private readonly settled = new Map<string, PendingOutboundRecord>();
  private readonly maxSettled: number;
  private readonly lateMemory = new Map<string, { record: PendingOutboundRecord; lease: object; timer: ReturnType<typeof setTimeout> }>();

  constructor(maxSettled = 512) {
    this.maxSettled = maxSettled;
  }

  get size(): number {
    return this.active.size;
  }

  get settledSize(): number {
    return this.settled.size;
  }

  add(record: PendingOutboundRecord, generation = 0, isRetry = false): void {
    if (this.active.has(record.requestId) || this.settled.has(record.requestId) || this.lateMemory.has(record.requestId) || this.staged.has(record.requestId)) {
      throw new RelayError({
        code: 'REQUEST_CONFLICT',
        message: `requestId ${record.requestId} is already used by this client`,
        requestId: record.requestId,
      });
    }
    // Node 保留 frame 与 retryEnvelope 两份 JSON 快照，分别按编码字节计费。
    const bytes = utf8ByteLength(JSON.stringify(record.frame.data)) + utf8ByteLength(JSON.stringify(record.retryEnvelope.data))
      + OUTBOUND_BUDGET_LIMITS.metadataBytes;
    try {
      this.budget.reserve(record, record.mode, record.frame.targetUserId, generation, bytes);
    } catch (error) {
      if (!(error instanceof RelayError)) throw error;
      throw new RelayError({
        code: error.code, message: error.message, requestId: record.requestId,
        acceptance: isRetry ? 'unknown' : 'not_accepted',
        execution: isRetry ? 'unknown' : 'not_started', retryEnvelope: record.retryEnvelope,
      });
    }
    this.active.set(record.requestId, record);
  }

  /** 端点轮换期间的调用也占同一份条数、字节与未确认预算。 */
  stage(requestId: string, mode: RelayMode, target: string, generation: number, bytes: number): () => void {
    if (this.find(requestId) || this.staged.has(requestId)) throw new RelayError({ code: 'REQUEST_CONFLICT', message: 'requestId is already retained', requestId });
    const lease = {};
    this.budget.reserve(lease, mode, target, generation, bytes);
    this.staged.set(requestId, lease);
    return () => { this.budget.release(lease); this.staged.delete(requestId); };
  }

  get waitingForRotation(): number { return this.active.size + this.lateMemory.size; }

  get(requestId: string): PendingOutboundRecord | undefined {
    return this.active.get(requestId);
  }

  /** 查找在途或最近结算的关联，用于原有晚回包语义。 */
  find(requestId: string): PendingOutboundRecord | undefined {
    return this.active.get(requestId) ?? this.lateMemory.get(requestId)?.record ?? this.settled.get(requestId);
  }

  /** 只有首次终态可以结算及归还预算；重复帧不会再次扣减计数。 */
  settle(requestId: string, reason: string, serverNow = Date.now()): boolean {
    const record = this.active.get(requestId);
    if (!record) return false;
    record.settled = true;
    record.settleReason = reason;
    this.active.delete(requestId);
    // 晚通知只需身份及终态元数据；复制后丢弃正文与闭包，不修改调用方持有的重试信封。
    const remembered: PendingOutboundRecord = {
      ...record,
      frame: { ...record.frame, data: null },
      retryEnvelope: { ...record.retryEnvelope, data: null },
      resolve: null, reject: null,
    };
    const keepUntil = record.memoryReplyExpiresAt ?? 0;
    if (record.memoryEndpointId && keepUntil > serverNow && ['aborted', 'deadline', 'accept-timeout', 'error-frame'].includes(reason)) {
      this.budget.retainMetadata(record);
      // 计时器只保留小型配额句柄，不能通过闭包继续持有请求正文。
      const lease = {};
      this.budget.transfer(record, lease);
      const timer = setTimeout(() => this.releaseLate(requestId), Math.min(keepUntil - serverNow, 2147483647));
      (timer as { unref?: () => void }).unref?.();
      this.lateMemory.set(requestId, { record: remembered, lease, timer });
    } else {
      this.budget.release(record);
      this.settled.set(requestId, remembered);
    }
    while (this.settled.size > this.maxSettled) {
      const oldest = this.settled.keys().next();
      if (oldest.done) break;
      this.settled.delete(oldest.value);
    }
    return true;
  }

  /** 清除未进入传输的请求，允许原有本地失败后的 ID 复用。 */
  discard(requestId: string): void {
    const record = this.active.get(requestId);
    if (record) this.budget.release(record);
    this.active.delete(requestId);
  }

  // 同步 ACK 只归还发送额度，不能结算业务 Promise 或释放回包关联。
  acknowledge(requestId: string): void {
    const record = this.active.get(requestId);
    if (record) this.budget.releaseAdmission(record);
  }

  disconnect(generation: number): void {
    this.budget.disconnect(generation);
  }

  // 内部只读快照，供预算回归校验；不新增业务接入要求。
  budgetSnapshot() {
    return this.budget.snapshot();
  }

  private releaseLate(requestId: string): void {
    const held = this.lateMemory.get(requestId);
    if (!held) return;
    clearTimeout(held.timer);
    this.budget.release(held.lease);
    this.lateMemory.delete(requestId);
  }

  dropMemoryEndpoint(endpoint: string): void {
    for (const [id, held] of this.lateMemory) if (held.record.memoryEndpointId === endpoint) this.releaseLate(id);
    for (const [id, record] of this.settled) if (record.memoryEndpointId === endpoint) this.settled.delete(id);
  }

  activeRecords(): PendingOutboundRecord[] {
    return [...this.active.values()];
  }

  clear(): PendingOutboundRecord[] {
    const records = [...this.active.values()];
    for (const record of records) this.budget.release(record);
    for (const id of this.lateMemory.keys()) this.releaseLate(id);
    for (const lease of this.staged.values()) this.budget.release(lease);
    this.staged.clear();
    this.active.clear();
    this.settled.clear();
    return records;
  }
}
