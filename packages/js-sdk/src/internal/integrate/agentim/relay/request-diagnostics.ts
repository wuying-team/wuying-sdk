/** 中继专用白名单诊断；不保存正文、Token、URL或异常文本。 */
export interface RelayRequestDiagnostic {
  stage: 'created' | 'enqueued' | 'write_started' | 'write_finished' | 'not_enqueued' | 'dropped_before_write';
  requestId: string;
  sessionId: string;
  clientInstanceId: string;
  attempt: number;
  atMs: number;
  createdAtMs: number;
  issuedAtMs: number;
  elapsedUs: number;
  failed: boolean;
  writeBoundary: 'socket_send_call' | 'api_return' | 'async_completion';
  droppedEvents: number;
}

/** 每个Client一个128条队列；定时分批输出，避免诊断回调在发送栈内执行。
 * JS回调仍在同一事件循环，接入方必须使用非阻塞日志；不能隔离同步死循环。
 */
export class RequestDiagnostics {
  private queue: RelayRequestDiagnostic[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private dropped = 0;
  private attempt = 0;
  private closed = false;
  constructor(private readonly write?: (event: RelayRequestDiagnostic) => void) {}
  create(requestId: string, sessionId: string, clientInstanceId: string, issuedAtMs: number, createdAtMs: number, createdMono: number, mono: () => number): RequestWriteTrace | undefined {
    if (!this.write || this.closed) return undefined;
    const trace = new RequestWriteTrace(this, { requestId, sessionId, clientInstanceId, issuedAtMs, createdAtMs, attempt: ++this.attempt }, createdMono, mono);
    trace.emit('created');
    return trace;
  }
  emit(event: RelayRequestDiagnostic): void {
    if (!this.write || this.closed) return;
    if (this.queue.length >= 128) { this.dropped++; return; }
    this.queue.push(event);
    if (this.timer === undefined) this.schedule();
  }
  private schedule(): void {
    this.timer = setTimeout(async () => {
      // 一轮至多16条，给收发与心跳让行；满队列只丢诊断，不丢消息。
      const batch = this.queue.splice(0, 16);
      for (const event of batch) {
        if (this.closed) break;
        try { await this.write?.({ ...event, droppedEvents: this.dropped }); } catch { /* 同步抛错或异步拒绝均不能改变发送结果 */ }
      }
      this.timer = undefined;
      if (!this.closed && this.queue.length) this.schedule();
    }, 0);
    (this.timer as { unref?: () => void }).unref?.();
  }
  close(): void {
    this.closed = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.queue = [];
  }
}

export class RequestWriteTrace {
  constructor(private readonly sink: RequestDiagnostics, private readonly base: Pick<RelayRequestDiagnostic, 'requestId' | 'sessionId' | 'clientInstanceId' | 'issuedAtMs' | 'createdAtMs' | 'attempt'>, private readonly start: number, private readonly mono: () => number) {}
  emit(stage: RelayRequestDiagnostic['stage'], failed = false, writeBoundary: RelayRequestDiagnostic['writeBoundary'] = 'socket_send_call'): void {
    this.sink.emit({ ...this.base, stage, failed, writeBoundary, atMs: stage === 'created' ? this.base.createdAtMs : Date.now(), elapsedUs: stage === 'created' ? 0 : Math.max(0, Math.round((this.mono() - this.start) * 1000)), droppedEvents: 0 });
  }
}
