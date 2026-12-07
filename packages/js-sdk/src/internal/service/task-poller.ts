/** Shared polling for Skill operation tasks; each caller owns its wait only. */
import { SkillRouter } from '../interfaces/interfaces';
import { ExecutionContext } from '../../model/credential';
import { OperationTask } from '../../model/skill';
import { Logger } from '../../config/config';

export function isTerminalStatus(status: string): boolean {
  const lower = status.toLowerCase();
  return lower === 'success' || lower === 'failed';
}

interface TaskWatcher {
  resolve: (task: OperationTask) => void;
  reject: (error: Error) => void;
  settled: boolean;
}

/** Timeout does not cancel the server task. Keep its IDs for reconciliation. */
export class TaskWaitTimeoutError extends Error {
  readonly code = 'TIMEOUT';
  constructor(readonly taskIds: string[], readonly completedTasks: OperationTask[], timeout: number) {
    super(`wuying: Skill operation wait timed out after ${timeout}ms, ${completedTasks.length}/${taskIds.length} tasks completed`);
    this.name = 'TaskWaitTimeoutError';
  }
}

export class TaskPoller {
  private readonly watchers = new Map<string, TaskWatcher[]>();
  private readonly pollInterval = 2000;
  private readonly maxBatchSize = 100;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private polling = false;

  constructor(private readonly skillRouter: SkillRouter, private readonly logger: Logger) {}

  async watchTasks(taskIDs: string[], timeout: number, ctx: ExecutionContext = {}): Promise<OperationTask[]> {
    if (this.stopped) throw new Error('wuying: TaskPoller stopped');
    if (ctx.signal?.aborted) throw this.abortError();
    const ids = [...new Set(taskIDs)];
    if (!ids.length) return [];
    const waitTimeout = ctx.timeout !== undefined ? Math.min(timeout, ctx.timeout) : timeout;
    if (!Number.isFinite(waitTimeout) || waitTimeout <= 0) throw new Error('wuying: Skill task timeout must be positive');

    const completed = new Map<string, OperationTask>();
    const owned = new Map<string, TaskWatcher>();
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const tasks = ids.map(id => new Promise<OperationTask>((resolve, reject) => {
      const watcher: TaskWatcher = {
        settled: false,
        resolve: task => { completed.set(id, task); resolve(task); },
        reject,
      };
      owned.set(id, watcher);
      this.watchers.set(id, [...(this.watchers.get(id) ?? []), watcher]);
    }));
    // Attach all rejection handlers before starting polling or observing abort.
    const allTasks = Promise.all(tasks);
    const interrupted = new Promise<never>((_, reject) => {
      timeoutTimer = setTimeout(() => reject(new TaskWaitTimeoutError(ids, [...completed.values()], waitTimeout)), waitTimeout);
      if (ctx.signal) {
        onAbort = () => reject(this.abortError());
        ctx.signal.addEventListener('abort', onAbort, { once: true });
        if (ctx.signal.aborted) onAbort();
      }
    });
    this.ensureStarted();
    try {
      return await Promise.race([allTasks, interrupted]);
    } finally {
      if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
      if (onAbort) ctx.signal?.removeEventListener('abort', onAbort);
      // A caller timing out must not remove another caller's watcher.
      for (const [id, watcher] of owned) {
        watcher.settled = true;
        const remaining = (this.watchers.get(id) ?? []).filter(w => w !== watcher && !w.settled);
        if (remaining.length) this.watchers.set(id, remaining);
        else this.watchers.delete(id);
      }
      this.stopIdleTimer();
    }
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    const error = new Error('wuying: TaskPoller stopped');
    for (const rows of this.watchers.values()) for (const watcher of rows) {
      if (!watcher.settled) { watcher.settled = true; watcher.reject(error); }
    }
    this.watchers.clear();
  }

  private abortError(): Error {
    const error = new Error('wuying: Skill task wait aborted; server task may still be running');
    error.name = 'AbortError';
    return error;
  }

  private ensureStarted(): void {
    if (this.timer !== null || this.stopped) return;
    this.timer = setInterval(() => {
      void this.poll().catch(error => this.logger.debug('[module=task-poller] poll error', String(error)));
    }, this.pollInterval);
  }

  private stopIdleTimer(): void {
    if (this.watchers.size === 0 && this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async poll(): Promise<void> {
    if (this.polling || this.stopped) return;
    this.polling = true;
    try {
      const ids = [...this.watchers.keys()];
      for (let index = 0; index < ids.length; index += this.maxBatchSize) {
        let tasks: OperationTask[];
        try {
          tasks = await this.skillRouter.batchGetOperationTask({}, ids.slice(index, index + this.maxBatchSize));
        } catch (error) {
          // Read retries are safe; mutations are never repeated here.
          this.logger.debug('[module=task-poller] batch query failed; waiting for next cycle', String(error));
          continue;
        }
        if (this.stopped) return;
        for (const task of tasks) {
          if (!isTerminalStatus(task.operationStatus)) continue;
          for (const watcher of this.watchers.get(task.taskId) ?? []) {
            if (!watcher.settled) { watcher.settled = true; watcher.resolve(task); }
          }
          this.watchers.delete(task.taskId);
        }
      }
    } finally {
      this.polling = false;
      this.stopIdleTimer();
    }
  }
}
