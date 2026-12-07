/**
 * 指数退避重试器
 * 对应 Go 版本: internal/service/retry.go
 */

import { isRetryable } from '../../model/errors';
import { sleep } from '../../utils/async';

export interface RetryOptions {
  maxRetries?: number;
  baseDelay?: number;
  maxDelay?: number;
}

export class Retryer {
  private maxRetries: number;
  private baseDelay: number;
  private maxDelay: number;

  constructor(options: RetryOptions = {}) {
    this.maxRetries = options.maxRetries ?? 3;
    this.baseDelay = options.baseDelay ?? 200;
    this.maxDelay = options.maxDelay ?? 5000;
  }

  async do<T>(operation: () => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < this.maxRetries; attempt++) {
      try {
        return await operation();
      } catch (error) {
        if (attempt === this.maxRetries - 1 || !isRetryable(error as Error)) {
          throw error;
        }

        const delay = this.calcDelay(attempt);
        await sleep(delay);
      }
    }

    throw new Error('Unreachable');
  }

  // 计算延迟（含 jitter，与 Go 版本一致）
  private calcDelay(attempt: number): number {
    let delay = this.baseDelay * Math.pow(2, attempt);
    if (delay > this.maxDelay) {
      delay = this.maxDelay;
    }
    // 添加 jitter: ±25%
    const jitter = delay * 0.25 * (2 * Math.random() - 1);
    return delay + jitter;
  }
}
