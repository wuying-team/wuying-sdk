import type { BusinessError as ErrorContract, Context, ErrorCode } from '../../../model/business';
export class BusinessError extends Error implements ErrorContract {
  constructor(public readonly code: ErrorCode, message: string,
    public readonly outcome: 'not_started' | 'confirmed' | 'unknown' = 'not_started',
    public readonly retryable = false, public readonly traceId?: string) { super(message); this.name = 'BusinessError'; }
}
export function fail(code: ErrorCode, message: string): never { throw new BusinessError(code, message); }
export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('INVALID_ARGUMENT', 'Expected an object');
  return value as Record<string, unknown>;
}
export function text(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) fail('INVALID_ARGUMENT', `${name} is required`);
  return value;
}
export function fields(value: unknown, allowed: string[], required: string[] = []): Record<string, unknown> {
  const r = record(value);
  if (Object.keys(r).some(k => !allowed.includes(k))) fail('INVALID_ARGUMENT', 'Unknown request field');
  for (const k of required) text(r[k], k);
  return r;
}
export function int64(value: unknown): string {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value) || BigInt(value) > 18446744073709551615n) fail('PROTOCOL_ERROR', 'Invalid unsigned int64');
  return value;
}
export function sortKey(value: unknown): string { return int64(value).padStart(20, '0'); }
export function compare(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0; }
export function uuid(): string { return globalThis.crypto.randomUUID(); }
export function clone<T>(v: T): T { return structuredClone(v); }
export function canonical(v: unknown): string {
  if (v === undefined) return 'null';
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
export class Lifetime {
  readonly controller = new AbortController();
  get closed() { return this.controller.signal.aborted; }
  check() { if (this.closed) fail('CLIENT_CLOSED', 'Client is closed'); }
  close() { this.controller.abort(); }
}
/** Local wait only: never forwards a caller abort to a transport operation. */
export async function wait<T>(task: Promise<T>, ctx: Context, lifetime: Lifetime, unknown = false): Promise<T> {
  // The caller may already have started task before its local wait is rejected.
  void task.catch(() => {});
  lifetime.check();
  const ms = ctx.timeout ?? 30_000;
  if (!Number.isFinite(ms) || ms < 1 || ms > 3_600_000) fail('INVALID_ARGUMENT', 'Invalid remaining timeout');
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const finish = (fn: () => void) => { if (done) return; done = true; clearTimeout(timer); ctx.signal?.removeEventListener('abort', abort); lifetime.controller.signal.removeEventListener('abort', close); fn(); };
    const error = (code: ErrorCode) => new BusinessError(code, code, unknown ? 'unknown' : 'not_started', false, ctx.traceId);
    const abort = () => finish(() => reject(error('CANCELLED')));
    const close = () => finish(() => reject(error('CLIENT_CLOSED')));
    const timer = setTimeout(() => finish(() => reject(error(unknown ? 'OUTCOME_UNKNOWN' : 'TIMEOUT'))), ms);
    ctx.signal?.addEventListener('abort', abort, { once: true });
    lifetime.controller.signal.addEventListener('abort', close, { once: true });
    if (ctx.signal?.aborted) abort();
    if (lifetime.closed) close();
    task.then(v => finish(() => resolve(v)), e => finish(() => reject(e)));
  });
}
export function context(ctx: Context, stream = false): Context {
  fields(ctx, ['signal', 'timeout', 'traceId']);
  const timeout = ctx.timeout ?? (stream ? 600_000 : 30_000);
  if (!Number.isFinite(timeout) || timeout < 1000 || timeout > (stream ? 3_600_000 : 120_000)) fail('INVALID_ARGUMENT', 'timeout is outside the supported millisecond range');
  if (ctx.signal !== undefined && !(ctx.signal instanceof AbortSignal)) fail('INVALID_ARGUMENT', 'Invalid AbortSignal');
  if (ctx.traceId !== undefined) text(ctx.traceId, 'traceId');
  return { ...ctx, timeout, traceId: ctx.traceId ?? uuid() };
}
export class Bus<T = undefined> {
  private listeners = new Set<(event?: T) => void>();
  subscribe(fn: (event?: T) => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  emit(event?: T) { for (const fn of [...this.listeners]) { try { fn(event); } catch { /* consumer isolation */ } } }
  clear() { this.listeners.clear(); }
}
