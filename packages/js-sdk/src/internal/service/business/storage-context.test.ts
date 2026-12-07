import { expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { Service } from './service';
import { ProductionIntegration } from '../../integrate/gateway/production-integration';
import { testScope } from './test-fixture';
import { FixtureIntegration } from './test-fixture';
const ref = { runtimeId: 'runtime', conversationId: 'conversation' };
it('returns a scoped one-shot result and rejects mismatched identities', async () => {
 const read = vi.fn().mockResolvedValue({ schemaVersion: 1, conversationId: ref.conversationId, state: 'ready', productType: 'AIStorage', driveType: 'imGroup', imGroupId: 'ordinary', storageEnvironment: 'online' });
 const integration = Object.assign(new FixtureIntegration(), { read });
 const service = new Service(integration, new IDBFactory(), crypto.randomUUID());
 try {
  const manager = service;
  expect(await manager.storageContext({}, ref)).toMatchObject({ ...ref, imGroupId: 'ordinary' });
  expect(read.mock.calls[0][1]).toBe('storageContext');
  read.mockResolvedValue({ schemaVersion: 1, conversationId: 'other', state: 'unbound' });
  await expect(manager.storageContext({}, ref)).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
  read.mockResolvedValue({ schemaVersion: 1, conversationId: ref.conversationId, state: 'unbound' });
  expect(await manager.storageContext({}, ref)).toEqual({ ...ref, schemaVersion: 1, state: 'unbound' });
 } finally { await service.close(); }
});

it('cancels only the caller wait and leaves the shared runtime usable', async () => {
 let complete!: (value: unknown) => void;
 let transportSignal: AbortSignal | undefined;
 const read = vi.fn((_scope, _kind, _params, signal) => { transportSignal = signal; return new Promise(resolve => { complete = resolve; }); });
 const integration = Object.assign(new FixtureIntegration(), { read });
 const service = new Service(integration, new IDBFactory(), crypto.randomUUID());
 try {
  const manager = service, controller = new AbortController();
  const request = manager.storageContext({ signal: controller.signal }, ref);
  const rejected = expect(request).rejects.toMatchObject({ code: 'CANCELLED' });
  await vi.waitFor(() => expect(read).toHaveBeenCalled()); controller.abort(); await rejected;
  expect(transportSignal?.aborted).toBe(false);
  complete({ schemaVersion: 1, conversationId: ref.conversationId, state: 'unbound' });
  expect(await service.runtimes({})).toBeDefined();
 } finally { await service.close(); }
});

it('uses advertised capabilities to reject old Gateway without sending the unsupported read', async () => {
 const integration = new ProductionIntegration({ loginToken: 'test', sessionId: 'session', endUserId: 'user' }, { clientId: 'test' });
 vi.spyOn(integration as any, 'target').mockReturnValue({ target: 'machine', scope: testScope });
 const rpc = vi.spyOn(integration as any, 'rpc').mockResolvedValue({ methods: ['gateway.getSession'] });
 try {
  await expect(integration.read(testScope, 'storageContext', { schemaVersion: 1, conversationId: 'conversation' })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  expect(rpc).toHaveBeenCalledTimes(1);
  rpc.mockResolvedValueOnce({ methods: ['gateway.getConversationStorageContext'] }).mockResolvedValueOnce({ state: 'unbound' });
  expect(await integration.read(testScope, 'storageContext', { schemaVersion: 1, conversationId: 'conversation' })).toEqual({ state: 'unbound' });
  expect(rpc.mock.calls.at(-1)?.[1]).toBe('gateway.getConversationStorageContext');
 } finally { await integration.close(); }
});

it('rejects malformed wire objects and coercible enum values', async () => {
 const read = vi.fn();
 const service = new Service(Object.assign(new FixtureIntegration(), { read }), new IDBFactory(), crypto.randomUUID());
 try {
  const manager = service;
  for (const value of [null, [], 'invalid',
   { schemaVersion: 1, conversationId: ref.conversationId, state: 'ready', productType: 'AIStorage', driveType: 'imGroup', imGroupId: 'group', storageEnvironment: ['online'] },
   { schemaVersion: 1, conversationId: ref.conversationId, state: 'unavailable', reason: ['IM_CONTEXT_UNAVAILABLE'] }]) {
   read.mockResolvedValue(value);
   await expect(manager.storageContext({}, ref)).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
  }
 } finally { await service.close(); }
});

it.each([undefined,'pre','online'])('accepts ready context with optional advisory environment %s',async storageEnvironment=>{
 const read=vi.fn().mockResolvedValue({schemaVersion:1,conversationId:ref.conversationId,state:'ready',productType:'AIStorage',driveType:'imGroup',imGroupId:'g',...(storageEnvironment?{storageEnvironment}:{})});
 const service=new Service(Object.assign(new FixtureIntegration(),{read}),new IDBFactory(),crypto.randomUUID());
 try{expect(await service.storageContext({},ref)).toMatchObject({...ref,state:'ready',imGroupId:'g'});}
 finally{await service.close();}
});
