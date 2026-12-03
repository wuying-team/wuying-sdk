import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { Service } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/service';
import { ProductionIntegration } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/integrate/gateway/production-integration';
import { ConversationManager } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/manager/conversation-manager';
import { testScope } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/test-fixture';
import { canonical } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/common';

beforeEach(() => vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']}));
afterEach(() => vi.useRealTimers());
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise<void>(resolve => setImmediate(resolve)); };
const until = async (predicate: () => boolean) => { for (let i = 0; i < 100 && !predicate(); i++) await flush(); expect(predicate()).toBe(true); };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(accept => {resolve = accept;}); return {promise, resolve}; }
function fixture() {
  const cid = 'f495da51-435c-4c9c-941d-bf31cc874087';
  const integration = new ProductionIntegration({authCode: 'offline-fixture'}, {clientId: 'offline-fixture', readinessMode: 'scoped'});
  const target = {scope: testScope, target: 'fixture-controller', agents: [], session: 'fixture-control'};
  const group = {groupId: 'agv_fixture_group', conversationId: cid, controllerUserId: target.target, membershipGeneration: 1,
    status: 'ready', state: 'ready', hasUpdates: false, targetSeq: '1', receivedSeq: '1', appliedSeq: '1'};
  let groups: Record<string, unknown>[] = [], state = {...group}, current = true;
  const directory = vi.fn(async (_query: unknown): Promise<{groups: Record<string, unknown>[]; hasMore: boolean; nextCursor: string | null}> => ({groups, hasMore: false, nextCursor: null}));
  const sync = vi.fn(async (_id: string) => {});
  const client = {listDirectoryPage: directory, syncGroup: sync, getGroupSyncState: () => state,
    isCurrentGroupMembership: () => current, listGroupSyncStates: () => [], linkState: () => 'ready'};
  const rpc = vi.fn(async (_target: unknown, method: string, params: Record<string, unknown>) => {
    expect(method).toBe('gateway.newSession');
    return {conversation: {id: params.conversationId}};
  });
  Object.assign(integration, {targets: new Map([[testScope.runtimeId, target]]), controlReady: true,
    catalogFacts: new WeakMap([[target, {routes: true, agents: true, models: true}]]), messages: client, rpc, connectRuntime: undefined,
    ready: async () => ({principal: {tenantId: testScope.tenantId, userId: testScope.userId}, scopes: [testScope]}),
    start: async (sink: unknown) => {Object.assign(integration, {sink});}, close: async () => {Object.assign(integration, {closed: true});}});
  const service = new Service(integration, new IDBFactory()), manager = new ConversationManager(service);
  const request = {runtimeId: testScope.runtimeId, conversationId: cid, mode: 'single' as const, agentId: 'fixture-agent', name: 'readiness race fixture'};
  const create = (ctx: {signal?: AbortSignal; timeout?: number} = {}) => manager.createConversation({timeout: 10000, ...ctx}, request, {mutationId: 'fixture-create'});
  const bindings = () => (integration as unknown as {bindings: Map<string, unknown>}).bindings;
  return {cid, integration, service, manager, target, group, client, directory, sync, rpc, create, request, bindings,
    ready: () => {groups = [{...group}];}, setGroups: (value: Record<string, unknown>[]) => {groups = value;},
    setState: (value: Partial<typeof group>) => {state = {...state, ...value};}, revokeMembership: () => {current = false;}};
}

describe('confirmed SDK create to asynchronous IM group readiness', () => {
  it('starts only after the real durable create ACK, then observes 0→1 without another business write', async () => {
    const s = fixture(), ack = deferred<{conversation: {id: string}}>();
    s.rpc.mockImplementationOnce(() => ack.promise);
    let returned = false;
    const created = s.create().then(value => {returned = true; return value;});
    try {
      await until(() => s.rpc.mock.calls.length === 1);
      await vi.advanceTimersByTimeAsync(500);
      expect(s.directory).not.toHaveBeenCalled();
      ack.resolve({conversation: {id: s.cid}});
      await until(() => s.directory.mock.calls.length === 1);
      expect((await s.service.replica.database.operations(testScope))[0].state).toBe('succeeded');
      expect(returned).toBe(false);
      s.ready(); await vi.advanceTimersByTimeAsync(250); await flush();
      expect(await created).toEqual({runtimeId: testScope.runtimeId, conversationId: s.cid});
      expect(s.rpc).toHaveBeenCalledOnce(); expect(s.directory).toHaveBeenCalledTimes(2); expect(s.sync).toHaveBeenCalledOnce();
      expect(s.bindings().has(canonical([testScope, s.cid]))).toBe(true);
      expect((await s.manager.syncConversation({}, {runtimeId: testScope.runtimeId, conversationId: s.cid})).state).toBe('ready');
      expect(s.rpc.mock.calls.map(call => call[1])).toEqual(['gateway.newSession']);
    } finally {await s.service.close();}
  });
  it('uses the actual SDK-allocated receipt CID and preserves integrations without the optional hook', async () => {
    const s = fixture();
    const {conversationId: _unused, ...request} = s.request;
    s.directory.mockImplementation(async () => ({groups: [{...s.group, conversationId: s.rpc.mock.calls[0][2].conversationId}], hasMore: false, nextCursor: null}));
    s.client.getGroupSyncState = () => ({...s.group, conversationId: s.rpc.mock.calls[0][2].conversationId as string});
    try {
      const created = await s.manager.createConversation({timeout: 10000}, request, {mutationId: 'sdk-allocated'});
      expect(created.conversationId).toBe(s.rpc.mock.calls[0][2].conversationId);
      expect(s.directory).toHaveBeenCalledOnce();
      delete (s.integration.groupSync as {created?: unknown}).created;
      await s.manager.createConversation({}, {...request, name: 'old integration fixture'}, {mutationId: 'no-hook'});
      expect(s.directory).toHaveBeenCalledOnce(); expect(s.rpc).toHaveBeenCalledTimes(2);
    } finally {await s.service.close();}
  });
  it('does not grant ordinary sync a retry without a confirmed create receipt', async () => {
    const s = fixture();
    try {
      await expect(s.manager.syncConversation({}, {runtimeId: testScope.runtimeId, conversationId: s.cid})).rejects.toMatchObject({code: 'NOT_FOUND'});
      await vi.advanceTimersByTimeAsync(2000);
      expect(s.directory).toHaveBeenCalledOnce(); expect(s.rpc).not.toHaveBeenCalled();
    } finally {await s.service.close();}
  });
  it('retains the successful receipt when no group appears, bounded to eight read attempts', async () => {
    const s = fixture(), created = s.create();
    try {
      await until(() => s.directory.mock.calls.length === 1);
      await vi.advanceTimersByTimeAsync(2000); await flush();
      expect(await created).toEqual({runtimeId: testScope.runtimeId, conversationId: s.cid});
      expect(s.directory).toHaveBeenCalledTimes(8); expect(s.sync).not.toHaveBeenCalled(); expect(s.bindings().size).toBe(0);
      expect((await s.service.replica.database.operations(testScope))[0]).toMatchObject({state: 'succeeded'});
      expect(s.rpc).toHaveBeenCalledOnce();
    } finally {await s.service.close();}
  });
  it('waits for the protocol preparing enum and never activates that group prematurely', async () => {
    const s = fixture(); s.setGroups([{...s.group, status: 'preparing'}]);
    const created = s.create();
    try {
      await until(() => s.directory.mock.calls.length === 1); expect(s.sync).not.toHaveBeenCalled();
      s.ready(); await vi.advanceTimersByTimeAsync(250); await flush();
      expect(await created).toMatchObject({conversationId: s.cid});
      expect(s.sync).toHaveBeenCalledOnce(); expect(s.bindings().size).toBe(1); expect(s.rpc).toHaveBeenCalledOnce();
    } finally {await s.service.close();}
  });
  it.each(['closing', 'closed'] as const)('refuses a protocol %s group instead of waiting or fabricating readiness', async status => {
    const s = fixture(); s.setGroups([{...s.group, status}]);
    try {
      await expect(s.create()).rejects.toMatchObject({code: 'FORBIDDEN', outcome: 'unknown'});
      expect(s.directory).toHaveBeenCalledOnce(); expect(s.sync).not.toHaveBeenCalled(); expect(s.bindings().size).toBe(0); expect(s.rpc).toHaveBeenCalledOnce();
      expect((await s.service.replica.database.operations(testScope))[0].state).toBe('succeeded');
    } finally {await s.service.close();}
  });
  it('ends a hung read at the shared deadline and never starts another query after the late result', async () => {
    const s = fixture(), reply = deferred<Awaited<ReturnType<typeof s.directory>>>();
    s.directory.mockImplementationOnce(() => reply.promise);
    const created = s.create();
    try {
      await until(() => s.directory.mock.calls.length === 1);
      await vi.advanceTimersByTimeAsync(5000); await flush();
      expect(await created).toMatchObject({conversationId: s.cid});
      reply.resolve({groups: [], hasMore: false, nextCursor: null}); await flush(); await vi.advanceTimersByTimeAsync(1000);
      expect(s.directory).toHaveBeenCalledOnce(); expect(s.bindings().size).toBe(0); expect(s.rpc).toHaveBeenCalledOnce();
    } finally {await s.service.close();}
  });
  it('cancels a lone barrier without a later directory query or a repeated creation', async () => {
    const s = fixture(), cancel = new AbortController(), created = s.create({signal: cancel.signal});
    try {
      await until(() => s.directory.mock.calls.length === 1); cancel.abort(); await flush();
      expect(await created).toMatchObject({conversationId: s.cid});
      await vi.advanceTimersByTimeAsync(5000);
      expect(s.directory).toHaveBeenCalledOnce(); expect(s.rpc).toHaveBeenCalledOnce(); expect(s.bindings().size).toBe(0);
    } finally {await s.service.close();}
  });
  it('retains the lifecycle fence after a committed create when the SDK closes during readiness', async () => {
    const s = fixture(), created = s.create().catch(error => error);
    await until(() => s.directory.mock.calls.length === 1);
    expect((await s.service.replica.database.operations(testScope))[0].state).toBe('succeeded');
    await s.service.close();
    expect(await created).toMatchObject({code: 'CLIENT_CLOSED', outcome: 'unknown'});
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.directory).toHaveBeenCalledOnce(); expect(s.bindings().size).toBe(0); expect(s.rpc).toHaveBeenCalledOnce();
  });
  it('merges concurrent receipt replays and lets one cancelled caller leave the other waiter active', async () => {
    const s = fixture(), cancel = new AbortController(), first = s.create({signal: cancel.signal});
    try {
      await until(() => s.directory.mock.calls.length === 1);
      const second = s.create(); await flush();
      cancel.abort(); await flush(); expect(await first).toMatchObject({conversationId: s.cid});
      s.ready(); await vi.advanceTimersByTimeAsync(250); await flush();
      expect(await second).toMatchObject({conversationId: s.cid});
      expect(s.directory).toHaveBeenCalledTimes(2); expect(s.rpc).toHaveBeenCalledOnce(); expect(s.sync).toHaveBeenCalledOnce();
    } finally {await s.service.close();}
  });
  it('lets a new ordinary sync wait for a cancelled last waiter’s late I/O, then verify afresh', async () => {
    const s = fixture(), cancel = new AbortController(), reply = deferred<Awaited<ReturnType<typeof s.directory>>>();
    s.directory.mockImplementationOnce(() => reply.promise);
    const created = s.create({signal: cancel.signal});
    try {
      await until(() => s.directory.mock.calls.length === 1); cancel.abort(); await flush();
      expect(await created).toMatchObject({conversationId: s.cid});
      const resumed = s.manager.syncConversation({timeout: 2000}, {runtimeId: testScope.runtimeId, conversationId: s.cid});
      await flush(); expect(s.directory).toHaveBeenCalledOnce(); expect(s.sync).not.toHaveBeenCalled();
      s.ready(); reply.resolve({groups: [{...s.group}], hasMore: false, nextCursor: null}); await flush();
      expect((await resumed).state).toBe('ready');
      expect(s.directory).toHaveBeenCalledTimes(2); expect(s.sync).toHaveBeenCalledOnce(); expect(s.bindings().size).toBe(1);
      expect(s.rpc).toHaveBeenCalledOnce();
    } finally {await s.service.close();}
  });
  it.each(['cancel', 'deadline'] as const)('does not restart after the replacement waiter’s own %s while the old permit is settling', async boundary => {
    const s = fixture(), firstCancel = new AbortController(), nextCancel = new AbortController(), reply = deferred<Awaited<ReturnType<typeof s.directory>>>();
    s.directory.mockImplementationOnce(() => reply.promise);
    const created = s.create({signal: firstCancel.signal});
    try {
      await until(() => s.directory.mock.calls.length === 1); firstCancel.abort(); await flush(); await created;
      const resumed = s.manager.syncConversation({timeout: 1000, signal: nextCancel.signal}, {runtimeId: testScope.runtimeId, conversationId: s.cid}).catch(error => error);
      await flush();
      if(boundary === 'cancel') nextCancel.abort(); else await vi.advanceTimersByTimeAsync(1000);
      await flush(); expect(await resumed).toMatchObject({code: boundary === 'cancel' ? 'CANCELLED' : 'TIMEOUT'});
      s.ready(); reply.resolve({groups: [{...s.group}], hasMore: false, nextCursor: null}); await flush(); await vi.advanceTimersByTimeAsync(1000);
      expect(s.directory).toHaveBeenCalledOnce(); expect(s.sync).not.toHaveBeenCalled(); expect(s.bindings().size).toBe(0); expect(s.rpc).toHaveBeenCalledOnce();
    } finally {await s.service.close();}
  });
  it('settles an existing ordinary activation before starting its confirmed-create retry', async () => {
    const s = fixture(), reply = deferred<Awaited<ReturnType<typeof s.directory>>>();
    s.directory.mockImplementationOnce(() => reply.promise);
    const ordinary = s.manager.syncConversation({}, {runtimeId: testScope.runtimeId, conversationId: s.cid}).catch(error => error);
    try {
      await until(() => s.directory.mock.calls.length === 1);
      const created = s.create(); await until(() => s.rpc.mock.calls.length === 1); await flush();
      expect(s.directory).toHaveBeenCalledOnce();
      s.ready(); reply.resolve({groups: [], hasMore: false, nextCursor: null}); await flush();
      expect(await ordinary).toMatchObject({code: 'NOT_FOUND'});
      expect(await created).toMatchObject({conversationId: s.cid});
      expect(s.directory).toHaveBeenCalledTimes(2); expect(s.sync).toHaveBeenCalledOnce(); expect(s.rpc).toHaveBeenCalledOnce();
    } finally {await s.service.close();}
  });
  it.each(['client', 'epoch', 'target'] as const)('rejects a retired %s after ACK without binding a late result or replaying creation', async retired => {
    const s = fixture(), created = s.create(); const outcome = created.catch(error => error);
    try {
      await until(() => s.directory.mock.calls.length === 1);
      if (retired === 'client') Object.assign(s.integration, {messages: {...s.client}});
      else if (retired === 'epoch') Object.assign(s.integration, {connectionEpoch: 1});
      else Object.assign(s.integration, {targets: new Map([[testScope.runtimeId, {...s.target}]])});
      await vi.advanceTimersByTimeAsync(250); await flush();
      expect(await outcome).toMatchObject({code: 'FORBIDDEN', outcome: 'unknown'});
      expect((await s.service.replica.database.operations(testScope))[0].state).toBe('succeeded');
      expect(s.directory).toHaveBeenCalledOnce(); expect(s.bindings().size).toBe(0); expect(s.rpc).toHaveBeenCalledOnce();
    } finally {await s.service.close();}
  });
  it('stops on ambiguity or a repeated cursor, and never calls either a pending group', async () => {
    for (const kind of ['ambiguous', 'cursor'] as const) {
      const s = fixture();
      if (kind === 'ambiguous') s.setGroups([{...s.group}, {...s.group, groupId: 'agv_fixture_other'}]);
      else s.directory.mockImplementation(async () => ({groups: [], hasMore: true, nextCursor: 'same-cursor'}));
      try {
        expect(await s.create()).toMatchObject({conversationId: s.cid});
        expect(s.directory).toHaveBeenCalledTimes(kind === 'ambiguous' ? 1 : 2);
        expect(s.bindings().size).toBe(0); expect(s.sync).not.toHaveBeenCalled(); expect(s.rpc).toHaveBeenCalledOnce();
      } finally {await s.service.close();}
    }
  });
  it('shares a twenty-page budget across retries rather than restarting it for each miss', async () => {
    const s = fixture(); let pages = 0;
    s.directory.mockImplementation(async () => {pages++; return {groups: [], hasMore: pages % 3 !== 0, nextCursor: pages % 3 ? `page-${pages}` : null};});
    const created = s.create();
    try {
      await until(() => s.directory.mock.calls.length === 3);
      await vi.advanceTimersByTimeAsync(2000); await flush();
      expect(await created).toMatchObject({conversationId: s.cid});
      expect(s.directory).toHaveBeenCalledTimes(20); expect(s.rpc).toHaveBeenCalledOnce(); expect(s.bindings().size).toBe(0);
    } finally {await s.service.close();}
  });
  it('keeps the original create deadline instead of starting a new five-second budget after ACK', async () => {
    const s = fixture(), ack = deferred<{conversation: {id: string}}>();
    s.rpc.mockImplementationOnce(() => ack.promise);
    const started = Date.now(), created = s.create();
    try {
      await until(() => s.rpc.mock.calls.length === 1); await vi.advanceTimersByTimeAsync(9000);
      ack.resolve({conversation: {id: s.cid}}); await until(() => s.directory.mock.calls.length === 1);
      await vi.advanceTimersByTimeAsync(1000); await flush();
      expect(await created).toMatchObject({conversationId: s.cid}); expect(Date.now() - started).toBe(10000);
      expect(s.directory.mock.calls.length).toBeLessThanOrEqual(4); expect(s.rpc).toHaveBeenCalledOnce();
    } finally {await s.service.close();}
  });
  it('rejects a membership generation changed during synchronization and preserves the committed receipt', async () => {
    const s = fixture(); s.ready();
    s.sync.mockImplementationOnce(async () => {s.setState({membershipGeneration: 2}); s.revokeMembership();});
    try {
      await expect(s.create()).rejects.toMatchObject({code: 'FORBIDDEN', outcome: 'unknown'});
      expect((await s.service.replica.database.operations(testScope))[0].state).toBe('succeeded');
      expect(s.directory).toHaveBeenCalledOnce(); expect(s.sync).toHaveBeenCalledOnce(); expect(s.bindings().size).toBe(0); expect(s.rpc).toHaveBeenCalledOnce();
    } finally {await s.service.close();}
  });
});
