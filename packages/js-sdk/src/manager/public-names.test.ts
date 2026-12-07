import { WorkspaceManager } from './workspace-manager';
import {describe,it,expect,vi} from 'vitest';
import {AgentManager} from './agent-manager';
import {ConversationManager} from './conversation-manager';
import {AttachmentManager} from './attachment-manager';
import {RuntimeManager} from './runtime-manager';
import type {Service} from '../internal/service/business/service';
import type {Agent,Model,SubscriptionListener} from '../index';
// @ts-expect-error low-level group types are not customer exports
import type {Group} from '../index';
// @ts-expect-error first public version intentionally has no old model alias
import type {AgentSummary} from '../index';
// @ts-expect-error callback type uses subscription terminology
import type {Observer} from '../index';

// @ts-expect-error reserved resource selection is removed
import type {ResourceSelection} from '../index';

// @ts-expect-error obsolete receipt model removed
import type {MutationRef,MutationStatus} from '../index';

// @ts-expect-error derived product grouping is not a customer model
import type {ProductCatalog} from '../index';

// @ts-expect-error IM wire request types are internal
import type {IMGroupFileRequest,IMGroupAttachmentResult} from '../index';

describe('canonical public names',()=>{
 it('keeps storage-context reads internal while preserving attachment preparation',()=>{
  expect(ConversationManager.prototype).not.toHaveProperty('getConversationStorageContext');
  expect(ConversationManager.prototype.prepareConversationAttachmentTarget).toBeTypeOf('function');
 });
 it('uses one cloud file attachment entry without IM transport methods',()=>{
  for(const name of ['attachImGroupFile','getImGroupAttachmentOperation'])expect(AttachmentManager.prototype).not.toHaveProperty(name);
  expect(AttachmentManager.prototype.attachCloudFile).toBeTypeOf('function');
 });
 it('exposes Agents without a separate product catalog',()=>{
  expect(Object.getOwnPropertyNames(AgentManager.prototype)).not.toContain('listAgentProducts');
  expect(AgentManager.prototype.listAgents).toBeTypeOf('function');
 });
 it('uses one command receipt API for recorded writes',()=>{
  const names=Object.getOwnPropertyNames(ConversationManager.prototype);
  for(const name of ['getMutation','subscribeMutation'])expect(names).not.toContain(name);
  for(const name of ['getCommandReceipt','subscribeCommandReceipt'])expect(names).toContain(name);
 });
 it('does not expose the unused resource catalog or selection design',()=>{
  for(const name of ['listResources','subscribeResources','getConversationResources','setConversationResources','subscribeConversationResources']) expect(Object.getOwnPropertyNames(AttachmentManager.prototype)).not.toContain(name);
  expect(AttachmentManager.prototype.stageAttachment).toBeTypeOf('function');
  expect(WorkspaceManager.prototype.listWorkspaces).toBeTypeOf('function');
 });
 it('does not expose low-level group synchronization',()=>{
  for(const name of ['listGroups','listRecentGroups','listGroupSyncStates','subscribeGroupSyncStates','syncGroup','syncConversation']) expect(Object.getOwnPropertyNames(ConversationManager.prototype)).not.toContain(name);
 });
 it('exposes subscription verbs without observe or Summary aliases',()=>{
  for(const constructor of [AgentManager,ConversationManager,AttachmentManager,RuntimeManager]){
   const names=Object.getOwnPropertyNames(constructor.prototype);
   expect(names.filter(x=>/^observe|Summary/.test(x))).toEqual([]);
  }
  expect(ConversationManager.prototype.subscribeMessages).toBeTypeOf('function');
  expect(ConversationManager.prototype.subscribeConversation).toBeTypeOf('function');
  expect(RuntimeManager.prototype.subscribeCommand).toBeTypeOf('function');
 });
 it('keeps snapshot delivery and cancellation while unifying subscription names',async()=>{
  const handle={unsubscribe:vi.fn()};
  const onSnapshot=vi.fn();const result=await new AgentManager({catalogObserve:async(_ctx:unknown,_req:unknown,_read:unknown,listener:SubscriptionListener<unknown>)=>{listener.onSnapshot({data:[],projection:{} as never});return handle;}} as unknown as Service).subscribeAgents({}, {runtimeId:'r'}, {onSnapshot,onError:()=>{}});
  expect(onSnapshot).toHaveBeenCalledOnce();result.unsubscribe();expect(handle.unsubscribe).toHaveBeenCalledOnce();
 });
 it('uses one getter with an explicit cache or refresh policy',async()=>{
  const cached={data:{conversationId:'c',name:'cached'},projection:{}};
  const fresh={data:{conversationId:'c',name:'fresh'},projection:{}};
  const service={query:vi.fn(async()=>cached),conversationSummary:vi.fn(async()=>fresh)} as unknown as Service;
  const manager=new ConversationManager(service),ref={runtimeId:'r',conversationId:'c'};
  expect(await manager.getConversation({},ref)).toBe(cached);
  expect(await manager.getConversation({}, {...ref,consistency:'refresh'})).toBe(fresh);
  expect((service.conversationSummary as ReturnType<typeof vi.fn>).mock.calls[0][1]).toEqual(ref);
  expect(()=>manager.getConversation({}, undefined as never)).toThrowError(expect.objectContaining({code:'INVALID_ARGUMENT'}));
  expect(()=>manager.getConversation({}, {...ref,consistency:'invalid'} as never)).toThrowError(expect.objectContaining({code:'INVALID_ARGUMENT'}));
 });
});

it('splits attachment and workspace method ownership without legacy aliases',()=>{
 expect(Object.getOwnPropertyNames(AttachmentManager.prototype)).not.toContain('listWorkspaces');
 expect(Object.getOwnPropertyNames(WorkspaceManager.prototype)).not.toContain('stageAttachment');
});

it('removes unused cloud instance metadata update',()=>{
 expect(RuntimeManager.prototype).not.toHaveProperty('updateAgentInstance');
});
