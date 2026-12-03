import { RelayError } from './errors';
import type { RelayMode } from './types';

// 与 Go SDK 保持相同上限；字节表示 SDK 保留的 JSON 载荷预算，不等同进程堆大小。
export const OUTBOUND_BUDGET_LIMITS = {
  unacknowledgedPerMode: 64,
  waitersPerTarget: 1024,
  waitersPerClient: 4096,
  bytesPerTarget: 32 * 1024 * 1024,
  bytesPerClient: 64 * 1024 * 1024,
  metadataBytes: 1024,
} as const;

interface AdmissionWindow {
  generation: number;
  sync: number;
  async: number;
  closed: boolean;
}
interface Reservation {
  window: AdmissionWindow;
  mode: RelayMode;
  target: string;
  bytes: number;
  admissionHeld: boolean;
}
interface Usage { count: number; bytes: number }

// 预算只归属于原记录和原连接代次；ACK、终态和断线可以重复到达但不能重复归还。
export class OutboundBudget {
  private window: AdmissionWindow | null = null;
  private readonly reservations = new WeakMap<object, Reservation>();
  private readonly targets = new Map<string, Usage>();
  private count = 0;
  private bytes = 0;

  reserve(key: object, mode: RelayMode, target: string, generation: number, bytes: number): void {
    // retry 信封可能来自普通 JavaScript，不能只依赖 TypeScript 联合类型。
    if (mode !== 'sync' && mode !== 'async') throw new RelayError({ code: 'INVALID_ARGUMENT', message: 'invalid outbound mode' });
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error('invalid outbound budget size');
    if (this.reservations.has(key)) throw new Error('outbound record already reserved');
    const window = this.window?.generation === generation && !this.window.closed
      ? this.window : { generation, sync: 0, async: 0, closed: false };
    const usage = this.targets.get(target) ?? { count: 0, bytes: 0 };
    const limit = OUTBOUND_BUDGET_LIMITS;
    // 所有检查通过后才同时预留，失败不改变任何计数或留下空目标条目。
    if (window[mode] >= limit.unacknowledgedPerMode) this.busy('too many unacknowledged requests');
    if (usage.count >= limit.waitersPerTarget) this.busy('target reply waiter budget exhausted');
    if (bytes > limit.bytesPerTarget - usage.bytes) this.busy('target reply memory budget exhausted');
    if (this.count >= limit.waitersPerClient) this.busy('client reply waiter budget exhausted');
    if (bytes > limit.bytesPerClient - this.bytes) this.busy('client reply memory budget exhausted');
    this.window = window;
    window[mode] += 1;
    usage.count += 1;
    usage.bytes += bytes;
    this.targets.set(target, usage);
    this.count += 1;
    this.bytes += bytes;
    this.reservations.set(key, { window, mode, target, bytes, admissionHeld: true });
  }

  releaseAdmission(key: object): void {
    const reservation = this.reservations.get(key);
    if (!reservation?.admissionHeld) return;
    reservation.admissionHeld = false;
    if (!reservation.window.closed) reservation.window[reservation.mode] -= 1;
  }

  transfer(from: object, to: object): void {
    const reservation = this.reservations.get(from);
    if (!reservation || this.reservations.has(to)) throw new Error('invalid budget lease transfer');
    this.reservations.delete(from);
    this.reservations.set(to, reservation);
  }

  /** 本地等待结束后，仅为有期限的晚回包关联保留元数据配额。 */
  retainMetadata(key: object): void {
    const reservation = this.reservations.get(key);
    if (!reservation) return;
    this.releaseAdmission(key);
    const released = Math.max(0, reservation.bytes - OUTBOUND_BUDGET_LIMITS.metadataBytes);
    reservation.bytes -= released;
    this.targets.get(reservation.target)!.bytes -= released;
    this.bytes -= released;
  }

  release(key: object): void {
    const reservation = this.reservations.get(key);
    if (!reservation) return;
    this.releaseAdmission(key);
    this.reservations.delete(key);
    const usage = this.targets.get(reservation.target)!;
    usage.count -= 1;
    usage.bytes -= reservation.bytes;
    if (usage.count === 0) this.targets.delete(reservation.target);
    this.count -= 1;
    this.bytes -= reservation.bytes;
  }

  // Node 原有断线语义是保留业务等待；只清退旧连接窗口，回包预算仍由原记录持有。
  disconnect(generation: number): void {
    if (this.window?.generation !== generation) return;
    this.window.closed = true;
    this.window.sync = this.window.async = 0;
    this.window = null;
  }

  snapshot() {
    return {
      pendingSyncAdmission: this.window?.sync ?? 0,
      pendingAsyncAdmission: this.window?.async ?? 0,
      replyWaiters: this.count,
      retainedReplyBytes: this.bytes,
      targets: this.targets.size,
    };
  }

  private busy(message: string): never {
    throw new RelayError({ code: 'BUSY', message });
  }
}
