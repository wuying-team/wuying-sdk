import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitForOperation } from './operation-wait';

afterEach(() => vi.useRealTimers());
describe('SDK wait cancellation boundary', () => {
  it('times out an already dispatched mutation without claiming remote cancellation', async () => {
    vi.useFakeTimers();
    let finish!: (value: string) => void;
    let signal!: AbortSignal;
    const pending = waitForOperation({ timeout: 10 }, async ctx => {
      signal = ctx.signal!;
      return new Promise<string>(resolve => { finish = resolve; });
    }, true, 'creation-key');
    const failed = expect(pending).rejects.toMatchObject({ code: 'TIMEOUT', outcome: 'unknown', clientRequestId: 'creation-key' });
    await vi.advanceTimersByTimeAsync(10);
    await failed;
    expect(signal.aborted).toBe(true);
    finish('late success');
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('cleans up the timer after successful completion', async () => {
    vi.useFakeTimers();
    expect(await waitForOperation({ timeout: 10 }, async () => 7)).toBe(7);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('preserves the creation key even when a frozen error is returned', async () => {
    const original = Object.freeze(new Error('creation failed'));
    await expect(waitForOperation({}, async () => { throw original; }, true, 'key')).rejects.toMatchObject({
      message: 'creation failed', clientRequestId: 'key', cause: original,
    });
  });
  it('does not dispatch a pre-cancelled call', async () => {
    const controller = new AbortController(); controller.abort();
    const operation = vi.fn();
    expect(() => waitForOperation({ signal: controller.signal }, operation)).toThrow('aborted');
    expect(operation).not.toHaveBeenCalled();
  });
});
