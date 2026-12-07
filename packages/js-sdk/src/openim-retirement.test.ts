import { afterEach, expect, it, vi } from 'vitest';
import * as sdk from './index';
import { Client } from './client';
import { AnonymousClient } from './internal/integrate/cloudapi/anonymous-client';
const logger = { info() {}, warn() {}, error() {}, debug() {} };
let client: Client | undefined;
afterEach(async () => { await client?.close(); client = undefined; vi.restoreAllMocks(); });
function setup() {
  client = new Client({ loginToken: 'fixture-login', sessionId: 'fixture-session', endUserId: 'fixture-user' }, { logger });
  return client;
}
it('removes native IM and legacy API surfaces while keeping the new root managers', async () => {
  const c = setup();
  for (const name of ['imClient', 'buildLegacyAgentManager', 'buildLegacyConversationManager', 'buildSingleAgentManager', 'subscribeEvent', 'listSubscriptions']) expect(name in c).toBe(false);
  for (const name of ['LegacyAgentManager', 'LegacyConversationManager', 'SingleAgentManager', 'SessionStatus', 'LegacyMessage']) expect(name in sdk).toBe(false);
  expect(await c.buildConversationManager({})).toBeInstanceOf(sdk.ConversationManager);
  expect(await c.buildAttachmentManager({})).toBeInstanceOf(sdk.AttachmentManager);
});
it.each(['imDataDir', 'imPlatformId', 'businessDataMode'])('rejects retired configuration %s instead of silently falling back', name => {
  expect(() => new Client({ loginToken: 't', sessionId: 's', endUserId: 'u' }, { [name]: 'retired', logger } as never)).toThrow('Retired SDK configuration');
});
it('keeps cloud operations on POP with current credentials and fences retained managers', async () => {
  const calls: string[] = [];
  const spy = vi.spyOn(AnonymousClient.prototype, 'doAnonymousRPC').mockImplementation(async (_ctx, action) => {
    calls.push(action);
    if (action === 'ListAgentInstances') return { Data: [], TotalCount: 0 };
    if (action === 'ApproveFotaUpdate') return { RequestId: 'fixture-fota-request' };
    throw new Error('Unexpected action ' + action);
  });
  const c = setup(), cloud = await c.buildRuntimeManager({});
  expect('listAgentInstances' in cloud).toBe(false);
  await cloud.approveFotaUpdate({}, { resourceId: 'fixture-desktop', appVersion: '2' });
  expect(calls).toEqual(['ApproveFotaUpdate']);
  expect(spy.mock.calls[0][3]).toMatchObject({ LoginToken: 'fixture-login' });
  await c.close();
  await expect(cloud.approveFotaUpdate({}, {resourceId:'fixture-desktop',appVersion:'2'})).rejects.toMatchObject({ code: 'CLIENT_CLOSED' });
});
it('keeps FOTA and scene URL access independent of IM', async () => {
  const c = setup(), cloud = await c.buildRuntimeManager({});
  const container = (c as unknown as { container: import('./internal/container/container').ServiceContainer }).container;
  const desktop = container.desktopService();
  const approve = vi.spyOn(desktop, 'approveFotaUpdate').mockResolvedValue();
  vi.spyOn(desktop, 'describeUserResourceFeatures').mockResolvedValue({ data: [] } as never);
  vi.spyOn(desktop, 'generateSceneUrl').mockResolvedValue({ requestId: 'r', url: 'https://example.test/scene', expireTime: '1' });
  await cloud.approveFotaUpdate({}, { resourceId: 'desktop', appVersion: '2', regionId: 'cn-test' });
  expect(approve).toHaveBeenCalledWith({}, 'desktop', '2', '', '', 'cn-test');
  expect(await cloud.generateSceneUrl({}, { desktopId: 'desktop' })).toMatchObject({ items: [{ url: 'https://example.test/scene' }] });
});
it('fences all retained cloud Manager builders and already-issued cloud managers on close', async () => {
  const c = setup();
  const skill = await c.buildSkillManager({});
  const credit = await c.buildCreditManager({});
  await c.close();
  for (const build of [() => c.buildSkillManager({}), () => c.buildAspManager({}), () => c.buildCreditManager({})]) await expect(build()).rejects.toMatchObject({ code: 'CLIENT_CLOSED' });
  await expect(skill.listCategories({})).rejects.toThrow('closed');
  await expect(credit.describeCreditPackageAgents({}, {agentType:'AI',agentIds:['id']})).rejects.toThrow('closed');
});

it('provides separate cached managers sharing the root close boundary',async()=>{
 const c=setup();
 expect('buildResourceManager' in c).toBe(false);
 expect('ResourceManager' in sdk).toBe(false);
 const attachments=await c.buildAttachmentManager({});
 const workspaces=await c.buildWorkspaceManager({});
 expect(attachments).toBe(await c.buildAttachmentManager({}));
 expect(workspaces).toBe(await c.buildWorkspaceManager({}));
 expect(workspaces).toBeInstanceOf(sdk.WorkspaceManager);
 await c.close();
 await expect(c.buildAttachmentManager({})).rejects.toMatchObject({code:'CLIENT_CLOSED'});
 await expect(c.buildWorkspaceManager({})).rejects.toMatchObject({code:'CLIENT_CLOSED'});
 await expect(workspaces.listWorkspaces({}, {runtimeId:'runtime'})).rejects.toMatchObject({code:'CLIENT_CLOSED'});
 await expect(attachments.stageAttachment({}, {runtimeId:'runtime',conversationId:'conversation',file:new Blob(['a']),name:'a.txt'})).rejects.toMatchObject({code:'CLIENT_CLOSED'});
});
