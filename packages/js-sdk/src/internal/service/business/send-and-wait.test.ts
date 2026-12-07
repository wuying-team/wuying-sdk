import { afterEach, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { ConversationManager } from '../../../manager/conversation-manager';
import { Service } from './service';
import { FixtureIntegration, testScope } from './test-fixture';
import type { CommandPort, StoreBatch } from './ports';
const ref = { runtimeId: 'runtime', conversationId: 'conversation' };
const services: Service[] = [];
afterEach(async () => { for (const service of services.splice(0)) await service.close(); });
async function setup() {
  const execute = vi.fn<CommandPort['execute']>(async r => ({state:'succeeded',result:{...ref,clientMessageId:r.key,messageId:'message',turnId:'turn'}}));
  const integration = new FixtureIntegration({ execute, query: async () => ({state:'unknown'}) });
  const service = new Service(integration, new IDBFactory(), crypto.randomUUID()); services.push(service);
  const manager = new ConversationManager(service);
  await manager.listMessages({}, ref);
  async function terminal(state: 'completed'|'cancelled'|'interrupted'|'failed', turnId = 'turn') {
    const batch: StoreBatch = {scope:testScope,streamId:'stream',checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:[{op:'upsert',row:{table:'turns',key:turnId,version:'1',data:{...ref,turnId,messageIds:['message'],state,revision:'1'}}}]};
    await integration.sink!.store(batch);
  }
  return {manager, execute, terminal};
}
it('waits past acceptance and ignores another Turn; sends only one request', async () => {
  const {manager, execute, terminal} = await setup();
  let completed = false;
  const waiting = manager.sendMessageAndWait({}, {...ref,text:'hello'}).then(value => { completed = true; return value; });
  await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
  await terminal('completed','foreign');
  await new Promise(resolve => setTimeout(resolve, 5));
  expect(completed).toBe(false);
  // A separate streamId does not overwrite an already-used checkpoint chain.
  const service = services[0];
  await service.replica.store({scope:testScope,streamId:'terminal',checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:[{op:'upsert',row:{table:'turns',key:'turn',version:'1',data:{...ref,turnId:'turn',messageIds:['message'],state:'completed',revision:'1'}}}]});
  expect(await waiting).toMatchObject({accepted:{turnId:'turn'},turn:{state:'completed'}});
  expect(execute).toHaveBeenCalledTimes(1);
});
it('propagates a failed execution instead of reporting accepted as success', async () => {
  const {manager, execute, terminal} = await setup();
  const waiting = manager.sendMessageAndWait({}, {...ref,text:'hello'});
  const rejected = expect(waiting).rejects.toMatchObject({code:'BUSINESS_REJECTED',outcome:'confirmed'});
  await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
  await terminal('failed'); await rejected;
});
it.each(['cancelled', 'interrupted'] as const)('returns %s as a terminal state rather than completed success', async state => {
  const {manager, execute, terminal} = await setup();
  const waiting = manager.sendMessageAndWait({}, {...ref,text:'hello'});
  await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
  await terminal(state);
  expect((await waiting).turn.state).toBe(state);
});
it('caller abort stops the wait without resending or automatically cancelling the remote Turn', async () => {
  const {manager, execute} = await setup(); const controller = new AbortController();
  const waiting = manager.sendMessageAndWait({signal:controller.signal}, {...ref,text:'hello'});
  const rejected = expect(waiting).rejects.toMatchObject({code:'CANCELLED',outcome:'unknown'});
  await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1)); controller.abort(); await rejected;
  expect(execute.mock.calls.map(([r]) => r.kind)).toEqual(['message.send']);
});
