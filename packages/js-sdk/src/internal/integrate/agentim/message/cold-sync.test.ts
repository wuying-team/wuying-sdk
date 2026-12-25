import { afterEach, describe, expect, it } from 'vitest';
import { AGMSG_DEFAULTS, decodeFrame } from './protocol';
import { canonicalHash } from './canonical';
import { defaultGroupState } from './store';
import { FakeAgmsgServer } from './testing/fake-agmsg-server';
import { createFakeIndexedDb } from './testing/fake-indexeddb';
import { GROUP_A, group, makeHarness, waitFor, type Harness } from './testing/test-harness';

const clients: Harness['client'][] = [];
afterEach(async () => { for (const client of clients.splice(0)) await client.close(); });

function setup(server: FakeAgmsgServer, fake = createFakeIndexedDb(), timing: Record<string, number> = {}): Harness {
  const h = makeHarness(server, fake, { timing: { reconcileIntervalMs: 0, ...timing } });
  clients.push(h.client);
  return h;
}

function records(n: number, offset = 0): Record<string, unknown>[] {
  return Array.from({ length: n }, (_, i) => ({
    seq: String(i + offset + 1), messageId: `m-${i + offset + 1}`,
    clientMessageId: `cm-${i + offset + 1}`, senderUserId: 'u2',
    data: { type: 'cold', n: i + offset + 1 },
  }));
}

describe('full cold-start snapshot synchronization', () => {
  it('accepts the 500-record protocol boundary and rejects 501 without raising byte limits', () => {
    const request = (n: number) => JSON.stringify({t:'history_get',frameId:'f',groupId:GROUP_A,afterSeq:'0',maxRecords:n});
    expect(() => decodeFrame(request(500), {direction:'sdk_to_im'})).not.toThrow();
    expect(() => decodeFrame(request(501), {direction:'sdk_to_im'})).toThrow();
    const page = (n: number) => JSON.stringify({t:'history_page',frameId:'f',groupId:GROUP_A,snapshotMaxSeq:String(n),nextAfterSeq:String(n),more:false,records:records(n)});
    expect(new TextEncoder().encode(page(501)).length).toBeLessThan(204800);
    expect(() => decodeFrame(page(500), {direction:'im_to_sdk'})).not.toThrow();
    expect(() => decodeFrame(page(501), {direction:'im_to_sdk'})).toThrow();
  });
  it('loads all 2626 records in 7 adaptive requests without claiming OTS persistence', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')], history: { [GROUP_A]: records(2626) } });
    const h = setup(server);
    await h.client.connect();
    expect((await h.store.loadCursors(GROUP_A)).receivedSeq).toBe('2626');
    expect(await h.store.loadDurable(GROUP_A, '0', 3000)).toHaveLength(2626);
    const requests = server.framesOfType<{ afterSeq: string; maxRecords: number }>('history_get');
    expect(requests).toHaveLength(7);
    expect(requests.map(p => p.afterSeq)).toEqual(['0', ...Array.from({ length: 6 }, (_, i) => String(20 + i * 500))]);
    expect(requests[0]!.maxRecords).toBe(20);
    expect(requests.slice(1).every(p => p.maxRecords === 500)).toBe(true);
    expect((await h.store.loadGroupState(GROUP_A))?.persistedSeq).toBe('0');
    expect(h.client.linkState('group_message')).toBe('ready');
  }, 15000);

  it('follows returned variable-length pages, not guessed offsets', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')], history: { [GROUP_A]: records(45) }, historyPageSizes: [3, 20, 5, 17] });
    const h = setup(server);
    await h.client.connect();
    expect(server.framesOfType<{ afterSeq: string }>('history_get').map(p => p.afterSeq)).toEqual(['0', '3', '23', '28']);
    expect((await h.store.loadCursors(GROUP_A)).receivedSeq).toBe('45');
  });

  it('shrinks large automatic history requests instead of repeatedly over-fetching 500 big rows', async () => {
    const large=records(12).map(row=>({...row,data:{type:'large',text:'a'.repeat(32000)}}));
    const server=new FakeAgmsgServer({groups:[group('a')],history:{[GROUP_A]:large},historyPageSizes:Array(10).fill(6)});
    const h=setup(server);await h.client.connect();
    const requests=server.framesOfType<{maxRecords:number}>('history_get');
    expect(requests.map(r=>r.maxRecords)).toEqual([20,16]);
    expect((await h.store.loadCursors(GROUP_A)).receivedSeq).toBe('12');
  });

  it('adapts in both directions across mixed small and large pages without skipping records', async () => {
    const mixed=records(40).map((row,i)=>i>=20&&i<23?{...row,data:{type:'large',text:'a'.repeat(32000)}}:row);
    const server=new FakeAgmsgServer({groups:[group('a')],history:{[GROUP_A]:mixed},historyPageSizes:[20,3,3,14]});
    const h=setup(server);await h.client.connect();
    expect(server.framesOfType<{maxRecords:number}>('history_get').map(r=>r.maxRecords)).toEqual([20,500,16,500]);
    expect((await h.store.loadCursors(GROUP_A)).receivedSeq).toBe('40');
    expect(await h.store.loadDurable(GROUP_A,'0',50)).toHaveLength(40);
  });

  it('finishes the frozen first snapshot despite a growing new tail', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')], history: { [GROUP_A]: records(3) }, historyPageSizes: Array(100).fill(1), historyPageDelayMs: 20 });
    const h = setup(server, undefined, { acceptTimeoutMs: 500 });
    const connecting = h.client.connect();
    await waitFor(() => server.framesOfType('history_get').length === 1, 'first snapshot requested');
    server.history[GROUP_A] = records(100);
    await connecting;
    expect((await h.store.loadCursors(GROUP_A)).receivedSeq).toBe('3');
    expect(server.framesOfType('history_get')).toHaveLength(3);
  });

  it('keeps a failed history request non-ready and recovers on a complete later pass', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')], history: { [GROUP_A]: records(21) }, suppressHistoryPage: true });
    const h = setup(server, undefined, { reconcileIntervalMs: 120 });
    let settled = false;
    const connecting = h.client.connect().then(() => { settled = true; });
    await waitFor(() => h.errors.some(e => /history_get reply/.test(e.message)), 'history timeout');
    expect(settled).toBe(false);
    expect(h.client.linkState('group_message')).not.toBe('ready');
    expect((await h.store.loadCursors(GROUP_A)).receivedSeq).toBe('0');
    server.options.suppressHistoryPage = false;
    await connecting;
    expect((await h.store.loadCursors(GROUP_A)).receivedSeq).toBe('21');
  });

  it('does not let quota recovery alone bypass full synchronization', async () => {
    let blocked = true;
    const fake = createFakeIndexedDb({ failPuts: name => {
      if (!blocked || name !== 'inbox') return null;
      const error = new Error('quota exceeded'); error.name = 'QuotaExceededError'; return error;
    } });
    const server = new FakeAgmsgServer({ groups: [group('a')], history: { [GROUP_A]: records(25) } });
    const h = setup(server, fake, { reconcileIntervalMs: 120 });
    let settled = false;
    const connecting = h.client.connect().then(() => { settled = true; });
    await waitFor(() => h.client.linkState('group_message') === 'degraded', 'storage blocked');
    expect(settled).toBe(false);
    blocked = false;
    await connecting;
    expect((await h.store.loadCursors(GROUP_A)).receivedSeq).toBe('25');
    expect(await h.store.loadDurable(GROUP_A, '0', 30)).toHaveLength(25);
  });

  it('coalesces concurrent push gaps into one scan per group', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')], historyPageDelayMs: 20 });
    const h = setup(server);
    await h.client.connect();
    const before = server.framesOfType('history_get').length;
    server.history[GROUP_A] = records(22);
    for (const seq of ['22', '21']) server.pushDelivery('u1', server.makeDurableDelivery({
      groupId: GROUP_A, seq, messageId: `m-${seq}`, clientMessageId: `cm-${seq}`, senderUserId: 'u2', data: { type: 'cold', n: Number(seq) },
    }));
    await waitFor(async () => (await h.store.loadCursors(GROUP_A)).receivedSeq === '22', 'coalesced gap scan');
    expect(server.framesOfType('history_get').length - before).toBe(1);
  });

  it('requires the verified membership projection before raising a cursor', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')], history: { [GROUP_A]: records(2, 5) }, groupReadFloor: { [GROUP_A]: '5' } });
    const h = setup(server, undefined, { reconcileIntervalMs: 120 });
    const connecting = h.client.connect();
    await waitFor(() => h.errors.some(e => /joined boundary/.test(e.message)), 'unproved floor rejected');
    expect((await h.store.loadCursors(GROUP_A)).receivedSeq).toBe('0');
    expect(h.client.linkState('group_message')).not.toBe('ready');
    server.groups = [group('a', { joinedAfterSeq: '5' })];
    await connecting;
    expect((await h.store.loadCursors(GROUP_A)).receivedSeq).toBe('7');
    expect(await h.store.loadDurable(GROUP_A, '0', 10)).toHaveLength(2);
  });

  it('rebases stale stored cursors only to the proved joinedAfterSeq', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a', { joinedAfterSeq: '5' })], history: { [GROUP_A]: records(2, 5) }, groupReadFloor: { [GROUP_A]: '5' } });
    const h = setup(server);
    await h.store.saveGroupState(defaultGroupState(GROUP_A));
    const data = { type: 'old' };
    await h.store.appendDurable({ groupId: GROUP_A, seq: '1', messageId: 'old', clientMessageId: '', senderUserId: 'u2', data, dataHash: canonicalHash(data), receivedAtMs: 1, localOrigin: false });
    await h.client.connect();
    expect((await h.store.loadCursors(GROUP_A)).receivedSeq).toBe('7');
    expect(server.framesOfType<{ afterSeq: string }>('history_get')[0]?.afterSeq).toBe('5');
  });

  it('does not replace a prior visible list after a cyclic enumeration', async () => {
    const options = { listCursorLoop: true };
    const server = new FakeAgmsgServer({ groups: [group('a')], ...options });
    const h = setup(server);
    await h.store.saveVisibleGroups([group('kept') as never]);
    const controller = new AbortController();
    const connecting = h.client.connect({ signal: controller.signal }).catch(() => undefined);
    await waitFor(() => h.errors.some(e => e.code === 'CONFLICT'), 'incomplete list rejected');
    expect(h.client.linkState('group_message')).not.toBe('ready');
    expect((await h.store.loadVisibleGroups()).map(g => g.groupId)).toEqual(['agv_kept']);
    controller.abort(); await connecting;
  });

  it('resumes committed pages on a new connection and cannot finish the old generation', async () => {
    const server = new FakeAgmsgServer({ groups: [group('a')], history: { [GROUP_A]: records(45) }, historyPageDelayMs: 15 });
    const h = setup(server, undefined, { acceptTimeoutMs: 500 });
    const first = h.client.connect().catch(() => undefined);
    await waitFor(async () => BigInt((await h.store.loadCursors(GROUP_A)).receivedSeq) >= 20n, 'first page stored');
    const old = server.latestAgmsg;
    old.drop(); await first;
    await waitFor(() => server.connections.filter(c => c.dialect === 'agmsg').length >= 2, 'new connection');
    await waitFor(() => h.client.linkState('group_message') === 'ready', 'new generation ready');
    expect((await h.store.loadCursors(GROUP_A)).receivedSeq).toBe('45');
    expect(await h.store.loadDurable(GROUP_A, '0', 100)).toHaveLength(45);
    const newRequests = server.framesOfType<{ afterSeq: string }>('history_get').map(p => p.afterSeq);
    expect(newRequests.filter(s => s === '0')).toHaveLength(1);
  });

  it('accepts a real 480 KiB history frame and still rejects over-limit data', () => {
    expect(AGMSG_DEFAULTS.frameBytes).toBe(524288);
    expect(AGMSG_DEFAULTS.dataBytes).toBe(262144);
    const rows = records(6).map(r => ({ ...r, data: { type: 'large', text: 'a'.repeat(30000) } }));
    const raw = JSON.stringify({ t: 'history_page', frameId: 'f', groupId: GROUP_A, snapshotMaxSeq: '6', nextAfterSeq: '6', more: false, records: rows });
    expect(new TextEncoder().encode(raw).length).toBeGreaterThan(102400);
    expect(decodeFrame(raw, { direction: 'im_to_sdk' }).t).toBe('history_page');
    const exact = raw + ' '.repeat(524288 - new TextEncoder().encode(raw).length);
    expect(decodeFrame(exact, { direction: 'im_to_sdk' }).t).toBe('history_page');
    expect(() => decodeFrame(exact + ' ', { direction: 'im_to_sdk' })).toThrow();
    expect(() => decodeFrame(raw + ' '.repeat(524288), { direction: 'im_to_sdk' })).toThrow();
    rows[0]!.data.text = 'a'.repeat(263000);
    expect(() => decodeFrame(JSON.stringify({ t: 'history_page', frameId: 'f', groupId: GROUP_A, snapshotMaxSeq: '6', nextAfterSeq: '6', more: false, records: rows }), { direction: 'im_to_sdk' })).toThrow();
  });
});
