import { afterEach, describe, expect, it, vi } from 'vitest';
import { DirectoryLane } from './directory-lane';

afterEach(() => vi.useRealTimers());
describe('后台目录限速与让行', () => {
  it('同一时刻只有一个请求，间隔从上次请求完成起算', async () => {
    vi.useFakeTimers(); const lane = new DirectoryLane(() => false, Date.now);
    const starts: number[] = []; let finish!: () => void;
    const first = lane.run(async () => { starts.push(Date.now()); await new Promise<void>(r => finish = r); });
    const second = lane.run(async () => { starts.push(Date.now()); });
    await vi.advanceTimersByTimeAsync(1000); expect(starts).toHaveLength(1);
    finish(); await first; await vi.advanceTimersByTimeAsync(249); expect(starts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1); await second; expect(starts[1] - starts[0]).toBe(1250); lane.close();
  });
  it('业务在途先让行，持续流量最多让行5秒', async () => {
    vi.useFakeTimers(); let busy = true; const lane = new DirectoryLane(() => busy, Date.now);
    let calls = 0; const task = lane.run(async () => { calls++; });
    await vi.advanceTimersByTimeAsync(4999); expect(calls).toBe(0);
    await vi.advanceTimersByTimeAsync(1); await task; expect(calls).toBe(1);
    busy = false; const next = lane.run(async () => { calls++; });
    await vi.advanceTimersByTimeAsync(250); await next; expect(calls).toBe(2); lane.close();
  });
  it('断线取消限速等待，不继续发送请求', async () => {
    vi.useFakeTimers(); const lane = new DirectoryLane(() => true, Date.now);
    let sent = false; const task = lane.run(async () => { sent = true; }).catch(e => e);
    await vi.advanceTimersByTimeAsync(1); lane.close(); expect(await task).toBeInstanceOf(Error);
    await vi.advanceTimersByTimeAsync(6000); expect(sent).toBe(false); expect(vi.getTimerCount()).toBe(0);
  });
});
