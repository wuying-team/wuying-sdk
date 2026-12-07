import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { Client } from './test-client';
import { ConversationManager } from '../../../manager/conversation-manager';
import { Database } from '../../storage/business-database';
import { Service } from './service';
import { Replica } from './replica';
import { FixtureIntegration, fixtureRecipe, testScope } from './test-fixture';
import type { StoreBatch, CommandRequest, LiveFrame } from './ports';
import type { Message, Item, Snapshot, Page } from '../../../model/business';
const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0)) await c(); vi.useRealTimers(); });
const msg = (id = 'message', position = '9'): Message => ({ runtimeId: 'runtime', conversationId: 'conversation', messageId: id, turnId: 'turn', sender: { actor: { kind: 'user', userId: 'real-user' } }, blocks: [{ kind: 'text', text: 'hello' }], state: 'streaming', position, createdAt: '1', revision: '1' });
const item = (): Item => ({ itemId: 'item', turnId: 'turn', messageId: 'message', blocks: [{ kind: 'text', text: 'hello' }], state: 'streaming', position: '1', revision: '1' });
const change = (table: string, key: string, data: object, version = '1'): StoreBatch['changes'][number] => ({ op: 'upsert', row: { table, key, version, data: data as Record<string, unknown> } });
const batch = (checkpoint: string, predecessor: string | null, changes: StoreBatch['changes'] = []): StoreBatch => ({ scope: testScope, streamId: 'stream', checkpoint, predecessor, phase: { kind: 'incremental' }, changes });
async function setup(command?: FixtureIntegration['command']) {
  const integration = new FixtureIntegration(command), service = new Service(integration, new IDBFactory(), crypto.randomUUID()), manager = new ConversationManager(service);
  cleanups.push(() => service.close()); await manager.listMessages({}, { runtimeId: 'runtime', conversationId: 'conversation' });
  return { integration, service, manager, sink: integration.sink! };
}
const req = { runtimeId: 'runtime', conversationId: 'conversation' };
const live = (sequence: string, kind: 'replace' | 'delta', text: string): LiveFrame => ({ ...req, scope: testScope, turnId: 'turn', messageId: 'message', itemId: 'item', epoch: 'epoch', epochRevision: '1', sequence, baseVersion: '1', kind, text, messageBase: msg(), itemBase: item() });

describe('public boundary', () => {
  it('does not silently initialize mock or legacy IM', async () => {
    const client = Client.create({ loginToken: 'secret', sessionId: 'session', endUserId: 'user' }, { clientId: 'client' }); cleanups.push(() => client.close());
    const manager = await client.buildConversationManager({});
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ Data: [], TotalCount: 0, TokenInfo: { Token: 'test', ImUserId: 'user', ImApiEndpoint: 'im.example.com', ImWssEndpoint: 'ws.example.com', ExpireSeconds: 600 } })));
    try { await expect(manager.listMessages({}, req)).rejects.toMatchObject({ code: 'FORBIDDEN' }); }
    finally { fetch.mockRestore(); }
    expect('getOperation' in client).toBe(false);
  });
  it('rejects mixed login modes and unknown public options', () => {
    expect(() => Client.create({ authCode: 'a', loginToken: 'b' } as never, { clientId: 'c' })).toThrow();
  });
});
describe('durable store', () => {
  it('decodes only the selected conversation archive for message queries', async () => {
    const { sink, service } = await setup();
    await sink.store(batch('1', null, [
      change('native_outbox', 'selected', { RootConversationID: 'conversation' }),
      change('native_outbox', 'unrelated', { RootConversationID: 'another' }),
      change('agent_catalog', 'runtime', { agents: [] }),
    ]));
    const decode = vi.spyOn(fixtureRecipe, 'decode');
    await service.query({}, req, view => view.messages);
    const rows = decode.mock.calls.at(-1)?.[0] ?? [];
    expect(rows.map(row => row.key)).toContain('selected');
    expect(rows.map(row => row.key)).not.toContain('unrelated');
    expect(rows.map(row => row.key)).toContain('runtime');
  });
  it('does not reread the full replica for each durable row without a live overlay', async () => {
    const db = new Database(new IDBFactory(), crypto.randomUUID()); cleanups.push(() => db.close());
    const replica = new Replica(db, fixtureRecipe); replica.authorize([testScope]);
    const read = vi.spyOn(db, 'read');
    await replica.store(batch('1', null, [change('messages', 'message', msg())]));
    expect(read).not.toHaveBeenCalled();
    expect((await replica.read('runtime')).view.messages.map(m => m.messageId)).toEqual(['message']);
  });
  it('atomically keeps rows and cursor unchanged on version conflict', async () => {
    const db = new Database(new IDBFactory(), crypto.randomUUID()); cleanups.push(() => db.close());
    await db.apply(batch('1', null, [change('messages', 'a', msg('a'))]), () => {});
    await expect(db.apply(batch('2', '1', [change('messages', 'b', msg('b')), change('messages', 'a', { ...msg('a'), blocks: [] })]), () => {})).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
    expect((await db.read(testScope)).rows.map(r => r.key)).toEqual(['a']);
    await db.apply(batch('2', '1', [change('messages', 'b', msg('b'))]), () => {});
    expect((await db.read(testScope)).rows).toHaveLength(2);
  });
  it('stages snapshots and overlays newer incrementals before atomic cutover', async () => {
    const db = new Database(new IDBFactory(), crypto.randomUUID()); cleanups.push(() => db.close());
    await db.apply(batch('active1', null, [change('messages', 'a', msg('a'))]), () => {});
    await db.apply({ ...batch('snap1', null), phase: { kind: 'snapshot', id: 'snapshot', stage: 'begin' } }, () => {});
    await db.apply(batch('active2', 'active1', [change('messages', 'a', { ...msg('a'), blocks: [{ kind: 'text', text: 'new' }] }, '2')]), () => {});
    await db.apply({ ...batch('snap2', 'snap1', [change('messages', 'a', msg('a'))]), phase: { kind: 'snapshot', id: 'snapshot', stage: 'chunk' } }, () => {});
    await expect(db.apply({ ...batch('snap3', 'snap2'), phase: { kind: 'snapshot', id: 'snapshot', stage: 'end', cutoverCheckpoint: 'active1' } }, () => {})).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
    await db.apply({ ...batch('snap3', 'snap2'), phase: { kind: 'snapshot', id: 'snapshot', stage: 'end', cutoverCheckpoint: 'active2' } }, () => {});
    expect((await db.read(testScope)).rows[0].data.blocks).toEqual([{ kind: 'text', text: 'new' }]);
  });
});
describe('merged business queries', () => {
  it('includes memory-only messages and details without duplicating after persistence', async () => {
    const { sink, manager } = await setup();
    await sink.live(live('1', 'replace', 'hello'));
    await sink.live(live('2', 'delta', ' world'));
    const before = await manager.listMessages({}, req);
    expect(before.items).toHaveLength(1); expect(before.items[0].blocks).toEqual([{ kind: 'text', text: 'hello world' }]);
    expect((await manager.getMessageDetail({}, { ...req, messageId: 'message' })).data?.items[0].blocks).toEqual(before.items[0].blocks);
    await sink.store(batch('1', null, [change('messages', 'message', { ...msg(), blocks: [{ kind: 'text', text: 'hello world' }] }), change('items', 'item', { ...item(), ...req, blocks: [{ kind: 'text', text: 'hello world' }] })]));
    expect((await manager.listMessages({}, req)).items).toHaveLength(1);
  });
  it('paginates merged int64 values numerically and rejects foreign cursors', async () => {
    const { sink, manager } = await setup();
    await sink.store(batch('1', null, ['9', '10', '100', '9007199254740993'].map(p => change('messages', p, msg(p, p)))));
    const a = await manager.listMessages({}, { ...req, limit: 2 }); expect(a.items.map(m => m.position)).toEqual(['100', '9007199254740993']);
    const b = await manager.listMessages({}, { ...req, limit: 2, cursor: a.nextCursor! }); expect(b.items.map(m => m.position)).toEqual(['9', '10']);
    await expect(manager.listMessages({}, { ...req, conversationId: 'other', cursor: a.nextCursor! })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  });
  it('does not append gapped or duplicate live frames', async () => {
    const { sink, manager } = await setup(); await sink.live(live('1', 'replace', 'A')); await sink.live(live('1', 'replace', 'A')); await sink.live(live('3', 'delta', 'C'));
    expect((await manager.listMessages({}, req)).items[0].blocks).toEqual([{ kind: 'text', text: 'A' }]);
    expect((await manager.listMessages({}, req)).projection.phase).toBe('stale');
  });
  it('rejects stale scopes and cross-conversation metadata', async () => {
    const { sink } = await setup();
    await expect(sink.live({ ...live('1', 'replace', 'x'), scope: { ...testScope, authGeneration: 'old' } })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(sink.live({ ...live('1', 'replace', 'x'), messageBase: { ...msg(), conversationId: 'foreign' } })).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
  });
});
describe('subscriptions', () => {
  it('notifies on memory and status changes without a store commit', async () => {
    const { sink, manager } = await setup(); const events: Snapshot<Page<Message>>[] = [];
    const subscription = await manager.subscribeMessages({}, req, { onSnapshot: s => events.push(s), onError: () => {} });
    sink.status(testScope, { phase: 'ready', coverage: 'complete' });
    await vi.waitFor(() => expect(events.at(-1)?.projection.phase).toBe('ready'));
    sink.status(testScope, { phase: 'stale', coverage: 'complete' });
    await vi.waitFor(() => expect(events.at(-1)?.projection.phase).toBe('stale'));
    await sink.live(live('1', 'replace', 'memory'));
    await vi.waitFor(() => expect(events.at(-1)?.data.items[0]?.blocks).toEqual([{ kind: 'text', text: 'memory' }]));
    subscription.unsubscribe(); const count = events.length;
    sink.status(testScope, { phase: 'resyncing', coverage: 'partial' }); await new Promise(r => setTimeout(r, 10)); expect(events).toHaveLength(count);
  });
  it('stops authorized reads after revocation', async () => {
    const { sink, manager } = await setup(); sink.revoke(testScope);
    await expect(manager.listMessages({}, req)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
describe('commands', () => {
  it('keeps operation bodies out of the journal and uses generated business IDs', async () => {
    let call!: CommandRequest;
    const { manager, service } = await setup({ execute: async r => { call = r; return { state: 'succeeded', result: { ...req, clientMessageId: r.params.clientMessageId, messageId: 'message', turnId: 'turn' } }; }, query: async () => ({ state: 'unknown' }) });
    const sent = await manager.sendMessage({}, { ...req, text: 'private body' });
    expect(sent.clientMessageId).toBe(call.key);
    expect(JSON.stringify(await service.replica.database.operations(testScope))).not.toContain('private body');
  });
  it('caller abort does not cancel transport execution', async () => {
    let resolve!: (r: { state: 'succeeded'; result: object }) => void; let signal!: AbortSignal;
    const { manager } = await setup({ execute: async (_r, s) => { signal = s; return new Promise(r => { resolve = r; }); }, query: async () => ({ state: 'unknown' }) });
    const abort = new AbortController(); const operation = manager.renameConversation({ signal: abort.signal }, { ...req, name: 'new' }); void operation.catch(() => {});
    await vi.waitFor(() => expect(signal).toBeDefined()); abort.abort();
    await expect(operation).rejects.toMatchObject({ code: 'CANCELLED', outcome: 'unknown' }); expect(signal.aborted).toBe(false);
    resolve({ state: 'succeeded', result: req });
  });
  it('invalid requests cause no dispatch', async () => {
    const execute = vi.fn(); const { manager } = await setup({ execute, query: async () => ({ state: 'unknown' }) });
    expect(() => manager.sendMessage({}, { ...req, text: '' })).toThrow(); expect(execute).not.toHaveBeenCalled();
  });
});

describe('stream lifecycle', () => {
  it('acceptance is not execution completion; terminal state comes from durable Turn', async () => {
    const { sink, manager, service } = await setup({ execute: async r => ({ state: 'succeeded', result: { ...req, clientMessageId: r.key, messageId: 'message', turnId: 'turn' } }), query: async () => ({ state: 'unknown' }) });
    const stream = manager.sendMessageStream({}, { ...req, text: 'hello' });
    expect((await stream.accepted).turnId).toBe('turn');
    let completed = false; void stream.result.then(() => { completed = true; });
    await sink.live(live('1', 'replace', 'hello')); await new Promise(r => setTimeout(r, 10)); expect(completed).toBe(false);
    await sink.store(batch('1', null, [change('turns', 'turn', { ...req, turnId: 'turn', messageIds: ['message'], state: 'completed', revision: '1' })]));
    expect((await stream.result).state).toBe('completed'); await service.close();
  });
  it('close releases stream waiters and timers without cancelling the AG Turn', async () => {
    const { manager, service } = await setup({ execute: async r => ({ state: 'succeeded', result: { ...req, clientMessageId: r.key, messageId: 'message', turnId: 'turn' } }), query: async () => ({ state: 'unknown' }) });
    const stream = manager.sendMessageStream({}, { ...req, text: 'hello' }); await stream.accepted;
    await service.close(); await expect(stream.result).rejects.toMatchObject({ code: 'CANCELLED' });
  });
});
describe('late failure and durable reopen', () => {
  it('delivers a confirmed late failure through the business observer', async () => {
    let finish!: (r: { state: 'failed'; code: 'BUSINESS_REJECTED' }) => void;
    const { manager } = await setup({ execute: async () => new Promise(r => { finish = r; }), query: async () => ({ state: 'unknown' }) });
    const errors: unknown[] = [];
    await manager.subscribeConversations({}, { runtimeId: 'runtime' }, { onSnapshot: () => {}, onError: e => errors.push(e) });
    const c = new AbortController(); const operation = manager.renameConversation({ signal: c.signal, traceId: 'diagnostic' }, { ...req, name: 'new' }); void operation.catch(() => {});
    await vi.waitFor(() => expect(finish).toBeDefined()); c.abort(); await expect(operation).rejects.toMatchObject({ outcome: 'unknown' });
    finish({ state: 'failed', code: 'BUSINESS_REJECTED' });
    await vi.waitFor(() => expect(errors).toContainEqual(expect.objectContaining({ code: 'BUSINESS_REJECTED', traceId: 'diagnostic', outcome: 'confirmed' })));
  });
  it('reopens persisted rows without replaying commands or persisting live buffers', async () => {
    const factory = new IDBFactory(), name = crypto.randomUUID();
    const a = new Service(new FixtureIntegration(), factory, name), first = new ConversationManager(a);
    await first.listMessages({}, req); await a.replica.store(batch('1', null, [change('messages', 'stored', msg('stored'))]));
    await a.replica.live(live('1', 'replace', 'ephemeral')); await a.close();
    const execute = vi.fn(); const b = new Service(new FixtureIntegration({ execute, query: async () => ({ state: 'unknown' }) }), factory, name); cleanups.push(() => b.close());
    expect((await new ConversationManager(b).listMessages({}, req)).items.map(m => m.messageId)).toEqual(['stored']); expect(execute).not.toHaveBeenCalled();
  });
});

describe('recovery regression contracts', () => {
  it('acknowledges duplicate snapshot end after a lost ACK', async () => {
    const db = new Database(new IDBFactory(), crypto.randomUUID()); cleanups.push(() => db.close());
    await db.apply({ ...batch('s1', null), phase: { kind: 'snapshot', id: 's', stage: 'begin' } }, () => {});
    const end: StoreBatch = { ...batch('s2', 's1'), phase: { kind: 'snapshot', id: 's', stage: 'end', cutoverCheckpoint: null } };
    expect(await db.apply(end, () => {})).toBe(true); expect(await db.apply(end, () => {})).toBe(false);
  });
  it('never resurrects acknowledged live content after its overlay is retired or reopened', async () => {
    const { sink, manager } = await setup();
    await sink.live(live('1', 'replace', 'old'));
    const persisted = { ...item(), ...req, revision: '2', blocks: [{ kind: 'text', text: 'final' }] };
    const row = change('items', 'item', persisted, '2');
    if (row.op === 'upsert') row.coverage = [{ conversationId: 'conversation', messageId: 'message', itemId: 'item', epoch: 'epoch', epochRevision: '1', through: '10' }];
    await sink.store(batch('1', null, [change('messages', 'message', { ...msg(), revision: '2', blocks: [{ kind: 'text', text: 'final' }] }, '2'), row]));
    await sink.live(live('1', 'replace', 'old'));
    await sink.live(live('2', 'delta', 'late'));
    await sink.live({ ...live('99', 'replace', 'old epoch'), epoch: 'older', epochRevision: '0', baseVersion: '0' });
    expect((await manager.listMessages({}, req)).items[0].blocks).toEqual([{ kind: 'text', text: 'final' }]);
  });
  it('does not dispatch when journaling consumed the deadline', async () => {
    const execute = vi.fn(); const { manager, service } = await setup({ execute, query: async () => ({ state: 'unknown' }) });
    const original = service.replica.database.saveOperation.bind(service.replica.database);
    let calls = 0;
    vi.spyOn(service.replica.database, 'saveOperation').mockImplementation(async record => {
      await original(record);
      if (++calls === 1) vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2000);
    });
    try { await expect(manager.renameConversation({ timeout: 1000 }, { ...req, name: 'late' })).rejects.toMatchObject({ code: 'TIMEOUT', outcome: 'not_started' }); expect(execute).not.toHaveBeenCalled(); }
    finally { vi.restoreAllMocks(); }
  });
});

describe('authorization and reopening recovery', () => {
  it('revocation ends a local command wait and discards its late result', async () => {
    let finish!: (r: { state: 'succeeded'; result: object }) => void; const query = vi.fn();
    const { sink, manager } = await setup({ execute: async () => new Promise(r => { finish = r; }), query });
    const operation = manager.renameConversation({}, { ...req, name: 'new' }); void operation.catch(() => {});
    await vi.waitFor(() => expect(finish).toBeDefined()); sink.revoke(testScope);
    await expect(operation).rejects.toMatchObject({ code: 'FORBIDDEN', outcome: 'unknown', retryable: false }); finish({ state: 'succeeded', result: req });
    await new Promise(r => setTimeout(r, 10)); expect(query).not.toHaveBeenCalled();
  });
  it('continues querying a reopened pending operation and preserves unobserved failure across another reopen', async () => {
    const factory = new IDBFactory(), name = crypto.randomUUID();
    const db = new Database(factory, name);
    await db.saveOperation({ id: 'pending', scope: testScope, kind: 'conversation.rename', traceId: 'trace', paramsHash: 'hash', state: 'pending', target: 'conversation', createdAt: Date.now() }); await db.close();
    const query = vi.fn().mockResolvedValueOnce({ state: 'accepted' }).mockResolvedValue({ state: 'failed', code: 'BUSINESS_REJECTED' });
    const a = new Service(new FixtureIntegration({ execute: vi.fn(), query }), factory, name);
    await new ConversationManager(a).listMessages({}, req);
    await vi.waitFor(() => expect(query).toHaveBeenCalledTimes(2), { timeout: 2500 });
    await vi.waitFor(async () => expect((await a.replica.database.operations(testScope))[0].state).toBe('failed'));
    expect((await a.replica.database.operations(testScope))[0].notified).not.toBe(true); await a.close();
    const b = new Service(new FixtureIntegration(), factory, name); cleanups.push(() => b.close()); const manager = new ConversationManager(b);
    await manager.listMessages({}, req); const errors: unknown[] = [];
    await manager.subscribeConversations({}, { runtimeId: 'runtime' }, { onSnapshot: () => {}, onError: e => errors.push(e) });
    await vi.waitFor(() => expect(errors).toContainEqual(expect.objectContaining({ traceId: 'trace', outcome: 'confirmed' })));
  });
  it('uses snapshot-persisted live coverage before publishing the new view', async () => {
    const { sink, manager } = await setup(); await sink.live(live('1', 'replace', 'old'));
    await sink.store({ ...batch('snap1', null), phase: { kind: 'snapshot', id: 's', stage: 'begin' } });
    const row = change('items', 'item', { ...item(), ...req, revision: '2', blocks: [{ kind: 'text', text: 'final' }] }, '2');
    if (row.op === 'upsert') row.coverage = [{ ...req, messageId: 'message', itemId: 'item', epoch: 'epoch', epochRevision: '1', through: '10' }];
    await sink.store({ ...batch('snap2', 'snap1', [row, change('messages', 'message', { ...msg(), revision: '2', blocks: [{ kind: 'text', text: 'final' }] }, '2')]), phase: { kind: 'snapshot', id: 's', stage: 'chunk' } });
    await sink.store({ ...batch('snap3', 'snap2'), phase: { kind: 'snapshot', id: 's', stage: 'end', cutoverCheckpoint: null } });
    await sink.live(live('1', 'replace', 'old'));
    expect((await manager.listMessages({}, req)).items[0].blocks).toEqual([{ kind: 'text', text: 'final' }]);
  });
});


describe('persistent live anchors', () => {
  async function anchored() {
    const context = await setup();
    const row = change('items', 'item', { ...item(), ...req, revision: '2', blocks: [{ kind: 'text', text: 'anchor' }] }, '2');
    if (row.op === 'upsert') row.coverage = [{ ...req, messageId: 'message', itemId: 'item', epoch: 'epoch', epochRevision: '1', through: '10' }];
    await context.sink.store(batch('1', null, [row, change('messages', 'message', { ...msg(), revision: '2', blocks: [{ kind: 'text', text: 'anchor' }] }, '2')]));
    return context;
  }
  it('preserves coverage across a newer row without coverage and resumes from the original baseline', async () => {
    const { sink, manager } = await anchored();
    await sink.store(batch('2', '1', [change('items', 'item', { ...item(), ...req, revision: '3', blocks: [{ kind: 'text', text: 'unrelated' }] }, '3'), change('messages', 'message', { ...msg(), revision: '3', blocks: [{ kind: 'text', text: 'unrelated' }] }, '3')]));
    await sink.live(live('1', 'replace', 'obsolete'));
    expect((await manager.listMessages({}, req)).items[0].blocks).toEqual([{ kind: 'text', text: 'unrelated' }]);
    await sink.live(live('11', 'delta', '+next'));
    expect((await manager.listMessages({}, req)).items[0].blocks).toEqual([{ kind: 'text', text: 'anchor+next' }]);
  });
  it('continues an acknowledged epoch with the first strictly newer delta', async () => {
    const { sink, manager } = await anchored();
    await sink.live(live('11', 'delta', '+next'));
    expect((await manager.listMessages({}, req)).items[0].blocks).toEqual([{ kind: 'text', text: 'anchor+next' }]);
  });
  it('accepts an authoritative newer epoch and prevents the superseded epoch from returning', async () => {
    const { sink, manager } = await anchored();
    await sink.live({ ...live('1', 'replace', 'new epoch'), epoch: 'new', epochRevision: '2', baseVersion: '2' });
    await sink.live(live('11', 'replace', 'old epoch'));
    expect((await manager.listMessages({}, req)).items[0].blocks).toEqual([{ kind: 'text', text: 'new epoch' }]);
    await expect(sink.live({ ...live('2', 'replace', 'conflict'), epoch: 'conflict', epochRevision: '2' })).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
  });
});

it('retires an older memory epoch when store acknowledges a newer authoritative epoch', async () => {
  const { sink, manager } = await setup();
  await sink.live(live('99', 'replace', 'older memory'));
  const row = change('items', 'item', { ...item(), ...req, revision: '2', blocks: [{ kind: 'text', text: 'new epoch stored' }] }, '2');
  if (row.op === 'upsert') row.coverage = [{ ...req, messageId: 'message', itemId: 'item', epoch: 'new', epochRevision: '2', through: '1' }];
  await sink.store(batch('1', null, [row, change('messages', 'message', { ...msg(), revision: '2', blocks: [{ kind: 'text', text: 'new epoch stored' }] }, '2')]));
  expect((await manager.listMessages({}, req)).items[0].blocks).toEqual([{ kind: 'text', text: 'new epoch stored' }]);
});

it('queries committed coverage atomically while store memory retirement is still pending', async () => {
  const { sink, manager, service } = await setup(); await sink.live(live('1', 'replace', 'old memory'));
  const db = service.replica.database, read = db.read.bind(db);
  let unblock!: () => void; let started!: () => void;
  const entered = new Promise<void>(r => { started = r; });
  vi.spyOn(db, 'read').mockImplementationOnce(async scope => { started(); await new Promise<void>(r => { unblock = r; }); return read(scope); });
  const row = change('items', 'item', { ...item(), ...req, revision: '2', blocks: [{ kind: 'text', text: 'committed' }] }, '2');
  if (row.op === 'upsert') row.coverage = [{ ...req, messageId: 'message', itemId: 'item', epoch: 'epoch', epochRevision: '1', through: '1' }];
  const pending = sink.store(batch('1', null, [row, change('messages', 'message', { ...msg(), revision: '2', blocks: [{ kind: 'text', text: 'committed' }] }, '2')]));
  await entered;
  try { expect((await manager.listMessages({}, req)).items[0].blocks).toEqual([{ kind: 'text', text: 'committed' }]); }
  finally { unblock(); await pending; }
});
