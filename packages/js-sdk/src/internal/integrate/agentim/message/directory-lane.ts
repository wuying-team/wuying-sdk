/** 新目录后台专用调度器；主动翻页、消息发送和历史补拉不进入此通道。 */
export class DirectoryLane {
  private tail: Promise<unknown> = Promise.resolve();
  private nextAt = 0;
  private readonly abort = new AbortController();

  constructor(private readonly busy: () => boolean, private readonly now: () => number,
    private readonly gapMs = 250, private readonly yieldMaxMs = 5000) {}

  close(): void { this.abort.abort(); }

  run<T>(action: () => Promise<T>): Promise<T> {
    const task = this.tail.catch(() => undefined).then(async () => {
      this.check();
      await this.pause(Math.max(0, this.nextAt - this.now()));
      const deadline = this.now() + this.yieldMaxMs;
      // 业务在途时主动让行；持续流量下最多让行5秒，避免目录永久饥饿。
      while (this.busy() && this.now() < deadline) await this.pause(Math.min(50, deadline - this.now()));
      this.check();
      try { return await action(); }
      finally { this.nextAt = this.now() + this.gapMs; }
    });
    this.tail = task.catch(() => undefined);
    return task;
  }

  private check(): void {
    if (this.abort.signal.aborted) throw new Error('directory lane closed');
  }

  private pause(ms: number): Promise<void> {
    this.check();
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const cleanup = () => { clearTimeout(timer); this.abort.signal.removeEventListener('abort', cancel); };
      const cancel = () => { cleanup(); reject(new Error('directory lane closed')); };
      const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
      this.abort.signal.addEventListener('abort', cancel, { once: true });
    });
  }
}
