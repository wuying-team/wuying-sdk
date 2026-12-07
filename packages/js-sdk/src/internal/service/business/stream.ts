import type * as M from '../../../model/business';
import { BusinessError, canonical, context } from './common';
import { Service } from './service';
function deferred<T>() { let resolve!: (v: T) => void, reject!: (e: unknown) => void; const promise = new Promise<T>((r, j) => { resolve = r; reject = j; }); void promise.catch(() => {}); return { promise, resolve, reject }; }
export class Stream implements M.MessageStream {
  private admission = deferred<M.MessageAccepted>();
  private completion = deferred<M.Turn & { state: 'completed' | 'cancelled' | 'interrupted' }>();
  readonly accepted = this.admission.promise;
  readonly result = this.completion.promise;
  private queue: M.StreamChunk[] = [];
  private queuedBytes = 0;
  private waiting?: ReturnType<typeof deferred<IteratorResult<M.StreamChunk>>>;
  private ended = false;
  private error?: unknown;
  private subscription?: M.Subscription;
  private handle?: M.MessageAccepted;
  private timer: ReturnType<typeof setTimeout>;
  private ctx: M.Context;
  private onAbort: () => void;
  constructor(private service: Service, req: M.SendRequest,
    send: (ctx: M.Context) => Promise<M.MessageAccepted>, private stop: (ctx: M.Context, turnId: string) => Promise<{ state: 'requested' | 'cancelled' | 'already_finished' }>, ctx: M.Context) {
    this.ctx = context(ctx, true);
    this.timer = setTimeout(() => this.finish(new BusinessError('TIMEOUT', 'Stream wait expired', 'unknown')), this.ctx.timeout);
    this.onAbort = () => this.finish(new BusinessError('CANCELLED', 'Stream wait aborted', 'unknown'));
    this.ctx.signal?.addEventListener('abort', this.onAbort, { once: true });
    this.service.life.controller.signal.addEventListener('abort', this.onAbort, { once: true });
    if (this.ctx.signal?.aborted) { this.onAbort(); return; }
    void this.start(req, send).catch(e => this.finish(e));
  }
  private async start(req: M.SendRequest, send: (ctx: M.Context) => Promise<M.MessageAccepted>) {
    let signature = '';
    const subscription = await this.service.observe({ signal: this.ctx.signal }, req, v => ({
      messages: this.handle ? v.messages.filter(m => m.conversationId === req.conversationId && m.turnId === this.handle!.turnId) : [],
      turn: this.handle ? v.turns.find(t => t.conversationId === req.conversationId && t.turnId === this.handle!.turnId) : undefined,
    }), {
      onSnapshot: snap => {
        const next = canonical(snap.data); if (next === signature || this.ended) return; signature = next;
        for (const message of snap.data.messages) this.push({ kind: 'message', message });
        const turn = snap.data.turn;
        if (turn) {
          this.push({ kind: 'turn', turn });
          if (turn.state === 'failed') this.finish(new BusinessError('BUSINESS_REJECTED', 'Agent execution failed', 'confirmed'));
          else if (turn.state === 'completed' || turn.state === 'cancelled' || turn.state === 'interrupted') { this.completion.resolve(turn as M.Turn & { state: 'completed' | 'cancelled' | 'interrupted' }); this.finish(); }
        }
      }, onError: e => this.finish(e),
    });
    if (this.ended) { subscription.unsubscribe(); return; }
    this.subscription = subscription;
    this.handle = await send({ ...this.ctx, timeout: Math.min(30_000, this.ctx.timeout!) });
    if (this.ended) return;
    this.admission.resolve(this.handle); this.service.replica.bus.emit();
  }
  private push(chunk: M.StreamChunk) {
    if (this.ended) return;
    if (this.waiting) { this.waiting.resolve({ value: chunk, done: false }); this.waiting = undefined; return; }
    const bytes = new TextEncoder().encode(canonical(chunk)).byteLength;
    if (this.queue.length >= 256 || this.queuedBytes + bytes > 1_048_576) { this.finish(new BusinessError('STORAGE_UNAVAILABLE', 'Stream consumer is too slow')); return; }
    this.queue.push(chunk); this.queuedBytes += bytes;
  }
  private finish(error?: unknown) {
    if (this.ended) return; this.ended = true; this.error = error;
    clearTimeout(this.timer); this.ctx.signal?.removeEventListener('abort', this.onAbort); this.service.life.controller.signal.removeEventListener('abort', this.onAbort); this.subscription?.unsubscribe();
    if (error) { this.admission.reject(error); this.completion.reject(error); this.queue = []; this.queuedBytes = 0; this.waiting?.reject(error); }
    else this.waiting?.resolve({ value: undefined, done: true });
    this.waiting = undefined;
  }
  async cancel(ctx: M.Context = {}) { const handle = await this.accepted; return this.stop(ctx, handle.turnId); }
  [Symbol.asyncIterator](): AsyncIterator<M.StreamChunk> {
    return {
      next: () => {
        if (this.queue.length) { const value = this.queue.shift()!; this.queuedBytes -= new TextEncoder().encode(canonical(value)).byteLength; return Promise.resolve({ value, done: false }); }
        if (this.ended) return this.error ? Promise.reject(this.error) : Promise.resolve({ value: undefined, done: true });
        if (this.waiting) return Promise.reject(new BusinessError('INVALID_ARGUMENT', 'Only one stream consumer is allowed'));
        this.waiting = deferred<IteratorResult<M.StreamChunk>>(); return this.waiting.promise;
      },
      return: async () => { this.finish(new BusinessError('CANCELLED', 'Local stream consumer stopped', 'unknown')); return { value: undefined, done: true }; },
    };
  }
}
