import { BusinessError } from './common';

/** Holds a permit around the real integration RPC promise, not its caller's timeout. */
export class ProcessReadScheduler {
  private active = 0;
  private pending = new Map<string, Promise<unknown>>();
  private queue: {key:string;start:()=>void;priority:number}[] = [];
  run<T>(key: string, read: () => Promise<T>,priority=1): Promise<T> {
    const shared = this.pending.get(key);
    if(shared){const queued=this.queue.find(q=>q.key===key);if(queued)queued.priority=Math.max(queued.priority,priority);return shared as Promise<T>;}
    if (this.active >= 4 && this.queue.length >= 128) return Promise.reject(new BusinessError('SYNC_NOT_READY', 'Process read queue is full'));
    const task = new Promise<T>((resolve, reject) => {
      const start = () => {
        this.active++;
        Promise.resolve().then(read).then(resolve, reject).finally(() => {
          this.active--;
          this.pending.delete(key);
          this.queue.sort((a,b)=>b.priority-a.priority);this.queue.shift()?.start();
        });
      };
      if (this.active < 4) start(); else this.queue.push({key,start,priority});
    });
    this.pending.set(key, task);
    return task;
  }
}
