import { describe, expect, it } from 'vitest';
import { StreamReceive, type StreamReceivePorts } from './stream';
import type { StreamDeliveryPacket, StreamHistoryPage, StreamState } from './types';
import type { DeliveryFrame } from './protocol';

const scope = { groupId: 'agv_review', senderUserId: 'u2', streamId: 'review' };
const state = (changes: Partial<StreamState> = {}): StreamState => ({
  ...scope, status: 'closed', minSeq: '1', maxSeq: '3', updatedAtMs: 1, expiresAtMs: 9999999999999, ...changes,
});
const record = (seq: string): StreamDeliveryPacket => ({
  ...scope, seq, messageId: `m-${seq}`, clientMessageId: `c-${seq}`, data: { n: Number(seq) }, replayed: true,
});
const page = (seqs: string[], changes: Partial<StreamHistoryPage> = {}): StreamHistoryPage => ({
  state: state(), records: seqs.map(record), more: false, nextAfterSeq: seqs.at(-1) ?? '1', ...changes,
});
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
async function settle() { for (let i = 0; i < 20; i += 1) await tick(); }

function receiver(history: StreamReceivePorts['history']) {
  const events: string[] = [], errors: string[] = [], queries: string[] = [];
  let epoch = 1;
  const receive = new StreamReceive({
    packet: p => events.push(p.seq), lifecycle: e => events.push(e.status), error: e => errors.push(e.code),
    fence: () => ({ epoch, generation: 1 }),
    history: q => { queries.push(q.afterSeq); return history(q); },
  });
  const live = (seq: string, phase?: StreamDeliveryPacket['phase']) => receive.receive({
    ...record(seq), t: 'delivery', seq: null, deliveryClass: 'transient',
    stream: { id: scope.streamId, seq, ...(phase ? { phase } : {}) },
  } as unknown as DeliveryFrame);
  return { receive, live, events, errors, queries, reconnect: () => { epoch += 1; receive.catchUp(); } };
}

describe('流式结束水位与本地补齐', () => {
  it('冲突的重复 end 不能修改结束水位并阻止重连补齐', async () => {
    const r = receiver(async () => page(['2', '3']));
    r.live('1');
    r.live('1', 'end');
    expect(r.errors).toEqual(['MESSAGE_CONFLICT']);
    r.reconnect();
    await settle();
    expect(r.events).toEqual(['1', '2', '3', 'closed']);
    r.receive.close();
  });

  it('查询先看到 closed 时仍补齐缺失尾包，再通知结束', async () => {
    const r = receiver(async () => page(['2', '3']));
    r.live('1');
    r.receive.observe(state());
    expect(r.events).toEqual(['1']);
    await settle();
    expect(r.events).toEqual(['1', '2', '3', 'closed']);
    expect(r.queries).toEqual(['1']);
    r.reconnect();
    await settle();
    expect(r.queries).toEqual(['1']);
    expect(r.errors).toEqual([]);
    r.receive.close();
  });

  it('仅查询的流不自动下载，首个 Push 到达后补齐已观察的结束水位', async () => {
    const r = receiver(async () => page(['2', '3']));
    r.receive.observe(state());
    r.reconnect();
    await settle();
    expect(r.queries).toEqual([]);
    expect(r.events).toEqual([]);
    r.live('1');
    await settle();
    expect(r.events).toEqual(['1', '2', '3', 'closed']);
    r.receive.close();
  });

  it('closed 历史分页也要读到 maxSeq，不能在第一页结束接收', async () => {
    const r = receiver(async q => q.afterSeq === '1' ? page(['2'], { more: true }) : page(['3']));
    r.live('1');
    r.reconnect();
    await settle();
    expect(r.queries).toEqual(['1', '2']);
    expect(r.events).toEqual(['1', '2', '3', 'closed']);
    r.receive.close();
  });

  it('closed 空页且缓冲为空仍明确报未补齐，重连后可恢复', async () => {
    let available = false;
    const r = receiver(async () => available ? page(['2', '3']) : page([]));
    r.live('1');
    r.reconnect();
    await settle();
    expect(r.events).toEqual(['1']);
    expect(r.queries).toHaveLength(5);
    expect(r.errors).toEqual(['INTERNAL']);
    // 到达预算后不会继续空转，也不能把错误当成接收完成。
    await settle();
    expect(r.queries).toHaveLength(5);
    available = true;
    r.reconnect();
    await settle();
    expect(r.events).toEqual(['1', '2', '3', 'closed']);
    expect(r.queries.at(-1)).toBe('1');
    r.receive.close();
  });

  it('中间缺口不能被 nextAfterSeq 越过，补齐时乱序包只交付一次', async () => {
    let available = false;
    const r = receiver(async () => available ? page(['2', '3']) : page(['3'], { more: true }));
    r.live('1');
    r.reconnect();
    await settle();
    expect(r.queries).toEqual(['1', '1', '1', '1', '1']);
    expect(r.events).toEqual(['1']);
    expect(r.errors).toEqual(['INTERNAL']);
    available = true;
    r.reconnect();
    await settle();
    expect(r.events).toEqual(['1', '2', '3', 'closed']);
    r.receive.close();
  });

  it('服务端窗口过期明确通知 not_found，不能伪装补齐 closed', async () => {
    const r = receiver(async () => page([], { state: state({ status: 'not_found', minSeq: '0', maxSeq: '0' }) }));
    r.live('1');
    r.receive.observe(state());
    await settle();
    expect(r.events).toEqual(['1', 'not_found']);
    r.reconnect();
    await settle();
    expect(r.queries).toHaveLength(1);
    r.receive.close();
  });

  it('旧连接补拉晚返回不能交付，重连请求需在旧请求退出后重新发起', async () => {
    let release!: (p: StreamHistoryPage) => void;
    let calls = 0;
    const r = receiver(() => ++calls === 1 ? new Promise(resolve => { release = resolve; }) : Promise.resolve(page(['2', '3'])));
    r.live('1');
    // 没有预先知道 maxSeq，重连期间也要保留补拉意图。
    r.receive.catchUp();
    r.reconnect();
    release(page(['2', '3']));
    await settle();
    expect(calls).toBe(2);
    expect(r.events).toEqual(['1', '2', '3', 'closed']);
    expect(r.errors).toEqual([]);
    r.receive.close();
  });

  it('较旧状态晚到不能回退 maxSeq 或提前结束', async () => {
    let release!: (p: StreamHistoryPage) => void;
    const r = receiver(() => new Promise(resolve => { release = resolve; }));
    r.live('1');
    r.receive.observe(state());
    r.receive.observe(state({ maxSeq: '1' }));
    expect(r.events).toEqual(['1']);
    release(page(['2', '3']));
    await settle();
    expect(r.events).toEqual(['1', '2', '3', 'closed']);
    r.receive.close();
  });
});
