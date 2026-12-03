type Ref = {runtimeId: string; conversationId: string};
type Source = 'observer' | 'stream' | 'turn_read';
const codes = new Set(['SYNC_NOT_READY', 'TIMEOUT', 'RUNTIME_OFFLINE', 'STORAGE_UNAVAILABLE', 'CURSOR_EXPIRED',
  'PROTOCOL_ERROR', 'UNSUPPORTED', 'OUTCOME_UNKNOWN', 'UNAUTHENTICATED', 'FORBIDDEN', 'CLIENT_CLOSED', 'CANCELLED', 'NOT_FOUND']);
const revoked = new Set(['UNAUTHENTICATED', 'FORBIDDEN', 'CLIENT_CLOSED', 'CANCELLED']);
type Note = Ref & {epoch: number; turnId: string; source: Source; errorCode: string; observedAt: number; windowAt: number; readbacks: number};

/** Rendering-loss notification only. It never declares a failed Agent/Turn or
 * retries input. SDK owns reconnect/sync; the original Shell owns read rebases. */
export class NativeRecoverySignals {
  private readonly notes = new Map<string, Note>();
  private readonly pending = new Map<string, {epoch: number; signal?: AbortSignal}>();
  private lastReadbackAt?: number;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(private readonly deps: {assertEpoch(epoch: number): void; readback(conversationId: string): void}) {}
  reset() { this.notes.clear(); this.pending.clear(); clearTimeout(this.timer); this.timer = undefined; this.lastReadbackAt = undefined; }
  inspect(epoch: number) {
    const now = Date.now();
    for (const [key, note] of this.notes) if (note.epoch !== epoch || now - note.observedAt >= 300_000) {this.notes.delete(key); this.pending.delete(key);}
    return [...this.notes.values()].map(({epoch: _epoch, observedAt, windowAt: _windowAt, ...note}) => ({...note, ageMs: Math.max(0, now - observedAt)}));
  }
  report(epoch: number, ref: Ref, turnId: string, source: Source, error: unknown, signal?: AbortSignal) {
    this.deps.assertEpoch(epoch);
    if ([ref.runtimeId, ref.conversationId, turnId].some(id => !id || id.length > 256)) return;
    const key = JSON.stringify([epoch, ref.runtimeId, ref.conversationId, turnId]);
    if (signal?.aborted) {this.pending.delete(key); this.schedule(); return;}
    this.inspect(epoch);
    const raw = error && typeof error === 'object' ? (error as {code?: unknown}).code : undefined;
    const errorCode = typeof raw === 'string' && codes.has(raw) ? raw : 'UNKNOWN';
    const now = Date.now();
    const previous = this.notes.get(key);
    if (!previous && this.notes.size >= 32) {const oldest = this.notes.keys().next().value!; this.notes.delete(oldest); this.pending.delete(oldest);}
    const sameWindow = previous && now - previous.windowAt < 60_000;
    const readbacks = sameWindow ? previous.readbacks : 0;
    this.notes.set(key, {...ref, epoch, turnId, source, errorCode, observedAt: now,
      windowAt: sameWindow ? previous.windowAt : now, readbacks});
    if (revoked.has(errorCode) || readbacks >= 3) this.pending.delete(key);
    else this.pending.set(key, {epoch, signal});
    this.schedule();
  }
  private schedule() {
    if (!this.pending.size) {clearTimeout(this.timer); this.timer = undefined; return;}
    if (this.timer !== undefined) return;
    const delay = this.lastReadbackAt === undefined ? 0 : Math.max(0, this.lastReadbackAt + 1000 - Date.now());
    if (!delay) this.pump();
    else this.timer = setTimeout(() => {this.timer = undefined; this.pump();}, delay);
  }
  private pump() {
    for (const [key, pending] of this.pending) {
      this.pending.delete(key);
      const note = this.notes.get(key);
      if (!note || note.epoch !== pending.epoch || pending.signal?.aborted || revoked.has(note.errorCode) || note.readbacks >= 3) continue;
      try {this.deps.assertEpoch(pending.epoch);} catch {continue;}
      this.lastReadbackAt = Date.now();
      note.readbacks++;
      // Renderer callback failures cannot become input retries or unhandled timers.
      try {this.deps.readback(note.conversationId);} catch {}
      break;
    }
    this.schedule();
  }
}
