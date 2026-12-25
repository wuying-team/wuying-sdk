import { ConversationHistoryReader } from '../../service/business/conversation-history';
import { AGRecovery, recoveryType } from '../../service/business/agmessage-recovery';
import { summarySidebar, summaryConversation } from '../../service/business/summary-sidebar';
import { ConversationOwnerResolver } from '../../service/business/conversation-owner';
import { scopedProjection } from '../../service/business/scoped-readiness';
import { readExpertDirectory } from './expert-directory';
import { sha256Hex } from '../agentim/message/canonical';
import { executionSnapshot } from '../../service/business/executions';
import { RuntimeDirectory } from '../../service/business/runtime-directory';
import type { ClientConfig, ClientOptions, GroupDirectoryPage, GroupDirectoryQuery, GroupSyncState } from '../../../model/business';
import { AgMessageClient } from '../agentim/message/client';
import type { AgMessageError } from '../agentim/message/errors';
import type { DeliveryMessage, StreamEvent, VisibleGroup } from '../agentim/message/types';
import { RelayError } from '../agentim/relay/errors';
import type { RequestState, JSONValue, RelayResult, RelayInboundMessage, LateResponse } from '../agentim/relay/types';
import type { Logger } from '../../../config';
import { Authentication } from '../../auth/business-authentication';
import type { ErrorCode } from '../../../model/business';
import { BusinessError, canonical, uuid } from '../../service/business/common';
import { AttachmentAdapter, type AttachmentPorts } from '../../service/business/attachments';
import { equivalent, interactionCommand, interactionResult } from '../../service/business/native-interactions';
import { InteractionAdapter } from '../../service/business/interaction-adapter';
import type { Change, ReplicaRow, CommandRequest, CommandResult, Integration, PushSink, Scope } from '../../service/business/ports';
import { NativeProjection, decimal, object, nativePayload, nativeEntityKey } from '../../service/business/native-projection';
import { agOutboxType, assembleOutboxChunks, chunkKey, chunkPrefix, parseOutboxChunk, type OutboxChunk } from '../../service/business/agmessage-envelope';
const protocol = 'gateway.cascade.relay.v1', pushProtocol = 'gateway.outbox.relay.v1';
interface Target { scope: Scope; target: string; name: string; session: string; agents: unknown[] }
/** Uses the AG-owned native relay envelope. No direct/local Runtime fallback. */
export class ProductionIntegration implements Integration {
  private readonly recovery = new AGRecovery(() => this.sink);
  readonly scopedReadiness: boolean;
  private messageCompatibilityError=false;
  private scopeGenerations=new WeakMap<Target,string>();
  scopeGeneration(scope:Scope):string{const target=this.target(scope);let generation=this.scopeGenerations.get(target);if(!generation){generation=uuid();this.scopeGenerations.set(target,generation);}return generation;}
  private catalogFacts=new WeakMap<Target,{routes:boolean;agents:boolean;models:boolean}>();
  private bindings=new Map<string,{groupId:string;membershipGeneration:number;controllerUserId:string;conversationId:string}>();
  private conversationOwnerIndex?:{client:AgMessageClient;epoch:number;resolver:ConversationOwnerResolver};
  private historyReader?:{client:AgMessageClient;reader:ConversationHistoryReader};
  private presenceTimer?:ReturnType<typeof setInterval>;
  private presenceRunning=false;
  private presenceRevision=0;
  private presenceLife?:AbortController;
  readonly conversationHistory={
    resolve:async(req:import('../../../model/business').ConversationReadQuery,signal:AbortSignal)=>(await this.independentHistory(signal)).resolve(req),
    list:async(req:import('../../../model/business').ConversationHistoryQuery,signal:AbortSignal)=>(await this.independentHistory(signal)).list(req),
    observe:async(req:import('../../../model/business').ConversationHistoryQuery,changed:()=>void,signal:AbortSignal)=>{
      const reader=await this.independentHistory(signal),binding=await reader.resolve(req);
      return reader.bus.subscribe(groupId=>{if(groupId===undefined||groupId===binding.groupId)changed();});
    },
  };
  private async independentHistory(signal:AbortSignal):Promise<ConversationHistoryReader>{
    if(signal.aborted)throw new BusinessError('CANCELLED','History read cancelled');
    await this.ensureRelay(signal);
    const client=this.messages;if(!client||!this.principal)throw new BusinessError('SYNC_NOT_READY','Message connection is unavailable');
    await client.waitForGroupDirectory();
    if(this.closed||this.messages!==client)throw new BusinessError('FORBIDDEN','History read authorization changed');
    if(this.historyReader?.client===client)return this.historyReader.reader;
    this.historyReader?.reader.close();
    const reader=new ConversationHistoryReader({principal:{...this.principal},
      resolve:async(cid,controller)=>{
        try{return await client.resolveConversationGroup(cid,controller);}catch(error){
          const code=(error as any)?.code,message=(error as any)?.message;
          // The old server has exactly this unsupported-operation error. No generic INTERNAL/timeout/storage fallback.
          if(code!=='UNSUPPORTED_VERSION'&&!(code==='INTERNAL'&&message==='unsupported operation: resolve_virtual_group_v1'))throw this.groupSyncError(error);
          // Old member-visible directories cannot prove human OWNER scope. Fail closed instead of weakening this new read contract.
          throw new BusinessError('UNSUPPORTED','IM server does not support OWNER-scoped conversation resolution');
        }
      },batch:async(id)=>{try{return (await client.getDirectoryGroups([id])).groups.find(g=>g.groupId===id);}catch(error){throw this.groupSyncError(error);}},
      history:async(id,after)=>{try{return await client.readHistoryPage({groupId:id,afterSeq:after,limit:500});}catch(error){throw this.groupSyncError(error);}},
      controller:id=>this.directory.resolve(id).target,runtime:controller=>this.directory.runtimeForController(controller),
      valid:async binding=>!this.closed&&this.messages===client&&(!binding||await client.isStoredGroupMembershipCurrent(binding.groupId,binding.conversationId,binding.membershipGeneration)),
    });
    this.historyReader={client,reader};return reader;
  }
  private startPresence(signal:AbortSignal){
    const life=new AbortController();this.presenceLife=life;
    const stop=()=>{life.abort();clearInterval(this.presenceTimer);};signal.addEventListener('abort',stop,{once:true});
    void this.directory.connectPresence({start:async(_signal,receive)=>{
      const monotonic=()=>globalThis.performance.now();
      const poll=async()=>{
        if(life.signal.aborted||this.closed||this.presenceRunning)return;
        // This permit is retained until every underlying control-call promise settles, even after the observation deadline.
        this.presenceRunning=true;
        let deadlineTimer:ReturnType<typeof setTimeout>|undefined;
        try{
          const snapshot=this.directory.snapshot(),generation=snapshot.projection.generation;
          const routes=snapshot.data.map(row=>this.directory.resolve(row.runtimeId));
          const principal=this.principal&&canonical(this.principal);
          if(!principal||routes.some(route=>canonical(route.principal)!==principal))return;
          await this.ensureRelay(life.signal);const client=this.messages,epoch=this.connectionEpoch;
          if(!client)throw new BusinessError('SYNC_NOT_READY','Presence link is unavailable');
          const current=()=>{
            if(life.signal.aborted||this.closed||this.messages!==client||this.connectionEpoch!==epoch||canonical(this.principal)!==principal)return false;
            try{return this.directory.snapshot().projection.generation===generation;}catch{return false;}
          };
          if(!current())return;
          const counts=new Map<string,number>();for(const route of routes)if(route.target)counts.set(route.target,(counts.get(route.target)??0)+1);
          const validTarget=(route:typeof routes[number])=>typeof route.target==='string'&&!!route.target.trim()&&route.target.length<=128&&counts.get(route.target)===1;
          const targets=routes.filter(validTarget).map(route=>route.target!).slice(0,1000),targetSet=new Set(targets);
          const pending=new Set(targets);
          const publish=(ids:string[],states?:Map<string,'online'|'offline'|'unknown'>,requestAge=0)=>{
            if(!current())return;
            const selected=new Set(ids),expiresAt=Math.floor(Date.now()+Math.max(0,12000-requestAge)),revision=String(++this.presenceRevision);
            for(const id of ids)pending.delete(id);
            receive(routes.filter(route=>route.target&&selected.has(route.target)).map(route=>({runtimeId:route.runtimeId,state:states?.get(route.target!)??'unknown',expiresAt,revision})));
          };
          // Missing/ambiguous identities are unknown. They never poison a valid batch or inherit the serving Runtime's status.
          const unknown=routes.filter(route=>!validTarget(route)||!targetSet.has(route.target!));
          if(unknown.length)receive(unknown.map(route=>({runtimeId:route.runtimeId,state:'unknown',expiresAt:Date.now(),revision:String(++this.presenceRevision)})));
          if(!targets.length)return;
          const started=monotonic();let observationClosed=false,calls=0;
          const withinBudget=()=>!observationClosed&&monotonic()-started<4000&&current();
          const closeObservation=()=>{if(observationClosed)return;observationClosed=true;publish([...pending]);};
          deadlineTimer=setTimeout(closeObservation,4000);
          const queue:string[][]=[];for(let offset=0;offset<targets.length;offset+=100)queue.push(targets.slice(offset,offset+100));
          const worker=async()=>{
            while(queue.length&&calls<32&&withinBudget()){
              const ids=queue.shift()!;calls++;
              const requestStarted=monotonic(),requestLife=new AbortController();
              const abort=()=>requestLife.abort();life.signal.addEventListener('abort',abort,{once:true});
              try{
                // The 4s timer retires observation only. Do not release this actual I/O slot or start a later round early.
                const result=await client.relayGetPresence(ids,{signal:requestLife.signal});
                if(!withinBudget())continue;
                const age=Math.max(0,monotonic()-requestStarted),states=new Map<string,'online'|'offline'|'unknown'>();
                if(!Array.isArray(result.states)||result.states.length!==ids.length||result.states.some((fact,index)=>fact.userId!==ids[index]||!['online','offline','unknown'].includes(fact.state)))
                  throw new BusinessError('PROTOCOL_ERROR','Presence batch response does not match its request');
                for(const fact of result.states)states.set(fact.userId,fact.state);
                // Server checkedAtMs is a different clock domain. Only local monotonic request age controls local expiry.
                publish(ids,states,age);
              }catch(error){
                if(!withinBudget())continue;
                if((error as {code?:string})?.code==='FORBIDDEN'&&ids.length>1){
                  const middle=Math.ceil(ids.length/2);queue.push(ids.slice(0,middle),ids.slice(middle));
                }else publish(ids);
              }finally{
                life.signal.removeEventListener('abort',abort);
                // Once the real call has settled, retire its private signal/listeners without retaining them on the login lifetime.
                requestLife.abort();
              }
            }
          };
          await Promise.all([worker(),worker()]);
          closeObservation();
        }catch{
          // Connection bootstrap failure has no target-specific authority. Preserve unknown rather than inventing offline.
          if(!life.signal.aborted&&!this.closed){
            const snapshot=this.directory.snapshot(),revision=String(++this.presenceRevision);
            receive(snapshot.data.map(route=>({runtimeId:route.runtimeId,state:'unknown',expiresAt:Date.now(),revision})));
          }
        }finally{clearTimeout(deadlineTimer);this.presenceRunning=false;}
      };
      this.presenceTimer=setInterval(()=>{void poll();},5000);(this.presenceTimer as any).unref?.();void poll();
      return ()=>{stop();signal.removeEventListener('abort',stop);};
    }}).catch(()=>{});
  }
  private groupSyncTasks=new WeakMap<Target,{client:AgMessageClient;tasks:Map<string,Promise<GroupSyncState>>}>();
  private groupReadinessSignatures=new Map<string,{signature:string;controllerUserId:string;conversationId:string;membershipGeneration:number;state:string}>();
  scopedProjection(scope:Scope,base:import('../../../model/business').Projection,domain:'agents'|'models'|'conversation',conversationId?:string){
    if(!this.scopedReadiness)return this.recovery.recoveringScope(scope)?{...base,phase:'initializing' as const,coverage:'partial' as const}:base;
    const target=this.target(scope),facts=this.catalogFacts.get(target);
    if(this.messageCompatibilityError)return {...base,generation:base.readinessDomain?base.generation:canonical([this.scopeGeneration(scope),base.generation]),readinessDomain:domain,controlReady:false,phase:'unavailable' as const,coverage:'partial' as const};
    const binding=this.bindings.get(canonical([scope,conversationId]));
    const group=domain==='conversation'&&binding?this.messages?.getGroupSyncState(binding.groupId):undefined;
    if (binding && this.recovery.recovering(binding.groupId)) return {...base,readinessDomain:domain,controlReady:this.controlReady,phase:'initializing' as const,coverage:'partial' as const};
    return scopedProjection({...base,generation:base.readinessDomain?base.generation:canonical([this.scopeGeneration(scope),base.generation])},domain,{control:this.controlReady,catalog:!!facts?.routes&&!!facts?.agents,models:!!facts?.models,
      groups:group&&group.controllerUserId===target.target&&group.conversationId===conversationId?[group]:[],binding,
      messageLink:domain==='conversation'?this.messages?.linkState('group_message'):undefined});
  }
  private groupReadinessChanged(client:AgMessageClient,state:GroupSyncState){
    if(client!==this.messages||this.closed)return;
    const covered=[state.targetSeq,state.receivedSeq,state.appliedSeq].every(n=>/^\d+$/.test(n))&&BigInt(state.receivedSeq)>=BigInt(state.targetSeq)&&BigInt(state.appliedSeq)>=BigInt(state.targetSeq);
    const signature=canonical([state.controllerUserId,state.conversationId,state.membershipGeneration,state.state,covered]);
    const previous=this.groupReadinessSignatures.get(state.groupId);
    if(previous?.signature===signature)return;
    this.groupReadinessSignatures.set(state.groupId,{signature,controllerUserId:state.controllerUserId,conversationId:state.conversationId,membershipGeneration:state.membershipGeneration,state:state.state});
    if(!previous||previous.controllerUserId!==state.controllerUserId||previous.conversationId!==state.conversationId||previous.membershipGeneration!==state.membershipGeneration||state.state==='revoked')this.conversationOwnerIndex?.resolver.invalidate();
    this.wakeTargetWaiters(state.groupId);
    // 身份迁移同时通知新旧归属；普通后台群变化只唤醒受影响的会话。
    const affected=new Map<string,Set<string>>();
    const include=(controller:string,conversationId:string)=>{const ids=affected.get(controller)??new Set<string>();ids.add(conversationId);affected.set(controller,ids);};
    include(state.controllerUserId,state.conversationId);
    if(previous)include(previous.controllerUserId,previous.conversationId);
    for(const [key,binding]of this.bindings)if(binding.groupId===state.groupId){
      include(binding.controllerUserId,binding.conversationId);
      if(binding.conversationId!==state.conversationId||binding.controllerUserId!==state.controllerUserId||binding.membershipGeneration!==state.membershipGeneration||state.state==='revoked')this.bindings.delete(key);
    }
    for(const target of this.targets.values()){
      const key=canonical([target.scope,state.conversationId]),binding=this.bindings.get(key);
      if(target.target===state.controllerUserId&&binding&&(state.groupId!==binding.groupId||state.membershipGeneration!==binding.membershipGeneration||state.state==='revoked'))this.bindings.delete(key);
      const ids=affected.get(target.target);
      if(!ids&&state.controllerUserId)continue;
      // 归属尚未知时保守使用Runtime全域失效，不能因缩小通知范围漏掉撤权。
      this.invalidate(target,ids?.size&& !ids.has('')?[...ids]:undefined);
      this.sink?.summaryInvalidated?.(target.scope);
    }
  }
  private invalidate(target:Target,conversationIds?:readonly string[]){if(!this.closed&&this.targets.get(target.scope.runtimeId)===target)this.sink?.invalidate?.(target.scope,conversationIds);}
  private admit(scope:Scope,conversationId?:string,catalog=false,models=false){
    if(this.scopedReadiness&&this.messageCompatibilityError)throw new BusinessError('UNSUPPORTED','Server does not support on-demand synchronization');
    if(this.scopedReadiness&&this.scopedProjection(scope,{phase:'initializing',coverage:'partial',generation:'',viewVersion:'',statusVersion:''},conversationId?'conversation':'agents',conversationId).phase!=='ready')
      throw new BusinessError('SYNC_NOT_READY','Required domain is not ready');
    if(this.scopedReadiness&&(catalog||models)&&this.scopedProjection(scope,{phase:'initializing',coverage:'partial',generation:'',viewVersion:'',statusVersion:''},models?'models':'agents').phase!=='ready')throw new BusinessError('SYNC_NOT_READY','Required catalog is not ready');
  }
  async processAccess(scope:Scope,conversationId:string) {
    const target=this.target(scope),client=this.messages;
    if(!client)return undefined;
    if(this.scopedReadiness){if(this.scopedProjection(scope,{phase:'initializing',coverage:'partial',generation:'',viewVersion:'',statusVersion:''},'conversation',conversationId).phase!=='ready')return undefined;const binding=this.bindings.get(canonical([scope,conversationId]));const current=binding?client.getGroupSyncState(binding.groupId):undefined;return current?{membershipGeneration:current.membershipGeneration}:undefined;}
    const groups=client.listGroupSyncStates().filter(g=>g.conversationId===conversationId&&g.controllerUserId===target.target);
    return groups.length===1&&groups[0].state==='ready'?{membershipGeneration:groups[0].membershipGeneration}:undefined;
  }
  readonly groupSync = {
    activate: async (scope: Scope, conversationId: string): Promise<void> => {
      // Cached reads remain available offline; live cold conversations use the existing sync owner.
      if (!this.messages || ['degraded','closed'].includes(this.messages.linkState('group_message')) || this.messageInitialSync?.waitForAllGroups) return;
      const target = this.target(scope);
      const proven = this.bindings.get(canonical([scope, conversationId]));
      if (proven) {
        const current = this.messages.getGroupSyncState(proven.groupId);
        if (current && current.state === 'ready' && !current.hasUpdates && current.controllerUserId === target.target
            && current.conversationId === conversationId && current.membershipGeneration === proven.membershipGeneration) return;
      }
      await this.groupSync.sync(scope, conversationId);
    },
    /** 只返回当前连接已知状态；绝不在这里触发全量目录刷新。 */
    list: async (scope: Scope):Promise<GroupSyncState[]> => {
      if(this.messageInitialSync?.waitForAllGroups)throw new BusinessError('UNSUPPORTED','Per-group readiness requires on-demand synchronization');
      const target=this.target(scope);
      if(!this.messages)throw new BusinessError('SYNC_NOT_READY','Message connection is not initialized');
      return this.messages.listGroupSyncStates().filter(s=>s.controllerUserId===target.target);
    },
    sync: async (scope:Scope,conversationId:string):Promise<GroupSyncState> => {
      if(this.messageCompatibilityError)throw new BusinessError('UNSUPPORTED','Server does not support on-demand synchronization');
      const target=this.target(scope),client=this.messages;
      if(!client)throw new BusinessError('SYNC_NOT_READY','Message connection is not initialized');
      // 同一会话的消息、模型与成员读取共用一次绑定核验；新连接/授权不得加入旧任务。
      let pending=this.groupSyncTasks.get(target);
      if(!pending||pending.client!==client){pending={client,tasks:new Map()};this.groupSyncTasks.set(target,pending);}
      let task=pending.tasks.get(conversationId);
      if(!task){
        if(pending.tasks.size>=128)throw new BusinessError('SYNC_NOT_READY','Conversation activation queue is full');
        const tasks=pending.tasks;
        task=this.syncConversationGroup(scope,conversationId).finally(()=>{if(tasks.get(conversationId)===task)tasks.delete(conversationId);});
        tasks.set(conversationId,task);
      }
      return task;
    },
    syncGroup: async (scope:Scope,groupId:string):Promise<GroupSyncState> => {
      const target=this.target(scope),client=this.messages;
      if(!client)throw new BusinessError('SYNC_NOT_READY','Message connection is not initialized');
      const batch=await client.getDirectoryGroups([groupId]);
      if(this.messages!==client||this.targets.get(scope.runtimeId)!==target)throw new BusinessError('FORBIDDEN','Runtime authorization changed');
      const group=batch.groups.find(g=>g.groupId===groupId);
      if(!group||group.controllerUserId!==target.target)throw new BusinessError('FORBIDDEN','Group is outside the Runtime scope');
      await client.syncGroup(groupId);
      if(this.messages!==client||this.targets.get(scope.runtimeId)!==target)throw new BusinessError('FORBIDDEN','Runtime authorization changed');
      const state=client.getGroupSyncState(groupId);
      if(!state||state.state!=='ready')throw new BusinessError('SYNC_NOT_READY','Group synchronization is incomplete');
      return state;
    },
    observe:(scope:Scope,handler:(state:GroupSyncState)=>void):(()=>void)=>{
      if(this.messageInitialSync?.waitForAllGroups)throw new BusinessError('UNSUPPORTED','Per-group readiness requires on-demand synchronization');
      const target=this.target(scope);if(!this.messages)throw new BusinessError('SYNC_NOT_READY','Message connection is not initialized');
      return this.messages.subscribeGroupSyncStates(state=>{if(!this.closed&&this.targets.get(scope.runtimeId)===target&&state.controllerUserId===target.target)handler(state);});
    },
  };
  private directoryEntry(group: VisibleGroup, runtimeId?: string) {
    return {
      runtimeId: runtimeId ?? this.directory.runtimeForController(group.controllerUserId ?? ''),
      groupId: group.groupId, conversationId: group.conversationId, conversationIdIm: group.conversationIdIm,
      controllerUserId: group.controllerUserId ?? '', status: group.status, groupName: group.groupName,
      faceURL: group.faceURL || undefined, memberRevision: group.memberRevision,
      membershipGeneration: group.membershipGeneration, joinedAtMs: group.joinedAtMs,
    };
  }

  /** 只读AG目录；不打开Runtime会话、不等待业务Ready、不下载历史。 */
  readonly groupDirectory = {
    list: async (runtimeId:string|undefined,query:GroupDirectoryQuery,signal:AbortSignal):Promise<GroupDirectoryPage> => {
      if(this.closed)throw new BusinessError('CLIENT_CLOSED','Client closed');
      if(signal.aborted)throw new BusinessError('CANCELLED','Request cancelled');
      if(query.conversationId!==undefined&&!runtimeId)throw new BusinessError('INVALID_ARGUMENT','conversationId requires a Runtime scope');
      const machine=runtimeId?this.directory.resolve(runtimeId):undefined;
      if(machine&&!machine.target)throw new BusinessError('UNSUPPORTED','Directory has no AG route for this Runtime');
      await this.ensureRelay(signal);
      const client=this.messages;
      if(!client)throw new BusinessError('SYNC_NOT_READY','Message connection is not initialized');
      try {
        await client.waitForGroupDirectory();
        const page=await client.listDirectoryPage({cursor:query.cursor,limit:query.limit,controllerUserId:machine?.target,conversationId:query.conversationId});
        if(this.messages!==client)throw new BusinessError('FORBIDDEN','Message connection changed');
        if(signal.aborted)throw new BusinessError('CANCELLED','Request cancelled');
        return { groups:page.groups.map(group=>this.directoryEntry(group, runtimeId)),nextCursor:page.nextCursor,hasMore:page.hasMore };
      } catch(error) { throw this.groupSyncError(error); }
    },
    recent: async (limit: number, signal: AbortSignal) => {
      await this.ensureRelay(signal);
      const client = this.messages;
      if (!client) throw new BusinessError('SYNC_NOT_READY', 'Message connection is not initialized');
      try {
        const groups = await client.listRecentDirectory(limit);
        if (this.messages !== client) throw new BusinessError('FORBIDDEN', 'Message connection changed');
        if (signal.aborted) throw new BusinessError('CANCELLED', 'Request cancelled');
        return groups.map(group => ({ ...this.directoryEntry(group), activityAtMs: group.activityAtMs ?? 0 }));
      } catch (error) {
        throw this.groupSyncError(error);
      }
    },
  };
  private async syncConversationGroup(scope:Scope,conversationId:string):Promise<GroupSyncState> {
      if(this.messageCompatibilityError)throw new BusinessError('UNSUPPORTED','Server does not support on-demand synchronization');
      const target=this.target(scope);
      const client=this.messages;
      if(!client)throw new BusinessError('SYNC_NOT_READY','Message connection is not initialized');
      const proven=this.bindings.get(canonical([scope,conversationId]));
      if(this.scopedReadiness&&proven&&this.scopedProjection(scope,{phase:'initializing',coverage:'partial',generation:'',viewVersion:'',statusVersion:''},'conversation',conversationId).phase==='ready'){
        const current=client.getGroupSyncState(proven.groupId);if(current&&!current.hasUpdates)return current;
      }
      let group:VisibleGroup|undefined;
      if(this.scopedReadiness&&typeof client.resolveConversationGroup==='function'){
        try { group=await client.resolveConversationGroup(conversationId,target.target); }
        catch(error){
          const {code,message}=error as {code?:string;message?:string};
          const unsupported=code==='UNSUPPORTED_VERSION'||code==='INTERNAL'&&message==='unsupported operation: resolve_virtual_group_v1';
          // The OWNER resolver cannot see a member-only binding. Preserve the old
          // member-visible lookup on NOT_FOUND and on servers without this operation.
          if(code!=='NOT_FOUND'&&!unsupported)throw this.groupSyncError(error);
        }
        if(this.messages!==client||this.targets.get(scope.runtimeId)!==target)throw new BusinessError('FORBIDDEN','Runtime authorization changed');
        if(group&&(group.conversationId!==conversationId||group.controllerUserId!==target.target||group.status!=='ready'))
          throw new BusinessError('CONFLICT','Conversation binding does not match the selected Runtime');
      }
      if(!group){
        // AG原始会话ID由v1分页按controllerUserId过滤；未扫完前不能断言唯一或不存在。
        const matches: VisibleGroup[]=[];
        let cursor:string|undefined;
        let complete=false;
        for(let page=0;page<10;page+=1){
          let result;
          try { result=await client.listDirectoryPage({cursor,limit:200,controllerUserId:target.target,conversationId}); }
          catch(error) { throw this.groupSyncError(error); }
          if(this.messages!==client||this.targets.get(scope.runtimeId)!==target)throw new BusinessError('FORBIDDEN','Runtime authorization changed');
          for(const group of result.groups) if(group.conversationId===conversationId) matches.push(group);
          if(matches.length>1)throw new BusinessError('CONFLICT','Conversation has multiple group bindings');
          if(!result.hasMore){complete=true;break;}
          if(!result.nextCursor||result.nextCursor===cursor)throw new BusinessError('SYNC_NOT_READY','Directory pagination did not advance');
          cursor=result.nextCursor;
        }
        if(!complete)throw new BusinessError('SYNC_NOT_READY','Directory scan budget exhausted before uniqueness could be proven');
        if(matches.length===0)throw new BusinessError('NOT_FOUND','Conversation group was not found');
        group=matches[0];
      }
      try { await client.syncGroup(group.groupId); } catch(error) { throw this.groupSyncError(error); }
      if(this.messages!==client||this.targets.get(scope.runtimeId)!==target)throw new BusinessError('FORBIDDEN','Runtime authorization changed');
      const state=client.getGroupSyncState(group.groupId);
      if(!state||state.state!=='ready'||state.groupId!==group.groupId||state.conversationId!==conversationId||
          state.controllerUserId!==target.target||state.membershipGeneration!==group.membershipGeneration)
        throw new BusinessError('SYNC_NOT_READY','Conversation synchronization is incomplete');
      this.bindings.set(canonical([scope,conversationId]),{groupId:state.groupId,membershipGeneration:state.membershipGeneration,controllerUserId:target.target,conversationId});this.invalidate(target);
      return state;
  }
  private groupSyncError(error:unknown):BusinessError {
    if(error instanceof BusinessError)return error;
    const code=(error as {code?:string})?.code;
    if(code==='UNAUTHORIZED'||code==='NOT_VIRTUAL_GROUP_MEMBER'||code==='VIRTUAL_GROUP_CLOSED')return new BusinessError('FORBIDDEN','Conversation access is unavailable');
    if(code==='UNSUPPORTED_VERSION')return new BusinessError('UNSUPPORTED','Server does not support on-demand synchronization');
    if(code==='INVALID_ARGUMENT')return new BusinessError('INVALID_ARGUMENT','Invalid synchronization request');
    if(code==='NOT_FOUND'||code==='CONFLICT')return new BusinessError(code,'Conversation binding could not be resolved');
    if(code==='OVERLOADED')return new BusinessError('SYNC_NOT_READY','Conversation lookup budget is exhausted','not_started',true);
    return new BusinessError('SYNC_NOT_READY','Conversation synchronization is incomplete');
  }
  readonly authentication: Authentication;
  readonly directory = new RuntimeDirectory();
  private relayTask?: Promise<void>;
  private connectionEpoch = 0;
  readonly recipe = new NativeProjection();
  readonly command = { prepareQuestion: async (scope: Scope, params: Record<string, unknown>) => {
    const command = interactionCommand(await this.interactionRows(scope), scope, 'interaction.question', params);
    return {conversationId:params.conversationId,interactionId:params.interactionId,expectedVersion:params.expectedVersion,ownerConversationId:command.params.conversationId,turnId:command.params.turnId,agentId:command.params.agentId,nativeId:command.params.questionId};
  }, execute: (req: CommandRequest) => this.execute(req), query: (scope: Scope, key: string, _signal?: AbortSignal, recovery?: { kind: string; params: Record<string, unknown> }) => this.query(scope, key, recovery) };
  private messages?: AgMessageClient;
  private principal?: { tenantId: string; userId: string };
  private stopSignal?: AbortSignal;
  private targets = new Map<string, Target>();
  private selectedRuntimes = new Set<string>();
  private targetWaiters = new Set<() => void>();
  private groupTargetWaiters=new Map<string,Set<()=>void>>();
  private resumeTask?: Promise<void>;
  private resumeTimer?: ReturnType<typeof setTimeout>;
  private controlReady = false;
  private sink?: PushSink;
  private heartbeat?: ReturnType<typeof setInterval>;
  private heartbeatFailureReports=0;
  private catalogRefresh?: ReturnType<typeof setInterval>;
  private catalogTasks = new Map<string, Promise<void>>();
  private sidebarMethods=new WeakMap<Target,Promise<Set<string>>>();
  private closed = false;
  private queue = Promise.resolve();
  private pendingCount = 0;
  private requests = new Map<string, CommandRequest & { lateOwner?: { client: AgMessageClient; target: Target }; lateResult?: CommandResult }>();
  private interactions = new InteractionAdapter();
  private attachments = new AttachmentAdapter();
  private attachmentResults = new Map<string, { scope: Scope; completedAt?: number; result?: CommandResult }>();
  private messageErrorAttempts = new Map<string, number>();
  /** Transient authorized chunk assembly: 16 rows / 4 MiB base64, cleared on fences. */
  private processChunks=new Map<string,{scope:Scope;root:string;stream:string;generation:number;at:number;parts:Map<number,OutboxChunk>}>();
  private processStreams = new Map<string,{scope:Scope;conversationId:string;groupId:string;generation:number}>();
  private messageErrorReports = 0;
  // 等待日志按固定原因聚合，不能因出现大量不同群而绕过日志上限。
  private waitingRuntimeAttempts = 0;
  // 诊断仅按固定原因/错误码计数，不能按每个requestId无限建表。
  private readonly relayEventCounts = new Map<string,number>();
  private readonly relayErrorCounts = new Map<string,number>();
  private relayWarningReports = 0;
  private connectReports=new Map<string,number>();
  /** 构造时复制策略，后续重建消息连接仍沿用同一配置，不受外部对象修改影响。 */
  private readonly messageInitialSync: ClientConfig['initialSync'];
  private readonly relayMaxDataBytes: number;
  private readonly relayRequestDiagnostics: boolean;
  /** 流式回放（replay_v1）观察配置；仅 enabled=true 时打开协商，缺省与老链路完全一致。 */
  private readonly streamingConfig?: { onEvent?: (event: StreamEvent) => void };
  /** 低频目录对账配置；构造时复制，重建消息连接后仍保持同一周期。 */
  private readonly directoryConfig?: ClientConfig['directory'];
  constructor(options: ClientOptions, config: ClientConfig, authentication?: Authentication, private readonly diagnosticLogger?: Logger) {
    this.relayRequestDiagnostics = config.relayRequestDiagnostics ?? true;
    this.scopedReadiness=config.readinessMode==='scoped';
    if(config.readinessMode!==undefined&&!['legacy','scoped'].includes(config.readinessMode)||this.scopedReadiness&&config.initialSync?.waitForAllGroups===true)throw new BusinessError('INVALID_ARGUMENT','Scoped readiness requires on-demand synchronization');
    this.relayMaxDataBytes = config.relayMaxDataBytes ?? 10 * 1024 * 1024;
    if (!Number.isSafeInteger(this.relayMaxDataBytes) || this.relayMaxDataBytes < 1 || this.relayMaxDataBytes > 10 * 1024 * 1024)
      throw new BusinessError('INVALID_ARGUMENT', 'relayMaxDataBytes must be within [1,10485760]');
    this.authentication = authentication ?? new Authentication(options, config);
    this.messageInitialSync = config.initialSync ? {...config.initialSync} : undefined;
    const streaming = config.streaming;
    if (streaming !== undefined && (streaming === null || typeof streaming !== 'object' || Array.isArray(streaming)
      || (streaming.onEvent !== undefined && typeof streaming.onEvent !== 'function')))
      throw new BusinessError('INVALID_ARGUMENT', 'Invalid streaming configuration');
    this.streamingConfig = streaming !== undefined && streaming.enabled === true ? { onEvent: streaming.onEvent } : undefined;
    const directory = config.directory;
    if (directory !== undefined && (directory === null || typeof directory !== 'object' || Array.isArray(directory)
      || (directory.reconcileIntervalMs !== undefined
        && (!Number.isSafeInteger(directory.reconcileIntervalMs) || directory.reconcileIntervalMs < 1))))
      throw new BusinessError('INVALID_ARGUMENT', 'Invalid directory configuration');
    this.directoryConfig = directory ? { ...directory } : undefined;
  }
  async ready(signal: AbortSignal) {
    const directory = await this.authentication.directory(signal);
    if (this.closed) throw new BusinessError('CLIENT_CLOSED', 'Client closed');
    this.directory.initialize(directory);
    this.principal = directory.principal;
    return { principal: directory.principal, scopes: [] };
  }
  private ensureRelay(signal: AbortSignal): Promise<void> {
    if (this.closed) return Promise.reject(new BusinessError('CLIENT_CLOSED', 'Client closed'));
    if (!this.relayTask) this.relayTask = this.openRelay(signal).catch(e => { this.relayTask = undefined; throw e; });
    return this.relayTask;
  }
  private async openRelay(signal: AbortSignal) {
    const credentials = await this.authentication.getIMCredentials(signal);
    if (this.closed) throw new BusinessError('CLIENT_CLOSED', 'Client closed');
    if (!this.principal) throw new BusinessError('UNAUTHENTICATED', 'User identity is unavailable');
    // 只透传冷启动策略；认证仍从现有凭据提供方取得Token，存储继续按账号隔离。
    const client = new AgMessageClient({ gateway: new URL(credentials.imWssEndpoint).origin, clientId: this.authentication.clientIdentifier(), credentials: async s => {
      const value = await this.authentication.getIMCredentials(s); return { token: value.token };
    }, initialSync:this.messageInitialSync, relayMaxDataBytes:this.relayMaxDataBytes, streaming: this.streamingConfig !== undefined, directory: this.directoryConfig, advanced: {
      // 统一客户端也输出中继时间线；诊断队列异步执行，正文与凭据不进入console。
      relayDiagnostics: this.relayRequestDiagnostics ? event => this.logDiagnostic('debug','mindcenter.relay_timing', event) : undefined,
      storageDatabaseName: 'wuying-mindcenter-v2-ag-message-' + JSON.stringify([this.principal.tenantId,this.principal.userId]),
    } });
    this.historyReader?.reader.close();this.historyReader=undefined;
    await this.messages?.close();this.processChunks.clear();this.processStreams.clear(); this.messages = client; this.wakeTargetWaiters(); this.messageCompatibilityError=false;this.targets.clear();this.groupReadinessSignatures.clear();
    client.onRelayRequest(async request => {
      if (client !== this.messages || this.closed || !this.sink) throw new Error('Receiver not ready');
      const envelope = object(request.data);
      const target = [...this.targets.values()].find(t => t.target === request.senderUserId);
      if (!target || envelope.protocol !== pushProtocol || envelope.machineId !== target.target) throw new Error('Unauthorized outbox sender');
      const row = object(envelope.row);
      await this.persistOutbox(target, row, 'native:' + row.Source, () => this.closed || client !== this.messages);
      return { protocol: pushProtocol, machineId: target.target, source: row.Source, ackId: row.ID } as JSONValue;
    });
    // 机器到人的中继会广播到同一OWNER的其他在线端；异步入口必须先做逻辑会话隔离。
    client.onRelayMessage(message => this.receiveCascadeEvent(client,message));
    client.onRelayLateResponse(response => this.receiveLateCommandReceipt(client,response));
    client.onDelivery(delivery => this.receiveAGMessage(client, delivery));
    // 原始流事件只读直通：绝不进入 AG 业务解析（receiveAGMessage 本就跳过非 durable 投递）。
    if (this.streamingConfig) client.subscribeStreamEvents(event => {
      if (client !== this.messages || this.closed) return;
      try {this.previewProcessStream(client,event);}catch{/* A display projection cannot interrupt transport. */}
      const handler = this.streamingConfig?.onEvent;
      if (!handler) return;
      try { handler(event); } catch { /* observer errors must not break the receive loop */ }
    });
    const refreshAvailability=()=>{if(!this.scopedReadiness&&client===this.messages&&!this.closed)this.messageStatus(client.linkState('group_message')==='ready'?'ready':'initializing');};
    client.onColdGroupUpdate(groupId=>{
      if(client!==this.messages||this.closed)return;
      if(this.historyReader?.client===client)this.historyReader.reader.notify(groupId);
      const group=client.getGroupSyncState(groupId);if(!group||group.membershipGeneration<1||group.state==='revoked')return;
      for(const target of this.targets.values())if(target.target===group.controllerUserId)this.sink?.summaryInvalidated?.(target.scope);
    });
    client.subscribeGroupSyncStates(state=>{refreshAvailability();this.groupReadinessChanged(client,state);if(state.state==='revoked'&&this.historyReader?.client===client)this.historyReader.reader.invalidate(state.groupId,state.membershipGeneration);});
    client.subscribeGroupSyncStates(state=>{
      if(client!==this.messages||this.closed||state.state!=='revoked')return;
      const target=[...this.targets.values()].find(t=>t.target===state.controllerUserId);
      for(const [key,entry]of this.processChunks)if(entry.root===state.conversationId)this.processChunks.delete(key);
      if(target)this.sink?.process?.(target.scope,{conversationId:state.conversationId,source:'stream',rows:[],membershipGeneration:state.membershipGeneration,access:'revoked'});
    });
    client.onInitialSyncProgress(refreshAvailability);
    client.onReceived(delivery => { if(this.historyReader?.client===client)this.historyReader.reader.notify(delivery.groupId);void this.previewAGMessage(client, delivery).catch(() => {}); });
    client.onError(error => {if(client===this.messages&&error.code==='UNSUPPORTED_VERSION'){this.messageCompatibilityError=true;for(const target of this.targets.values())this.invalidate(target);}this.reportMessageError(error);});
    client.onRelayError(error => { if (client === this.messages && !this.closed) this.reportRelayError(error); });
    client.onStatus(({ link, state }) => {
      if (client !== this.messages || this.closed) return;
      if (link === 'control_relay') this.controlReady = state === 'ready';
      // AG closes logical Runtime sessions when the control link changes.
      // Revoke those scopes so the next operation opens a fresh session;
      // the unified Client's group link and durable inbox keep running.
      if (link === 'control_relay' && (state === 'degraded' || state === 'closed')) {
        this.connectionEpoch++;
        clearTimeout(this.resumeTimer);
        this.resumeTimer = undefined;
        for (const target of this.targets.values()) { this.selectedRuntimes.add(target.scope.runtimeId); this.revokeProcessScope(target.scope); }
        this.targets.clear();
      }
      if (link === 'control_relay' && state === 'ready') this.resumeRuntimes();
      if (link === 'group_message') this.messageStatus(state === 'ready' ? 'ready' : state === 'degraded' || state === 'closed' ? 'stale' : 'initializing');
    });
    // Group readiness is independent of the control relay. Start it now,
    // while relayRequest below waits only for the control link.
    void client.connect({ signal: this.stopSignal }).catch(error => {
      if (this.closed || this.messages !== client) return;
      const code = typeof error?.code === 'string' && /^[A-Z_]{1,64}$/.test(error.code) ? error.code : 'CONNECT_FAILED';
      if(code==='UNSUPPORTED_VERSION'){this.messageCompatibilityError=true;for(const target of this.targets.values())this.invalidate(target);}
      this.logDiagnostic('warn','mindcenter.ag_message ' + JSON.stringify({ stage: 'connect', code }));
      this.messageStatus('stale');
    });
  }
  /** 复用Client现有logger；诊断回调自身失败不能影响收发、游标或连接状态。 */
  private logDiagnostic(level:'debug'|'warn',message:string,...args:unknown[]):void {
    try {
      const result: unknown = this.diagnosticLogger ? this.diagnosticLogger[level](message,...args) : console[level](message,...args);
      if (result && typeof (result as PromiseLike<unknown>).then === 'function')
        void Promise.resolve(result).catch(() => {});
    } catch { /* 日志是旁路，不能让自定义logger故障中断业务。 */ }
  }
  private observeCascade(reason:'foreign_session'|'unsubscribed_event'|'invalid_event',warn=false):void {
    const attempt=(this.relayEventCounts.get(reason)??0)+1;this.relayEventCounts.set(reason,attempt);
    if(attempt!==1&&attempt!==10&&attempt!==100)return;
    this.logDiagnostic(warn?'warn':'debug','mindcenter.relay_event '+JSON.stringify({reason,attempt}));
  }
  private receiveCascadeEvent(client:AgMessageClient,message:RelayInboundMessage):void {
    if(this.closed||client!==this.messages)return;
    const target=[...this.targets.values()].find(t=>t.target===message.senderUserId);
    if(!target){this.observeCascade('foreign_session');return;}
    const envelope=message.data&&typeof message.data==='object'&&!Array.isArray(message.data)?message.data:undefined;
    if(envelope?.protocol===protocol&&envelope.op==='event'&&typeof envelope.sessionId==='string'&&envelope.sessionId!==target.session){
      // 别的端或旧连接的session，先过滤再检查其序号，不能触发当前连接恢复。
      this.observeCascade('foreign_session');return;
    }
    if(!envelope||envelope.protocol!==protocol||envelope.op!=='event'||envelope.sessionId!==target.session||
      !Number.isSafeInteger(envelope.sequence)||Number(envelope.sequence)<1){this.observeCascade('invalid_event',true);return;}
    // 当前业务集成未订阅cascade事件。它不是Outbox行，不能写业务库、推进appliedSeq或代替业务ACK。
    // durable和stream仍由各自已有入口消费；将来订阅事件时需先实现独立的序号与缺口恢复合同。
    this.observeCascade('unsubscribed_event');
  }
  private reportRelayError(error:RelayError):void {
    const code=typeof error.code==='string'&&/^[A-Z_]{1,64}$/.test(error.code)?error.code:'INTERNAL_ERROR';
    if(this.relayWarningReports>=120||this.relayErrorCounts.size>=64&&!this.relayErrorCounts.has(code))return;
    const attempt=(this.relayErrorCounts.get(code)??0)+1;this.relayErrorCounts.set(code,attempt);
    if(attempt!==1&&attempt!==10&&attempt!==100)return;
    this.relayWarningReports++;
    const requestId=typeof error.requestId==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(error.requestId)?error.requestId:undefined;
    this.logDiagnostic('warn','mindcenter.relay '+JSON.stringify({code,requestId,attempt}));
  }
  /** A late wire receipt is authoritative only for its still-owned original dispatch. Never replay a body. */
  private receiveLateCommandReceipt(client:AgMessageClient,response:LateResponse):void {
    if(this.closed||client!==this.messages||response.status!=='completed')return;
    const request=this.requests.get(response.requestId),owner=request?.lateOwner;
    if(!request||!['message.send','conversation.create'].includes(request.kind)||request.lateResult||owner?.client!==client||response.senderUserId!==owner.target.target)return;
    try {
      if(this.target(request.scope)!==owner.target)return;
      const value=object(this.decodeRPC(response,response.requestId));
      if(request.kind==='conversation.create'){
        request.lateResult=this.lateCreateReceipt(request,value);return;
      }
      const message=object(value.conversationMessage??{}),ids=[value.turnId,value.messageId,...(message.id?[message.id]:[])];
      if(ids.some(id=>typeof id!=='string'||id.length===0||id.length>512))return;
      // normalize retains only accepted IDs; no prompt or arbitrary late response body is cached.
      request.lateResult=this.normalize(request,value);
    } catch { /* Malformed/stale replies cannot establish a receipt; keep the original unknown. */ }
  }
  private lateCreateReceipt(request:CommandRequest,value:Record<string,any>):CommandResult|undefined {
    const id=object(value.conversation).id,validId=(v:unknown)=>typeof v==='string'&&v.length>0&&v.length<=512;
    if(!validId(id)||id!==request.params.conversationId)return;
    const requested=Array.isArray(request.params.members)?request.params.members:[],keys=new Set<string>();
    if(requested.length>128)return;
    for(const m of requested){if(m.clientMemberKey===undefined)continue;if(typeof m.clientMemberKey!=='string'||m.clientMemberKey.length===0||m.clientMemberKey.length>128||keys.has(m.clientMemberKey))return;keys.add(m.clientMemberKey);}
    if(value.members!==undefined&&!Array.isArray(value.members))return;
    const members=value.members??[];if(members.length>129)return;
    const safe:any[]=[],matched=new Set<string>(),ids=new Set<string>();let coordinators=0;
    for(const raw of members){
      const m=object(raw);let card:Record<string,any>={};
      if(typeof m.agentCard==='string'){if(m.agentCard.length>4096)return;card=object(JSON.parse(m.agentCard));}
      else if(m.agentCard!==undefined&&m.agentCard!==null)card=object(m.agentCard);
      const key=card.wuyingSdkClientMemberKey,coordinator=['coordinator','primary_receiver'].includes(m.role??m.memberRole);
      if(!keys.has(key)&&!coordinator)continue;
      if(!validId(m.id)||ids.has(m.id))return;ids.add(m.id);
      const entry:any={id:m.id};
      if(coordinator){if(++coordinators>1)return;entry.role='primary_receiver';}
      if(keys.has(key)){if(matched.has(key))return;matched.add(key);entry.agentCard={wuyingSdkClientMemberKey:key};}
      safe.push(entry);
    }
    if(matched.size!==keys.size)return;
    // Reuse the normal receipt decoder with only bounded, identity-checked metadata.
    return this.normalize(request,{conversation:{id},members:safe});
  }
  /** Bounded metadata only: a repeated apply failure must not flood the console. */
  private reportMessageError(error: AgMessageError) {
    if (this.closed || this.messageErrorReports >= 120) return;
    const apply = error.message.startsWith('durable handler failed for group ');
    const seq = apply ? error.message.match(/ seq (\d+); appliedSeq is blocked$/)?.[1] : undefined;
    const causeCode = error.cause instanceof BusinessError ? error.cause.code
      : error.cause && typeof error.cause === 'object' && 'code' in error.cause
        && typeof error.cause.code === 'string' && /^[A-Z_]{1,64}$/.test(error.cause.code)
        ? error.cause.code : undefined;
    const causeName = error.cause instanceof Error && /^[A-Za-z]{1,40}$/.test(error.cause.name)
      ? error.cause.name : undefined;
    // Only SDK-owned fixed strings may be reported. Arbitrary exception text
    // could contain a message body, URL or credential.
    const knownReasons: Record<string, string> = {
      'Unknown AG outbox envelope': 'unknown_envelope',
      'Outbox sender mismatch': 'sender_mismatch',
      'Invalid AG outbox batch': 'invalid_batch',
      'Invalid AG outbox batch order': 'batch_order',
      'Invalid outbox row': 'invalid_row',
      'Invalid AG outbox chunk': 'invalid_chunk',
      'Conflicting AG outbox chunk': 'chunk_conflict',
      'Store checkpoint gap': 'checkpoint_gap',
      'Stored row and coverage anchors exceed their budget': 'row_budget',
      'Same entity version has different content': 'entity_version_conflict',
      'Missing source identity': 'missing_source_identity',
      'Unknown source operation': 'unknown_source_operation',
      'Invalid unsigned int64': 'invalid_int64',
      'Expected source object': 'invalid_source_object',
      'Unsafe source integer': 'unsafe_source_integer',
      'Runtime is not connected': 'runtime_not_connected',
      'Outbox group unavailable': 'outbox_group_unavailable',
      'Outbox group scope mismatch': 'outbox_group_scope_mismatch',
      'Outbox row scope mismatch': 'outbox_row_scope_mismatch',
      'Runtime is not authorized': 'runtime_not_authorized',
      'Stale identity or installation': 'stale_runtime_scope',
      'Stale replica scope': 'stale_replica_scope',
    };
    const causeReason = error.cause instanceof BusinessError ? knownReasons[error.cause.message] : undefined;
    const rawDiagnostic = causeReason === 'entity_version_conflict' && error.cause && typeof error.cause === 'object'
      && 'diagnostics' in error.cause ? error.cause.diagnostics : undefined;
    const d = rawDiagnostic && typeof rawDiagnostic === 'object' ? rawDiagnostic as Record<string, unknown> : {};
    const conflict = causeReason === 'entity_version_conflict' ? {
      table: typeof d.table === 'string' && /^[a-z_]{1,40}$/.test(d.table) ? d.table : undefined,
      source: ['store','hub','agent'].includes(String(d.source)) ? d.source : undefined,
      dataType: typeof d.dataType === 'string' && /^[a-z_]{1,40}$/.test(d.dataType) ? d.dataType : undefined,
      entityKeyHash: typeof d.entityKeyHash === 'string' && /^[a-f0-9]{16}$/.test(d.entityKeyHash) ? d.entityKeyHash : undefined,
      version: typeof d.version === 'string' && /^\d{1,20}$/.test(d.version) ? d.version : undefined,
      priorHash: typeof d.priorHash === 'string' && /^[a-f0-9]{16}$/.test(d.priorHash) ? d.priorHash : undefined,
      incomingHash: typeof d.incomingHash === 'string' && /^[a-f0-9]{16}$/.test(d.incomingHash) ? d.incomingHash : undefined,
      changedFields: Array.isArray(d.changedFields) ? d.changedFields.filter(field => ['ID','Source','DataType','EntityKey','Payload','RootConversationID','GroupID','liveCoverage','deleted'].includes(field)).slice(0, 9) : undefined,
    } : undefined;
    const stage = apply ? 'apply_durable' : error.storage ? 'local_storage' : 'transport';
    const operation = apply ? 'delivery_handler'
      : error.message.startsWith('periodic reconciliation failed') ? 'reconciliation'
      : error.message.startsWith('backfilled record ') ? 'history_backfill'
      : error.message.startsWith('handling a delivery failed') ? 'delivery'
      : 'other';
    // 等待原因只用一个计数器，不占真实错误的key预算，也不保存所有群/seq。
    const waiting=causeCode==='SYNC_NOT_READY'&&causeReason==='runtime_not_connected';
    const key = [stage, error.groupId ?? '', seq ?? '', error.code, causeCode ?? ''].join('|');
    const attempt = waiting ? ++this.waitingRuntimeAttempts : (this.messageErrorAttempts.get(key) ?? 0) + 1;
    if (!waiting && (this.messageErrorAttempts.size < 120 || this.messageErrorAttempts.has(key))) this.messageErrorAttempts.set(key, attempt);
    if (attempt !== 1 && attempt !== 10 && attempt !== 50 && attempt !== 100) return;
    // 只降诊断级别，不改变应用失败与游标。
    if(!waiting)this.messageErrorReports++;
    this.logDiagnostic(waiting?'debug':'warn','mindcenter.ag_message ' + JSON.stringify({
      stage, operation, code: error.code, causeCode, causeReason, causeName, groupId: error.groupId, seq, conflict,
      attempt, storage: error.storage, retryable: error.retryable,
    }));
  }
  async connectRuntime(runtimeId: string, signal: AbortSignal): Promise<Scope> {
    const machine = this.directory.resolve(runtimeId);
    if (!machine.target) throw new BusinessError('UNSUPPORTED', 'Directory has no relay route for this Runtime');
    const existing = this.targets.get(runtimeId); if (existing) return existing.scope;
    let stage='relay_connect';
    try {
      await this.ensureRelay(signal);
      stage='runtime_open';
      const epoch = this.connectionEpoch, session = uuid();
      const reply = await this.envelope(machine.target, session, 'open', { protocol: 'agui' });
      const frame = object(reply.data), body = object(frame.body);
      const installationId = object(body.gatewayCascade).instanceId;
      if (typeof installationId !== 'string' || !installationId) throw new BusinessError('PROTOCOL_ERROR', 'Missing Gateway instance identity');
      const scope = { ...machine.principal, runtimeId, installationId, authGeneration: session };
      const target: Target = { target: machine.target, name: machine.name, session, scope, agents: [] };
      stage='agent_catalog';
      const agents = await this.rpc(target, 'gateway.listAgents', {});
      target.agents = Array.isArray(agents) ? agents : object(agents).agents;
      if (!Array.isArray(target.agents)) throw new BusinessError('PROTOCOL_ERROR', 'Invalid Agent catalog');
      if (this.closed || signal.aborted || epoch !== this.connectionEpoch) throw new BusinessError('CLIENT_CLOSED', 'Connection ended');
      this.targets.set(runtimeId, target); this.selectedRuntimes.add(runtimeId);
      this.wakeTargetWaiters();
      return scope;
    } catch (e) {
      const code=typeof (e as any)?.code==='string'&&/^[A-Z_]{1,64}$/.test((e as any).code)?(e as any).code:'CONNECT_FAILED';
      const reportKey=runtimeId+':'+stage+':'+code,now=Date.now();
      if(now-(this.connectReports.get(reportKey)??0)>=30000){if(this.connectReports.size>=120)this.connectReports.delete(this.connectReports.keys().next().value!);this.connectReports.set(reportKey,now);this.logDiagnostic('warn','mindcenter.runtime_connect '+JSON.stringify({runtimeId,stage,code}));}
      if (stage === 'runtime_open' && e instanceof RelayError && e.code === 'BUSY' && e.message === 'request rate limit exceeded') {
        // IM rejected this open before admission. Preserve the wire outcome.
        throw new BusinessError('SYNC_NOT_READY', 'Selected Runtime relay open was rate limited', 'unknown');
      }
      if (e instanceof BusinessError) throw e;
      throw new BusinessError('SYNC_NOT_READY', 'Selected Runtime relay connection failed', 'not_started', true);
    }
  }
  private envelope(target: string, sessionId: string, op: string, payload: unknown, requestId = uuid(), deadlineAt?: number) {
    if (this.closed || !this.messages) throw new BusinessError('CLIENT_CLOSED', 'Transport is closed');
    const remaining = deadlineAt === undefined ? 15000 : deadlineAt - Date.now();
    if (remaining <= 0) throw new BusinessError('TIMEOUT', 'Call deadline elapsed before relay dispatch');
    // Relay accepts 1..120s. A shorter call still ends its local wait on time;
    // continue preserves remote work and the original request's receipt owner.
    const timeoutMs = Math.max(1000, Math.min(120000, Math.ceil(remaining)));
    return this.messages.relayRequest({ requestId, targetUserId: target, data: { protocol, sessionId, op, payload } as JSONValue, timeoutPolicy: 'continue', timeoutMs, persist: false, allowHistoryPull: false });
  }
  private async rpc(target: Target, method: string, params: unknown, id = uuid(), deadlineAt?: number) {
    try {
      const reply = await this.envelope(target.target, target.session, 'rpc', { jsonrpc: '2.0', id, method, params }, id, deadlineAt);
      return this.decodeRPC(reply, id);
    } catch (error) {
      // 只有可信 RelayError 的双重事实证明未受理且未开始，BUSY 代码本身不够。
      if (error instanceof RelayError && error.code === 'BUSY' && error.acceptance === 'not_accepted' && error.execution === 'not_started')
        throw new BusinessError('SYNC_NOT_READY', 'Relay is busy; the operation was not admitted', 'not_started', true);
      const e = error as { code?: string };
      // Relay terminal failure is authoritative; waiting for a second receipt cannot change it.
      if (e.code === 'REMOTE_HANDLER_NOT_FOUND') throw new BusinessError('UNSUPPORTED', 'Gateway relay method is not available', 'confirmed');
      if (e.code === 'REMOTE_ERROR') throw new BusinessError('BUSINESS_REJECTED', 'Gateway relay rejected the request', 'confirmed');
      throw error;
    }
  }
  private decodeRPC(reply: Pick<RelayResult, 'data' | 'status'>, id: string) {
    const data = object(reply.data);
    const hasResult = Object.hasOwn(data, 'result'), hasError = Object.hasOwn(data, 'error');
    // Gateway's Go Response always serializes result, including result:null
    // on Failure. Accept that error shape, but never an error with real data.
    if (reply.status !== 'completed' || data.jsonrpc !== '2.0' || data.id !== id ||
        (!hasResult && !hasError) || (hasError && hasResult && data.result !== null)) throw new BusinessError('PROTOCOL_ERROR', 'Invalid AG reply');
    if (hasError) {
      const error = object(data.error), detail = error.data && typeof error.data === 'object' && !Array.isArray(error.data) ? error.data as Record<string, unknown> : {};
      if (!Number.isInteger(error.code) || typeof error.message !== 'string') throw new BusinessError('PROTOCOL_ERROR', 'Invalid AG error');
      // Correlation only: never print the request body, credentials, or the
      // server's free-form error message.
      this.logDiagnostic('warn','mindcenter.rpc_rejected ' + JSON.stringify({ requestId: id,
        rpcCode: typeof error.code === 'number' ? error.code : undefined,
        reason: typeof detail.code === 'string' && /^[a-zA-Z_]{1,64}$/.test(detail.code) ? detail.code : undefined }));
      // A completed error envelope proves only that the RPC replied. Internal
      // errors and server timeouts do not prove that an accepted mutation had no
      // effects. Keep its original request available for read-only reconciliation.
      // Match protocol fields, never the server's free-form message.
      if (error.code === -32603 || error.code === -32005) {
        const code = error.code === -32005 || detail.code === 'timeout' ? 'TIMEOUT' : 'OUTCOME_UNKNOWN';
        throw new BusinessError(code, 'AG operation result remains uncertain', 'unknown');
      }
      const codes: Record<string, ErrorCode> = { invalid_param: 'INVALID_ARGUMENT', unauthorized: 'FORBIDDEN', conflict: 'CONFLICT', conversation_unavailable: 'CONFLICT', not_found: 'NOT_FOUND', conversation_not_found: 'NOT_FOUND', cancelled: 'CANCELLED' };
      throw new BusinessError(codes[String(detail.code)] ?? 'BUSINESS_REJECTED', 'AG rejected the operation', 'confirmed');
    }
    return data.result;
  }
  async start(sink: PushSink, signal: AbortSignal) {
    this.sink = sink;
    this.stopSignal = signal;
    if(this.scopedReadiness)this.startPresence(signal);
    this.heartbeat = setInterval(() => { for (const t of this.targets.values()) void this.pingTarget(t); }, 15000);
    this.catalogRefresh = setInterval(() => { for (const t of this.targets.values()) void this.refreshCatalog(t); }, 60_000);
  }
  private async pingTarget(target:Target):Promise<void> {
    try { await this.envelope(target.target,target.session,'ping',{}); }
    catch(error) {
      if(this.closed||this.targets.get(target.scope.runtimeId)!==target)return;
      // Waiting/admission failures and in-progress replies do not establish a revoked peer/session.
      // This only preserves the still-current Target: no success, lease extension or request replay.
      const retain=error instanceof RelayError&&['RESPONSE_TIMEOUT','ACCEPT_TIMEOUT','BUSY','REQUEST_IN_PROGRESS'].includes(error.code);
      if(this.heartbeatFailureReports++<120){
        const requestId=error instanceof RelayError&&typeof error.requestId==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(error.requestId)?error.requestId:undefined;
        this.logDiagnostic('warn','mindcenter.heartbeat '+JSON.stringify({runtimeId:target.scope.runtimeId,requestId,code:error instanceof RelayError?error.code:'REQUEST_FAILED',action:retain?'retain':'retire',connectionGeneration:this.scopeGeneration(target.scope)}));
      }
      if(retain)return; // No retry and no new health claim; keep the original owner for receipt reconciliation.
      this.revokeProcessScope(target.scope);this.targets.delete(target.scope.runtimeId);
    }
  }
  async initializeRuntime(scope: Scope) {
    const t = this.target(scope), sink = this.sink!;
    try {
    await this.recovery.restore(scope);
    const streamId = 'directory', previous = await sink.checkpoint(t.scope, streamId), version = String(Date.now());
    await sink.store({ scope: t.scope, streamId, checkpoint: version, predecessor: previous, phase: { kind: 'incremental' }, changes: [
      { op: 'upsert', row: { table: 'agent_catalog', key: t.scope.runtimeId, version, data: { agents: t.agents } } },
    ] });
    sink.status(t.scope, { phase: (this.scopedReadiness?this.messages?.linkState('group_message')==='ready':this.runtimeMessageReady(t.target)) ? 'ready' : 'initializing', coverage: 'partial' });
    // The unified Client owns both links. Its group handler commits the AG
    // row to the business replica before agmsg advances appliedSeq.
    if(this.scopedReadiness)void this.refreshCatalog(t);else await this.refreshCatalog(t);
    } catch (error) { if (this.targets.get(scope.runtimeId) === t) this.targets.delete(scope.runtimeId); throw error; }
  }
  private refreshCatalog(target: Target): Promise<void> {
    const key = target.scope.runtimeId;
    const taskKey=canonical([target.scope,target.session]);
    const running = this.catalogTasks.get(taskKey);
    if (running) return running;
    const task = (async () => {
      if (!this.sink || this.targets.get(key) !== target) return;
      const facts=this.catalogFacts.get(target)??{routes:false,agents:false,models:false};this.catalogFacts.set(target,facts);
      try {
        const response = await this.rpc(target, 'gateway.listAgents', {});
        const agents = Array.isArray(response) ? response : object(response).agents;
        if (!Array.isArray(agents)) throw new BusinessError('PROTOCOL_ERROR', 'Invalid Agent route catalog');
        if (!this.closed && this.targets.get(key) === target && this.sink && canonical(agents) !== canonical(target.agents)) {
          const streamId = 'directory', previous = await this.sink.checkpoint(target.scope, streamId);
          const version = (BigInt(Date.now()) > BigInt(previous || '0') ? BigInt(Date.now()) : BigInt(previous || '0') + 1n).toString();
          await this.sink.store({ scope: target.scope, streamId, predecessor: previous, checkpoint: version,
            phase: { kind: 'incremental' }, changes: [{ op: 'upsert', row: { table: 'agent_catalog', key, version, data: { agents } } }] });
          target.agents = agents;
        }
        if(this.targets.get(key)===target){facts.routes=true;this.invalidate(target);}
      } catch (error) {
        facts.routes=false;this.invalidate(target);
        if (!this.closed && this.targets.get(key) === target) this.logDiagnostic('warn','mindcenter.route_catalog ' + JSON.stringify({ code: error instanceof BusinessError ? error.code : 'QUERY_FAILED' }));
      }
      await Promise.all((['agent.list','agent.models'] as const).map(async dataType => {
        try {
          const result = await this.authentication.runtimeData(key, dataType, this.stopSignal);
          const payload = object(result.payload);
          const field = dataType === 'agent.list' ? 'agents' : 'models';
          if (payload.schemaVersion !== '1' || payload.dataType !== dataType || !Array.isArray(payload[field])) throw new BusinessError('PROTOCOL_ERROR', 'Invalid Runtime catalog payload');
          if (this.closed || this.targets.get(key) !== target || !this.sink) return;
          const streamId = 'runtime_data:' + dataType;
          const table = dataType === 'agent.list' ? 'runtime_agent_catalog' : 'runtime_model_catalog';
          const previous = await this.sink.checkpoint(target.scope, streamId);
          if (previous && BigInt(previous) >= BigInt(result.dataVersion)) {
            if (previous === result.dataVersion) {
              const saved = (await this.sink.rows(target.scope, table)).find(row => row.key === key);
              if (!saved || canonical(saved.data) !== canonical(payload)) throw new BusinessError('PROTOCOL_ERROR', 'Runtime catalog version conflict');
            }
            if(previous!==result.dataVersion)throw new BusinessError('PROTOCOL_ERROR','Runtime catalog version regressed');
            facts[dataType==='agent.list'?'agents':'models']=true;this.invalidate(target);return;
          }
          await this.sink.store({ scope: target.scope, streamId, predecessor: previous, checkpoint: result.dataVersion,
            phase: { kind: 'incremental' }, changes: [{ op: 'upsert', row: { table, key, version: result.dataVersion, data: payload } }] });
          facts[dataType==='agent.list'?'agents':'models']=true;this.invalidate(target);
        } catch (error) {
          facts[dataType==='agent.list'?'agents':'models']=false;this.invalidate(target);
          if (!this.closed && this.targets.get(key) === target) this.logDiagnostic('warn','mindcenter.runtime_data ' + JSON.stringify({ dataType, code: error instanceof BusinessError ? error.code : 'QUERY_FAILED' }));
        }
      }));
    })().finally(() => { if (this.catalogTasks.get(taskKey) === task) this.catalogTasks.delete(taskKey); });
    this.catalogTasks.set(taskKey, task);
    return task;
  }
  private messageStatus(phase: 'initializing' | 'ready' | 'stale') {
    if (!this.sink || this.closed) return;
    for (const target of this.targets.values()) this.sink.status(target.scope, { phase:phase==='ready'&&!this.scopedReadiness&&!this.runtimeMessageReady(target.target)?'initializing':phase, coverage: 'partial' });
  }
  /** 一个AG的首群Ready不能把其他AG的业务副本也标记为已恢复。 */
  private runtimeMessageReady(machineId:string):boolean {
    const client=this.messages;if(!client||client.linkState('group_message')!=='ready')return false;
    const target=[...this.targets.values()].find(t=>t.target===machineId);
    if(target&&this.recovery.recoveringScope(target.scope))return false;
    if(this.messageInitialSync?.waitForAllGroups)return true;
    const groups=client.listGroupSyncStates().filter(s=>s.controllerUserId===machineId);
    return groups.some(s=>s.state==='ready')||groups.length===0&&client.getInitialSyncProgress().discoveryComplete;
  }
  private resumeRuntimes() {
    if (this.closed || !this.sink || !this.selectedRuntimes.size || this.resumeTask) return;
    const epoch = this.connectionEpoch, sink = this.sink;
    this.resumeTask = (async () => {
      const results = await Promise.allSettled([...this.selectedRuntimes].map(id => sink.reactivate(id)));
      if (this.closed || epoch !== this.connectionEpoch) return;
      if (results.some(result => result.status === 'rejected') && !this.resumeTimer) {
        this.resumeTimer = setTimeout(() => { this.resumeTimer = undefined; this.resumeRuntimes(); }, 15000);
      }
    })().finally(() => {
      this.resumeTask = undefined;
      // A newer control generation may have become ready while the previous
      // reactivation was still draining. Do not strand passive subscribers.
      if (!this.closed && epoch !== this.connectionEpoch && this.controlReady) this.resumeRuntimes();
    });
  }
  private persistOutbox(target: Target, row: Record<string, any>, streamId: string, invalid: () => boolean, cleanup: Change[] = []) {
    return this.persistOutboxRows(target, [row], streamId, invalid, cleanup);
  }
  private persistOutboxRows(target: Target, rows: Record<string, any>[], streamId: string, invalid: () => boolean, cleanup: Change[] = []) {
    if (!rows.length || rows.length > 50) throw new BusinessError('PROTOCOL_ERROR', 'Invalid AG outbox batch');
    for (const row of rows) {
      decimal(row.ID);
      if (!['store','hub','agent'].includes(row.Source) || typeof row.Payload !== 'string' || typeof row.EntityKey !== 'string' || typeof row.DataType !== 'string') throw new BusinessError('PROTOCOL_ERROR', 'Invalid outbox row');
      nativePayload(row);
    }
    const id = decimal(rows[rows.length - 1].ID);
    // All authorized AG rows, including internal Hub frames, remain available
    // in the raw replica. The public conversation projection selects its own
    // displayable subset without changing the source facts.
    if (++this.pendingCount > 128) { this.pendingCount--; throw new BusinessError('STORAGE_UNAVAILABLE', 'Receiver busy'); }
    const task = this.queue.then(async () => {
      if (invalid() || !this.sink) throw new BusinessError('CLIENT_CLOSED', 'Receiver closed');
      const previous = await this.sink.checkpoint(target.scope, streamId);
      if (previous && BigInt(previous) >= BigInt(id)) return;
      await this.sink.store({ scope: target.scope, streamId, predecessor: previous, checkpoint: id, phase: { kind: 'incremental' }, changes: [
        ...rows.map(row => ({ op: 'upsert' as const, row: { table: 'native_outbox', key: nativeEntityKey(row), version: decimal(row.ID), data: row } })),
        ...cleanup,
      ] });
    });
    this.queue = task.catch(() => {});
    return task.finally(() => { this.pendingCount--; });
  }
  private wakeTargetWaiters(groupId?:string) { for (const wake of [...(groupId?this.groupTargetWaiters.get(groupId)??[]:this.targetWaiters)]) wake(); }
  private async waitForSelectedTarget(senderUserId: string, client:AgMessageClient,groupId?:string): Promise<Target> {
    // 未选择/暂离线的Runtime只等待连接事件，不反复读Inbox、解码和抛错。
    // 不自动连接其他设备，也不提前确认消息；appliedSeq仍由成功的业务落盘推进。
    let generation=groupId?client.getGroupSyncState?.(groupId)?.membershipGeneration:undefined;
    while (!this.closed && this.messages===client) {
      const membership=groupId?(this.groupReadinessSignatures.get(groupId)??client.getGroupSyncState?.(groupId)):undefined;
      if(membership){
        generation??=membership.membershipGeneration;
        if(membership.state==='revoked'||membership.membershipGeneration!==generation||membership.controllerUserId&&membership.controllerUserId!==senderUserId)throw new BusinessError('FORBIDDEN','Group membership changed while waiting');
      }
      const target = [...this.targets.values()].find(t => t.target === senderUserId);
      if (target) return target;
      const selected=[...this.selectedRuntimes].some(runtimeId=>this.directory.resolve(runtimeId).target===senderUserId);
      if (selected && this.controlReady) this.resumeRuntimes();
      await new Promise<void>((resolve, reject) => {
        const cleanup=()=>{this.stopSignal?.removeEventListener('abort',abort);this.targetWaiters.delete(wake);if(groupId){const list=this.groupTargetWaiters.get(groupId);list?.delete(wake);if(!list?.size)this.groupTargetWaiters.delete(groupId);}};
        const wake = () => { cleanup();resolve(); };
        const abort = () => { cleanup();reject(new BusinessError('CLIENT_CLOSED', 'Receiver closed')); };
        this.targetWaiters.add(wake);
        if(groupId){const list=this.groupTargetWaiters.get(groupId)??new Set<()=>void>();list.add(wake);this.groupTargetWaiters.set(groupId,list);}
        this.stopSignal?.addEventListener('abort', abort, { once: true });
        // A reconnect can complete between the target check and registration.
        if (this.stopSignal?.aborted) abort();
        else if (this.closed || this.messages!==client || [...this.targets.values()].some(t => t.target === senderUserId)) { this.targetWaiters.delete(wake); wake(); }
      });
    }
    throw new BusinessError('CLIENT_CLOSED', 'Receiver closed');
  }
  private async receiveAGMessage(client: AgMessageClient, delivery: DeliveryMessage) {
    if (this.closed || delivery.deliveryClass !== 'durable' || delivery.localOrigin) return;
    const envelope = object(delivery.data);
    // A selected AG sender must not be marked applied when its business wire
    // shape is unknown; that would irreversibly skip the row in agmsg's inbox.
    if (envelope.type !== recoveryType && envelope.type !== agOutboxType && envelope.type !== agOutboxType + '.chunk' && envelope.type !== agOutboxType + '.batch') {
      if (this.targets.size && [...this.targets.values()].some(t => t.target === delivery.senderUserId)) throw new BusinessError('PROTOCOL_ERROR', 'Unknown AG outbox envelope');
      return;
    }
    if (typeof envelope.machineId !== 'string' || envelope.machineId !== delivery.senderUserId) throw new BusinessError('PROTOCOL_ERROR', 'Outbox sender mismatch');
    for (;;) {
      const target = await this.waitForSelectedTarget(delivery.senderUserId,client,delivery.groupId);
      try { await this.applySelectedAGMessage(client, delivery, envelope, target); return; }
      catch (error) {
        // Control reconnect revokes the old scope while the independent group
        // inbox may already be committing this frame. Retry only that race,
        // with a newly authorized target; never retry a wire-scope violation.
        if (!(error instanceof BusinessError) || error.code !== 'FORBIDDEN'
          || !['Runtime is not authorized', 'Stale identity or installation', 'Stale replica scope'].includes(error.message)
          || this.targets.get(target.scope.runtimeId) === target) throw error;
      }
    }
  }
  private async previewAGMessage(client: AgMessageClient, delivery: DeliveryMessage) {
    if (this.closed || client !== this.messages || !this.sink || delivery.localOrigin || delivery.deliveryClass !== 'durable') return;
    // 初始化期间的Push不能把半个群伪装成可用会话；显式旧全量模式没有按需状态。
    const sync=client.getGroupSyncState?.(delivery.groupId);
    if(sync&&sync.state!=='ready')return;
    const target = [...this.targets.values()].find(t => t.target === delivery.senderUserId);
    if (!target) return;
    const envelope = object(delivery.data);
    if (envelope.machineId !== target.target || ![agOutboxType, agOutboxType + '.batch'].includes(envelope.type)) return;
    // onReceived carries the conversation ID already checked against the
    // local visible group. Do not issue get_virtual_group for every Hub delta:
    // that network round trip can make the preview slower than Store apply.
    const conversationId = delivery.verifiedConversationId;
    if (!conversationId || client !== this.messages || this.targets.get(target.scope.runtimeId) !== target) return;
    if (envelope.rootConversationId !== conversationId) return;
    const values = envelope.type === agOutboxType + '.batch' ? envelope.rows : [envelope.row];
    if (!Array.isArray(values) || values.length < 1 || values.length > 50) return;
    const rows = [] as { table: string; key: string; version: string; data: Record<string, unknown> }[];
    for (const value of values) {
      const row = object(value);
      if (row.Source !== 'hub' || row.DataType !== 'hub_frame' || row.RootConversationID !== conversationId ||
          row.GroupID && row.GroupID !== delivery.groupId || typeof row.Payload !== 'string' || typeof row.EntityKey !== 'string') return;
      const payload = nativePayload(row);
      if (payload?.visibility !== 'public') continue;
      rows.push({ table: 'native_outbox', key: nativeEntityKey(row), version: decimal(row.ID), data: row });
    }
    if (rows.length) {
      this.sink.process?.(target.scope,{conversationId,source:'durable',rows,membershipGeneration:sync?.membershipGeneration});
      this.sink.preview?.(target.scope, rows);
    }
  }
  /** Raw streams remain display-only. The SDK's current visible group/controller
   * verifies access synchronously; no per-delta directory RPC or pre-auth body queue. */
  private previewProcessStream(client:AgMessageClient,event:StreamEvent) {
    if(!this.sink?.process||client!==this.messages||this.closed)return;
    if(event.type==='lifecycle'){
      for(const [key,entry]of this.processChunks)if(entry.stream===event.streamId)this.processChunks.delete(key);
      const prior=this.processStreams.get(event.streamId);
      if(!prior)return;
      const group=client.getGroupSyncState(prior.groupId);
      if(!group||group.state!=='ready'||group.conversationId!==prior.conversationId||group.membershipGeneration!==prior.generation||this.targets.get(prior.scope.runtimeId)?.target!==group.controllerUserId){this.processStreams.delete(event.streamId);return;}
      this.processStreams.delete(event.streamId);
      if(event.status!=='closed'&&this.targets.get(prior.scope.runtimeId)?.scope===prior.scope)
        this.sink.process(prior.scope,{conversationId:prior.conversationId,source:'stream',rows:[],stream:{id:event.streamId,sequence:'0',gap:true}});
      return;
    }
    const packet=event.packet,group=client.getGroupSyncState(packet.groupId);
    const target=[...this.targets.values()].find(t=>t.target===packet.senderUserId);
    if(!target||!group||group.state!=='ready'||group.controllerUserId!==target.target)return;
    let envelope=object(packet.data);
    if(envelope.machineId!==target.target||envelope.rootConversationId!==group.conversationId)return;
    const root=group.conversationId;
    for(const [key,e]of this.processStreams)if(e.conversationId===root&&e.generation!==group.membershipGeneration)this.processStreams.delete(key);
    for(const [key,e]of this.processChunks)if(e.root===root&&e.generation!==group.membershipGeneration)this.processChunks.delete(key);
    if(envelope.type===agOutboxType+'.stream_end'){
      this.processStreams.delete(packet.streamId);
      this.sink.process(target.scope,{conversationId:root,source:'stream',rows:[],membershipGeneration:group.membershipGeneration,stream:{id:packet.streamId,sequence:packet.seq,closed:true}});return;
    }
    if(envelope.type===agOutboxType+'.chunk'){
      const gap=()=>this.sink?.process?.(target.scope,{conversationId:root,source:'stream',rows:[],membershipGeneration:group.membershipGeneration,stream:{id:packet.streamId,sequence:packet.seq,gap:true}});
      const now=Date.now();
      for(const [key,e]of this.processChunks)if(e.at<now-30000||e.generation!==group.membershipGeneration&&e.root===root)this.processChunks.delete(key);
      try{
        const chunk=parseOutboxChunk(envelope);if(chunk.source!=='hub')return;
        const key=canonical([target.scope,group.groupId,group.membershipGeneration,packet.streamId,chunkPrefix(group.groupId,chunk)]);
        let entry=this.processChunks.get(key);
        if(!entry){if(this.processChunks.size>=16){gap();return;}entry={scope:target.scope,root,stream:packet.streamId,generation:group.membershipGeneration,at:now,parts:new Map()};this.processChunks.set(key,entry);}
        const prior=entry.parts.get(chunk.index);if(prior&&canonical(prior)!==canonical(chunk)){this.processChunks.delete(key);gap();return;}
        entry.parts.set(chunk.index,chunk);entry.at=now;
        let size=0;for(const e of this.processChunks.values())for(const p of e.parts.values())size+=p.data.length;
        if(size>4_194_304){this.processChunks.delete(key);gap();return;}
        if(entry.parts.size!==chunk.count){
          if(packet.phase==='end'){this.processChunks.delete(key);gap();return;}
          if(!this.processStreams.has(packet.streamId)&&this.processStreams.size>=256)this.processStreams.delete(this.processStreams.keys().next().value!);
          this.processStreams.set(packet.streamId,{scope:target.scope,conversationId:root,groupId:group.groupId,generation:group.membershipGeneration});
          this.sink.process(target.scope,{conversationId:root,source:'stream',rows:[],membershipGeneration:group.membershipGeneration,stream:{id:packet.streamId,sequence:packet.seq}});return;
        }
        envelope=assembleOutboxChunks([...entry.parts.values()]);this.processChunks.delete(key);
      }catch{for(const [key,e]of this.processChunks)if(e.stream===packet.streamId)this.processChunks.delete(key);gap();return;}
    }
    if(![agOutboxType,agOutboxType+'.batch'].includes(envelope.type))return;
    const values=envelope.type===agOutboxType+'.batch'?envelope.rows:[envelope.row];
    if(!Array.isArray(values)||!values.length||values.length>50)return;
    const rows:ReplicaRow[]=[];
    for(const value of values){
      const row=object(value);
      if(row.Source!=='hub'||row.DataType!=='hub_frame'||row.RootConversationID!==root||row.GroupID&&row.GroupID!==group.groupId||typeof row.Payload!=='string'||typeof row.EntityKey!=='string')return;
      rows.push({table:'native_outbox',key:nativeEntityKey(row),version:decimal(row.ID),data:row});
    }
    if(!this.processStreams.has(packet.streamId)&&this.processStreams.size>=256)this.processStreams.delete(this.processStreams.keys().next().value!);
    this.processStreams.set(packet.streamId,{scope:target.scope,conversationId:root,groupId:group.groupId,generation:group.membershipGeneration});
    this.sink.process(target.scope,{conversationId:root,source:'stream',rows,membershipGeneration:group.membershipGeneration,stream:{id:packet.streamId,sequence:packet.seq,closed:packet.phase==='end'}});
    // The same admitted public Hub rows feed the existing bounded display owner.
    // Stream delivery never commits Store facts or advances a durable cursor.
    const previews=rows.filter(row=>{try{return nativePayload(row.data)?.visibility==='public';}catch{return false;}});
    if(previews.length)this.sink.preview?.(target.scope,previews);
    if(packet.phase==='end')this.processStreams.delete(packet.streamId);
  }
  private revokeProcessScope(scope:Scope){
    for(const key of this.bindings.keys())if(key.startsWith(canonical([scope]).slice(0,-1)))this.bindings.delete(key);
    for(const [key,e]of this.processChunks)if(canonical(e.scope)===canonical(scope))this.processChunks.delete(key);
    for(const [key,e]of this.processStreams)if(canonical(e.scope)===canonical(scope))this.processStreams.delete(key);
    this.sink?.revoke(scope);
  }
  private async applySelectedAGMessage(client: AgMessageClient, delivery: DeliveryMessage, envelope: Record<string, any>, target: Target) {
    // Recheck after any wait for Runtime recovery; an earlier delivery check
    // must not outlive a membership removal. This reads local SDK state.
    const conversationId = await client.verifiedConversationId(delivery.groupId);
    const group = conversationId
      ? { conversationId, status: 'ready' }
      : await client.getGroup({ groupId: delivery.groupId });
    if (!group || group.status !== 'ready') throw new BusinessError('FORBIDDEN', 'Outbox group unavailable');
    if (envelope.type === recoveryType) {
      await this.recovery.receive(target.scope,delivery.groupId,group.conversationId,target.target,decimal(delivery.seq),envelope);
      return;
    }
    if (envelope.type === agOutboxType + '.chunk') {
      const chunk = parseOutboxChunk(envelope);
      if (chunk.rootConversationId !== group.conversationId) throw new BusinessError('FORBIDDEN', 'Outbox group scope mismatch');
      await this.persistChunk(client, delivery.groupId, target, chunk,delivery.seq===undefined?undefined:decimal(delivery.seq));
      return;
    }
    if (envelope.type === agOutboxType + '.batch') {
      if (envelope.rootConversationId !== group.conversationId || !Array.isArray(envelope.rows) || envelope.rows.length < 2 || envelope.rows.length > 50) throw new BusinessError('PROTOCOL_ERROR', 'Invalid AG outbox batch');
      let prior = 0n;
      let source = '';
      const rows: Record<string, any>[] = [];
      for (const value of envelope.rows) {
        const row = object(value), id = BigInt(decimal(row.ID));
        if (id <= prior || source && row.Source !== source || !['store', 'hub', 'agent'].includes(row.Source)) throw new BusinessError('PROTOCOL_ERROR', 'Invalid AG outbox batch order');
        if (row.RootConversationID !== group.conversationId || row.GroupID && row.GroupID !== delivery.groupId) throw new BusinessError('FORBIDDEN', 'Outbox row scope mismatch');
        if (typeof row.Payload !== 'string' || typeof row.EntityKey !== 'string' || typeof row.DataType !== 'string') throw new BusinessError('PROTOCOL_ERROR', 'Invalid outbox row');
        nativePayload(row);
        prior = id; source = String(row.Source);
        rows.push(row);
      }
      if (source === 'store' && this.recovery.recovering(delivery.groupId) && await this.recovery.delta(target.scope,delivery.groupId,decimal(delivery.seq),rows)) return;
      await this.persistOutboxRows(target, rows, 'agmsg:' + delivery.groupId + ':' + source, () => this.closed || client !== this.messages);
      return;
    }
    await this.applyAGEnvelope(client, delivery.groupId, target, group.conversationId, envelope,[],delivery.seq===undefined?undefined:decimal(delivery.seq));
  }
  private async applyAGEnvelope(client: AgMessageClient, groupId: string, target: Target, conversationId: string, envelope: Record<string, any>, cleanup: Change[] = [],deliverySeq?:string) {
    if (envelope.type !== agOutboxType || envelope.machineId !== target.target || envelope.rootConversationId !== conversationId) throw new BusinessError('FORBIDDEN', 'Outbox group scope mismatch');
    const row = object(envelope.row);
    if (row.RootConversationID !== conversationId || (row.GroupID && row.GroupID !== groupId)) throw new BusinessError('FORBIDDEN', 'Outbox row scope mismatch');
    if (row.Source==='store' && this.recovery.recovering(groupId) && await this.recovery.delta(target.scope,groupId,decimal(deliverySeq),[row],cleanup)) return;
    await this.persistOutbox(target, row, 'agmsg:' + groupId + ':' + row.Source, () => this.closed || client !== this.messages, cleanup);
  }
  private async persistChunk(client: AgMessageClient, groupId: string, target: Target, chunk: OutboxChunk,deliverySeq?:string) {
    if (!this.sink || client !== this.messages) throw new BusinessError('CLIENT_CLOSED', 'Receiver closed');
    // The business commit may have succeeded just before agmsg persisted its
    // appliedSeq. Replayed final fragments must acknowledge that committed row.
    const applied = await this.sink.checkpoint(target.scope, 'agmsg:' + groupId + ':' + chunk.source);
    if (!this.recovery.recovering(groupId) && applied && BigInt(applied) >= BigInt(chunk.outboxId)) return;
    const prefix = chunkPrefix(groupId, chunk), key = chunkKey(groupId, chunk);
    const existing = await this.sink.rows(target.scope, 'agmsg_chunk');
    const prior = existing.find(row => row.key === key);
    if (prior && canonical(prior.data) !== canonical(chunk)) throw new BusinessError('PROTOCOL_ERROR', 'Conflicting AG outbox chunk');
    const streamId = 'agmsg:chunk:' + prefix, checkpoint = String(chunk.index + 1);
    const previous = await this.sink.checkpoint(target.scope, streamId);
    if (!previous || BigInt(previous) < BigInt(checkpoint)) {
      await this.sink.store({ scope: target.scope, streamId, predecessor: previous, checkpoint,
        phase: { kind: 'incremental' }, changes: [{ op: 'upsert', row: { table: 'agmsg_chunk', key, version: '1', data: chunk as unknown as Record<string, unknown> } }] });
    }
    if (chunk.index !== chunk.count - 1) return;
    const rows = (await this.sink.rows(target.scope, 'agmsg_chunk')).filter(row => row.key.startsWith(prefix + ':'));
    const parts = rows.map(row => parseOutboxChunk(row.data));
    const envelope = assembleOutboxChunks(parts);
    const cleanup: Change[] = rows.map(row => ({ op: 'delete', table: 'agmsg_chunk', key: row.key, version: '2' }));
    await this.applyAGEnvelope(client, groupId, target, chunk.rootConversationId, envelope, cleanup,deliverySeq);
  }
  private target(scope: Scope) { const t = this.targets.get(scope.runtimeId); if (!t || canonical(t.scope) !== canonical(scope)) throw new BusinessError('FORBIDDEN', 'Runtime scope mismatch'); return t; }
  private attachmentPorts(t: Target,conversationId?:string,deadlineAt?:number): AttachmentPorts & {hasEffects():boolean} {
    let effects=false;
    const check = () => {try{if(conversationId)this.admit(t.scope,conversationId);if(this.closed)throw new BusinessError('CLIENT_CLOSED','Client closed');if(this.target(t.scope)!==t)throw new BusinessError('FORBIDDEN','Attachment Runtime authorization changed');}catch(error){if(this.scopedReadiness&&effects)throw new BusinessError(error instanceof BusinessError?error.code:'PROTOCOL_ERROR','Attachment operation already has a dispatched effect','unknown');throw error;}};
    const metadata = async (attachmentId: string, conversationId: string) => {
      if (!this.sink) return;
      const rows = await this.sink.rows(t.scope, 'native_outbox'); check();
      for (const row of rows) {
        if (row.deleted || row.data.Source !== 'store' || row.data.DataType !== 'attachment') continue;
        let p: Record<string, unknown>; try { p = object(JSON.parse(String(row.data.Payload))); } catch { continue; }
        const owner = p.conversation_id, root = p.root_conversation_id ?? owner;
        if (row.data.RootConversationID && row.data.RootConversationID !== root) continue;
        if (p.op !== 'delete' && p.attachment_id === attachmentId && (owner === conversationId || root === conversationId)) {
          return {id:attachmentId, kind:p.kind, name:p.file_name, mime:p.mime_type, size:p.size_bytes};
        }
      }
    };
    return {check,hasEffects:()=>effects, signal:this.stopSignal, rpc:(method,params,id)=>{check();if(method!=='gateway.getAttachmentHostPreview')effects=true;return this.rpc(t,method,params,id,deadlineAt);}, metadata,
      owns:async(attachmentId,conversationId)=>!!await metadata(attachmentId,conversationId)};
  }
  async imGroupAttachment(scope:Scope,action:'prepare'|'attach'|'query',params:Record<string,unknown>,deadlineAt?:number):Promise<unknown> {
    const target=this.target(scope),ports=this.attachmentPorts(target,action==='query'?undefined:String(params.conversationId),deadlineAt);
    const method={prepare:'gateway.prepareConversationAttachmentTarget',attach:'gateway.attachImGroupFile',query:'gateway.getImGroupAttachmentOperation'}[action];
    let value:unknown, dispatched=false;
    try {
      const capabilities=object(await this.rpc(target,'initialize',{protocol:'agui'},undefined,deadlineAt));ports.check();
      if(!Array.isArray(capabilities.methods)||!capabilities.methods.includes(method))throw new BusinessError('UNSUPPORTED','imGroup ingress is not advertised');
      ports.check();dispatched=true;
      value=await this.rpc(target,method,params,undefined,deadlineAt);
    }
    catch(error) {
      if(error instanceof BusinessError && (error.outcome==='confirmed'||error.outcome==='not_started'&&error.code!=='PROTOCOL_ERROR'))throw error;
      // 查询失败只说明读取不可用，不能替代原附件写入的结果。
      if(action==='query'||!dispatched)throw error instanceof BusinessError?error:new BusinessError('SYNC_NOT_READY','imGroup operation transport is unavailable','not_started',true);
      throw new BusinessError('OUTCOME_UNKNOWN','imGroup operation outcome must be queried','unknown');
    }
    try {
    ports.check();const r=object(value);
    if(r.schemaVersion!==1||r.conversationId!==params.conversationId||action!=='prepare'&&r.operationId!==params.operationId)throw new BusinessError('PROTOCOL_ERROR','imGroup response identity mismatch');
    if(action!=='prepare'&&r.state==='ready') {
      if(typeof r.attachmentId!=='string'||!r.attachmentId.trim()||!Number.isSafeInteger(r.sizeBytes)||r.sizeBytes<=0||r.sizeBytes>10485760||typeof r.fileName!=='string'||!r.fileName.trim()||typeof r.mimeType!=='string'||!r.mimeType.trim())throw new BusinessError('PROTOCOL_ERROR','Invalid imGroup attachment');
      if(r.kind!==undefined&&(typeof r.kind!=='string'||!['image','text','file','folder'].includes(r.kind)))throw new BusinessError('PROTOCOL_ERROR','Invalid imGroup attachment kind');
      this.attachments.committed(scope,String(params.conversationId),[{id:r.attachmentId,kind:r.kind,name:r.fileName,mime:r.mimeType,size:r.sizeBytes}]);
    }
    return value;
    } catch(error) {
      if(action==='query')throw error;
      throw new BusinessError(error instanceof BusinessError?error.code:'PROTOCOL_ERROR','imGroup response cannot establish the write outcome','unknown');
    }
  }
  private async executeAttachment(req: CommandRequest, t: Target): Promise<CommandResult> {
    // Short-lived late-result receipts must not turn ordinary download usage into a lifetime quota.
    for (const [key, value] of this.attachmentResults) {
      if (value.completedAt && value.completedAt < Date.now() - 15 * 60 * 1000) this.attachmentResults.delete(key);
    }
    if (this.attachmentResults.size >= 1000) return { state: 'failed', code: 'BUSINESS_REJECTED' };
    const receipt: { scope: Scope; completedAt?: number; result?: CommandResult } = { scope: { ...req.scope } };
    this.attachmentResults.set(req.key, receipt);
    let ports:(AttachmentPorts & {hasEffects():boolean})|undefined;
    try {
      const p = req.params, conversationId = req.kind==='draft.stage'?'':String(p.conversationId);ports = this.attachmentPorts(t,conversationId||undefined,req.deadlineAt);
      // Only existing, authorized conversations may own an SDK upload.
      const rows = await this.sink?.rows(req.scope, 'native_outbox') ?? [];
      if (req.kind!=='draft.stage'&&!this.recipe.decode(rows, req.scope).conversations.some(c => c.conversationId === conversationId)) throw new BusinessError('SYNC_NOT_READY', 'Attachment conversation is not synchronized');
      ports.check();
      let result: unknown;
    if(req.kind==='draft.stage')result=await this.attachments.stage(req.scope,'',p.file as Blob,String(p.name),sha256Hex(new TextEncoder().encode(canonical([req.scope.tenantId,req.scope.userId,req.scope.runtimeId,req.scope.installationId,p.draftId,p.uploadId]))),ports,String(p.draftId));
    else if (req.kind === 'attachment.stage') result = await this.attachments.stage(req.scope, conversationId, p.file as Blob, String(p.name), req.key, ports);
      else if (req.kind === 'attachment.discard') result = await this.attachments.discard(req.scope, conversationId, String(p.attachmentId), ports);
      else result = await this.attachments.access(req.scope, conversationId, String(p.attachmentId), ports);
      return receipt.result = { state: 'succeeded', result };
    } catch (error) {
      if(this.scopedReadiness&&ports?.hasEffects())return receipt.result={state:'unknown'};
      if (error instanceof BusinessError && error.outcome !== 'unknown') return receipt.result = { state: 'failed', code: error.code,...(this.scopedReadiness?{failureEffect:'none' as const}:{}) };
      return receipt.result = { state: 'unknown' };
    } finally { receipt.completedAt = Date.now(); }
  }
  private normalize(req: CommandRequest, result: unknown): CommandResult {
    if(req.kind==='draft.commit'){if(this.closed)throw new BusinessError('FORBIDDEN','SDK is closed');this.target(req.scope);this.attachments.committed(req.scope, String(req.params.conversationId ?? ''), result);return {state:'succeeded',result};}
    const r = object(result), ref = { runtimeId: req.scope.runtimeId, conversationId: String(req.params.conversationId) };
    if(req.kind==='draft.discard'){if(r.ok!==true)throw new BusinessError('PROTOCOL_ERROR','Discard was not confirmed');return {state:'succeeded',result:{state:'discarded'}};}
    if(req.kind==='workspace.create')return {state:'succeeded',result:r};
    if (req.kind === 'conversation.create') {
      const conversation = object(r.conversation);
      if (conversation.id !== ref.conversationId) throw new BusinessError('PROTOCOL_ERROR', 'AG created a different conversation');
      const mappings=(Array.isArray(r.members)?r.members:[]).flatMap((m:any)=>{let c;try{c=typeof m.agentCard==='string'?JSON.parse(m.agentCard):m.agentCard;}catch{return [];}return typeof c?.wuyingSdkClientMemberKey==='string'&&typeof m.id==='string'?[{clientMemberKey:c.wuyingSdkClientMemberKey,memberId:m.id}]:[];});
      const coordinator=(Array.isArray(r.members)?r.members:[]).find((m:any)=>m.memberRole==='primary_receiver'||m.role==='primary_receiver'||m.role==='coordinator');
      return { state: 'succeeded', result: {...ref,...(req.params.mode==='group'&&(req.params.members as any[]??[]).some((m:any)=>m.clientMemberKey)?{memberMappings:mappings,mappingState:mappings.length===(req.params.members as any[]??[]).filter((m:any)=>m.clientMemberKey).length?'complete':'unknown',...(coordinator?{coordinatorMemberId:coordinator.id}:{})}:{})} };
    }
    if (req.kind === 'message.send') {
      if (typeof r.turnId !== 'string' || typeof r.messageId !== 'string') throw new BusinessError('PROTOCOL_ERROR', 'Missing accepted message identity');
      this.attachments.accepted(req.scope, ref.conversationId, req.params.attachmentIds as string[] ?? []);
      return { state: 'succeeded', result: { ...ref, turnId: r.turnId, messageId: r.conversationMessage?.id || r.messageId, clientMessageId: req.params.clientMessageId } };
    }
    if(req.kind==='turn.steer') { if(typeof r.turnId!=='string'||typeof r.messageId!=='string')throw new BusinessError('PROTOCOL_ERROR','Missing steer receipt');return {state:'succeeded',result:{...ref,state:'accepted',turnId:r.turnId,messageId:r.messageId}}; }
    if (req.kind === 'turn.cancel' || req.kind==='execution.cancel') return { state: 'succeeded', result: { state: r.cancelled === true ? 'cancelled' : 'requested' } };
    if (req.kind === 'member.add' || req.kind === 'member.update' || req.kind === 'member.remove') {
      if (r.id !== req.params.memberId) throw new BusinessError('PROTOCOL_ERROR', 'AG returned a different member');
      return { state: 'succeeded', result: { ...ref, memberId: r.id } };
    }
    return { state: 'succeeded', result: ref };
  }
  /**
   * 来源环境只负责展示。选中会话后，按当前账号可见的IM群查询真实controller；
   * 元数据扫描仅在显式解析时按需执行，不在侧栏分页或热点Ready中预扫全目录。
   */
  private async resolveSummaryRuntime(scope:Scope,conversationId:string):Promise<string|undefined> {
    const target=this.target(scope),client=this.messages,epoch=this.connectionEpoch;
    if(!client)throw new BusinessError('SYNC_NOT_READY','Message connection is not initialized');
    await client.waitForGroupDirectory();
    if(this.messages!==client||this.connectionEpoch!==epoch||this.targets.get(scope.runtimeId)!==target)throw new BusinessError('FORBIDDEN','Summary authorization changed');
    // 已完整核验过的同Scope精确群绑定可以复核自身，不能因全目录缓存过期反复空扫。
    // 这不是从局部known群推断唯一性：binding只由既有完整controller/CID核验成功后写入。
    const proofKey=canonical([scope,conversationId]),proof=this.bindings.get(proofKey);
    if(proof&&proof.controllerUserId===target.target){
      let batch,storedCurrent;
      try{batch=await client.getDirectoryGroups([proof.groupId]);storedCurrent=await client.isStoredGroupMembershipCurrent(proof.groupId,conversationId,proof.membershipGeneration);}catch(error){throw this.groupSyncError(error);}
      if(this.messages!==client||this.connectionEpoch!==epoch||this.targets.get(scope.runtimeId)!==target)throw new BusinessError('FORBIDDEN','Summary authorization changed');
      const local=client.getGroupSyncState(proof.groupId);
      // 等批读期间的撤权/换代必须胜过晚到的旧响应；不能删除并发建立的新proof。
      if(!storedCurrent||this.bindings.get(proofKey)!==proof||!local||local.state!=='ready'||local.membershipGeneration!==proof.membershipGeneration||local.controllerUserId!==target.target||local.conversationId!==conversationId||!client.isCurrentGroupMembership(proof.groupId,proof.membershipGeneration)){
        if(this.bindings.get(proofKey)===proof)this.bindings.delete(proofKey);
        this.conversationOwnerIndex?.resolver.invalidate();
        throw new BusinessError('SYNC_NOT_READY','Conversation binding changed during lookup');
      }
      const current=batch.groups.find(g=>g.groupId===proof.groupId&&g.conversationId===conversationId&&g.controllerUserId===target.target&&g.membershipGeneration===proof.membershipGeneration&&g.status==='ready');
      if(current)return this.directory.runtimeForController(current.controllerUserId??'');
      this.bindings.delete(proofKey);this.conversationOwnerIndex?.resolver.invalidate();
    }
    let index=this.conversationOwnerIndex;
    if(!index||index.client!==client||index.epoch!==epoch){
      index?.resolver.close();
      const resolver=new ConversationOwnerResolver({
        known:()=>client.listGroupSyncStates(),
        page:query=>client.listDirectoryPage(query),
        batch:ids=>client.getDirectoryGroups(ids),
        valid:()=>!this.closed&&this.messages===client&&this.connectionEpoch===epoch,
      });
      index={client,epoch,resolver};this.conversationOwnerIndex=index;
    }
    try {
      const group=await index.resolver.resolve(conversationId,target.target);
      if(this.messages!==client||this.connectionEpoch!==epoch||this.targets.get(scope.runtimeId)!==target)throw new BusinessError('FORBIDDEN','Summary authorization changed');
      // Runtime只从登录态目录反查；摘要environmentId、名称与当前显示环境均不授予归属。
      return this.directory.runtimeForController(group.controllerUserId??'');
    } catch(error) {
      if(this.closed||this.messages!==client||this.connectionEpoch!==epoch||this.targets.get(scope.runtimeId)!==target)throw new BusinessError('FORBIDDEN','Summary authorization changed');
      if(error instanceof BusinessError&&['NOT_FOUND','FORBIDDEN'].includes(error.code))return undefined;
      throw this.groupSyncError(error);
    }
  }
  async read(scope: Scope, kind: import('../../service/business/ports').ReadKind, params: Record<string, unknown>, _signal?: AbortSignal, deadlineAt?: number): Promise<unknown> {
    const target = this.target(scope);
    const summaryRead = kind === 'conversationSummary' || kind === 'sidebarGroups' || kind === 'sidebarRows';
    const rpc = async (method: string, params: Record<string, unknown>) => {
      try {
        const result = await this.rpc(target, method, params, undefined, deadlineAt);
        this.target(scope);
        return result;
      } catch (error) {
        if (error instanceof RelayError && error.code === 'PEER_OFFLINE') {
          // A confirmed target failure retires only this exact scoped connection,
          // just as the heartbeat does. Do not keep its cached catalog Ready until
          // the next heartbeat, or retire a replacement connection on a late reply.
          if (this.scopedReadiness && !this.closed && this.targets.get(scope.runtimeId) === target) {
            this.revokeProcessScope(scope);
            this.targets.delete(scope.runtimeId);
          }
          throw new BusinessError('RUNTIME_OFFLINE', 'Selected Runtime is offline', 'unknown', true);
        }
        // Read-only summary retries never infer the outcome of a write command.
        if (summaryRead && error instanceof RelayError) {
          if (error.code === 'ACCEPT_TIMEOUT' || error.code === 'RESPONSE_TIMEOUT')
            throw new BusinessError('TIMEOUT', 'Summary transport request timed out', 'unknown', true);
        }
        throw error;
      }
    };
    if(kind==='conversationSummary'){
      const result=object(await rpc('gateway.getSession',{conversationId:params.conversationId,projectionOnly:true})),conversation=object(result.conversation);
      if(conversation.id!==params.conversationId)throw new BusinessError('PROTOCOL_ERROR','Conversation summary identity mismatch');
      const owner=this.scopedReadiness?await this.resolveSummaryRuntime(scope,String(params.conversationId)):scope.runtimeId;
      this.target(scope);
      return summaryConversation(result.readProjection?.stale === true ? {...conversation,executionState:'unknown'} : conversation,scope.runtimeId,this.scopedReadiness?()=>owner:undefined);
    }
    if(kind==='sidebarGroups'||kind==='sidebarRows'){
      if(params.pin!=='pinned'){
        let methods=this.sidebarMethods.get(target);
        if(!methods){methods=rpc('initialize',{protocol:'agui'}).then(v=>{const c=object(v);if(!Array.isArray(c.methods)||c.methods.some((m:unknown)=>typeof m!=='string'))throw new BusinessError('PROTOCOL_ERROR','Invalid sidebar capabilities');return new Set<string>(c.methods);}).catch(error=>{this.sidebarMethods.delete(target);throw error;});this.sidebarMethods.set(target,methods);}
        if(!(await methods).has(kind==='sidebarGroups'?'gateway.listSidebarGroups':'gateway.listSidebarConversations'))throw new BusinessError('UNSUPPORTED','Sidebar index is not advertised');
      }
      return summarySidebar(scope,kind,params as unknown as import('../../../model/business').ConversationGroupQuery,rpc);
    }
    if(kind==='messageFiles')return rpc('gateway.readMessageFiles',params);
    if(kind==='storageContext') {
      // Probe the existing advertised contract only for this new feature. Older
      // Relay servers erase unknown-method details; do not misclassify arbitrary failures.
      const capability = object(await rpc('initialize', { protocol: 'agui' }));
      if (!Array.isArray(capability.methods)) throw new BusinessError('PROTOCOL_ERROR', 'Invalid Gateway capabilities');
      if (!capability.methods.includes('gateway.getConversationStorageContext')) throw new BusinessError('UNSUPPORTED', 'Storage context is not advertised');
      return rpc('gateway.getConversationStorageContext', params);
    }
    if(kind==='draft.list'||kind==='draft.preview') {
      const value=object(await rpc('gateway.listDraftAttachments',{draftId:params.draftId}));
      if(value.draftId!==params.draftId||!Array.isArray(value.items)||value.items.length>2048)throw new BusinessError('PROTOCOL_ERROR','Draft snapshot mismatch');
      if(kind==='draft.list')return value;
      if(!value.items.some((s:any)=>s.draftId===params.draftId&&s.attachment?.id===params.attachmentId))throw new BusinessError('NOT_FOUND','Attachment does not belong to draft');
      const preview=object(await rpc('gateway.getAttachment',{attachmentId:params.attachmentId}));if(new TextEncoder().encode(JSON.stringify(preview)).byteLength>15_000_000)throw new BusinessError('UNSUPPORTED','Preview exceeds display budget');return preview;
    }
    if(kind==='executions')return executionSnapshot(await rpc('gateway.getSession',{conversationId:params.conversationId,projectionOnly:true}),{runtimeId:scope.runtimeId,conversationId:String(params.conversationId)});
    if(kind==='members') {
      const r=object(await rpc('gateway.getSession',{conversationId:params.conversationId,projectionOnly:true})),c=object(r.conversation);
      if(c.id!==params.conversationId||c.conversationRole!=='group'||!Array.isArray(r.members))throw new BusinessError('UNSUPPORTED','Group roster is unavailable');
      const stale=r.readProjection?.stale===true;
      const members=r.members.filter((m:any)=>!m.removedAt&&m.status!=='removed').map((m:any)=>{const coordinator=m.role==='primary_receiver',catalog=(target.agents as any[]).filter(a=>a.id===m.agentId),agent=catalog.length===1?catalog[0]:undefined,editable=(m.adapterType||agent?.type||agent?.adapterType)==='acp'&&!m.subAgentId&&!agent?.subAgentId,yes={supported:true},no={supported:false,reasonCode:stale?'STALE_READ':coordinator?'COORDINATOR_IDENTITY':'PROFILE_OWNS_CONFIGURATION'};const card=typeof m.agentCard==='string'?object(JSON.parse(m.agentCard)):object(m.agentCard??{}),description=typeof card.description==='string'&&card.description?card.description:undefined;
        return {memberId:m.id,actor:{kind:'agent',runtimeId:scope.runtimeId,agentId:m.agentId},displayName:m.identityName||agent?.name||m.id,role:coordinator?'coordinator':'participant',status:['active','muted','suspended'].includes(m.status)?m.status:'active',...(m.model?{modelId:m.model}:{}),revision:String(m.updatedAt??0),...(!stale&&c.groupConfigRevision!==undefined?{writeVersion:String(c.groupConfigRevision)}:{}),configuration:{responsibility:description?{source:'group',text:description}:{source:coordinator?'none':editable?'none':'profile'},desired:{...(m.model?{modelId:m.model}:{}),responsibility:description?{mode:'override',text:description}:{mode:'inherit'}},application:'unknown'},capabilities:{editName:!stale&&editable&&!coordinator?yes:no,editModel:!stale&&(editable||coordinator)?yes:no,editResponsibility:!stale&&editable&&!coordinator?yes:no,remove:!stale&&!coordinator?yes:no}};
      });return {members,complete:!stale,...(!stale?{knownTotal:members.length}:{})};
    }
    if(kind==='modelCatalog')return rpc('gateway.listAgentModels',{agentId:params.agentId});
    if(kind==='workspaces')return rpc('gateway.listWorkspaces',params.parentRef?{parentRef:params.parentRef}:{});
    if(kind==='expertDirectory') return readExpertDirectory(rpc, scope.runtimeId, String(params.primaryAgentId));
    if(kind==='experts') {
      const all=await rpc('gateway.listDirectoryAgents',{});
      if(!Array.isArray(all))throw new BusinessError('PROTOCOL_ERROR','Invalid expert directory');
      const primary=all.find(a=>a.id===params.primaryAgentId); if(!primary)throw new BusinessError('NOT_FOUND','Primary not found');
      const profiles=all.filter(a=>typeof a.subAgentId==='string'&&a.subAgentId&&a.catalogId===primary.catalogId&&a.envType===primary.envType&&a.envId===primary.envId&&a.adapterType===primary.adapterType);
      if(profiles.length>128)throw new BusinessError('UNSUPPORTED','Expert directory exceeds scoped query budget');
      const resolution=object(await rpc('gateway.listDirectoryAgents',{profileResolution:{primaryAgentId:params.primaryAgentId,subAgentIds:[...new Set(profiles.map(a=>a.subAgentId))]}}));
      if(!Array.isArray(resolution.profiles)||resolution.primaryAgentId!==params.primaryAgentId)throw new BusinessError('PROTOCOL_ERROR','Invalid expert resolution');
      return resolution.profiles.map((p:any)=>{const matches=profiles.filter(a=>a.subAgentId===p.subAgentId&&a.id===p.agentId),a=matches.length===1?matches[0]:undefined;return {runtimeId:scope.runtimeId,agentId:typeof p.agentId==='string'?p.agentId:'',expertId:p.subAgentId,name:a?.name||p.subAgentId,primaryAgentId:params.primaryAgentId,status:p.status,capabilities:{privateChat:p.status==='available'?{supported:true}:{supported:false,reasonCode:'PROFILE_'+String(p.status).toUpperCase()},groupMember:p.status==='available'?{supported:true}:{supported:false,reasonCode:'PROFILE_'+String(p.status).toUpperCase()}}};});
    }
    if(!this.sink)throw new BusinessError('SYNC_NOT_READY','Replica unavailable');
    if(kind==='presentation'&&this.sink.presentationMessage){
      const conversationId=String(params.conversationId??''),messageId=String(params.messageId??'');
      const message=await this.sink.presentationMessage(scope,conversationId,messageId);this.target(scope);
      if(!message)throw new BusinessError('SYNC_NOT_READY','Message is not synchronized');
      const detail=object(await rpc('gateway.getTurnDetail',{groupConversationId:conversationId,messageId}));
      if(new TextEncoder().encode(JSON.stringify(detail)).byteLength>2_097_152)throw new BusinessError('UNSUPPORTED','Message detail exceeds display budget');
      return {message,detail,authoritative:true};
    }
    const rows=await this.sink.rows(scope,'native_outbox',typeof params.conversationId==='string'?params.conversationId:undefined);this.target(scope);const view=this.recipe.decode(rows,scope);
    const conversation=view.conversations.find(c=>c.conversationId===params.conversationId);
    if(!conversation)throw new BusinessError('SYNC_NOT_READY','Conversation is not synchronized');
    if(kind==='presentation') {
      const message=view.messages.find(m=>m.conversationId===params.conversationId&&m.messageId===params.messageId);
      if(!message)throw new BusinessError('SYNC_NOT_READY','Message is not synchronized');
      const detail=object(await rpc('gateway.getTurnDetail',{groupConversationId:params.conversationId,messageId:params.messageId}));
      if(new TextEncoder().encode(JSON.stringify(detail)).byteLength>2_097_152)throw new BusinessError('UNSUPPORTED','Message detail exceeds display budget');
      return {message,detail,authoritative:true};
    }
    if(kind==='composer') {
      const session=object(await rpc('gateway.getSession',{conversationId:params.conversationId}));
      const member=params.memberId ? (Array.isArray(session.members)?session.members:[]).find((m:any)=>m.id===params.memberId):undefined;
      if(params.memberId&&!member)throw new BusinessError('NOT_FOUND','Composer member not found');
      const coordinator=(Array.isArray(session.members)?session.members:[]).find((m:any)=>m.memberRole==='primary_receiver'||m.role==='primary_receiver'||m.role==='coordinator');
      const agentId=member?.agentId || coordinator?.agentId || object(session.conversation).agentId;
      if(typeof agentId!=='string'||!agentId)throw new BusinessError('SYNC_NOT_READY','Composer Agent unavailable');
      const models=object(await rpc('gateway.listAgentModels',{agentId}));
      const config=session.sessionConfig&&typeof session.sessionConfig==='object'?session.sessionConfig:{};
      const selected=member?.model || config.model;
      const choices=Array.isArray(models.models)?models.models:[];const matching=choices.filter((m:any)=>m.id===selected);const defaults=choices.filter((m:any)=>m.default===true);const currentModel=matching.length===1?matching[0]:defaults.length===1?defaults[0]:undefined;
      const options=Object.entries(config).filter(([id,v])=>['model','runtime.thinkingLevel','runtime.permissionPreset'].includes(id)&&typeof v==='string').map(([optionId,value])=>({optionId,name:optionId,type:'string',value,...(optionId==='runtime.thinkingLevel'&&Array.isArray(currentModel?.thinkingConfig?.options)?{options:currentModel.thinkingConfig.options.filter((o:any)=>typeof o.value==='string'&&typeof o.label==='string')}:{} )}));
      const unavailable={supported:false,reasonCode:'REMOTE_CAPABILITY_NOT_EXPOSED'};
      let draftAttachments:import('../../../model/business').Capability=unavailable;
      try { const draft=object(await rpc('gateway.listDraftAttachments',{draftId:'sdk-capability-probe-'+uuid()})); if(!Array.isArray(draft.items)||typeof draft.remoteUploadSupported!=='boolean')throw new BusinessError('PROTOCOL_ERROR','Invalid draft capability snapshot'); draftAttachments=draft.remoteUploadSupported?{supported:true}:{supported:false,reasonCode:'REMOTE_UPLOAD_NOT_CONFIGURED'}; } catch(error) { if(!(error instanceof BusinessError)||error.code!=='UNSUPPORTED')throw error; }
      return {runtimeId:scope.runtimeId,conversationId:params.conversationId,agentId,...(params.memberId?{memberId:params.memberId}:{}),capabilities:{send:conversation.capabilities.send,thinking:models.features?.thinking===true&&currentModel?.thinkingConfig?.supported===true?{supported:true}:unavailable,steer:models.features?.steer===true?{supported:true}:unavailable,skills:unavailable,tools:unavailable,knowledge:unavailable,draftAttachments,voice:unavailable,hostPlugins:unavailable},configOptions:options,attachments:{maxFileBytes:'10485760',coverage:{state:'partial',reasonCode:'RECIPIENT_LIMITS_NOT_DECLARED'}},revision:conversation.revision};
    }
    throw new BusinessError('UNSUPPORTED','Read capability unavailable');
  }
  private async interactionRows(scope: Scope): Promise<ReplicaRow[]> {
    if (!this.sink) throw new BusinessError('SYNC_NOT_READY','Interaction snapshot unavailable');
    const rows = (await Promise.all(['native_outbox','agent_catalog','runtime_agent_catalog'].map(table => this.sink!.rows(scope,table)))).flat();
    this.target(scope);
    const keys = new Set(rows.map(r=>r.key));
    rows.push(...['native_outbox','interaction_details'].flatMap(table=>this.sink!.previewRows?.(scope,table)??[]).filter(r=>!keys.has(r.key)));
    return rows;
  }
  private async recoverInteractions(req: CommandRequest, target: ReturnType<ProductionIntegration['target']>): Promise<CommandResult> {
    if (!this.sink?.preview) return { state: 'failed', code: 'UNSUPPORTED' };
    const rows = (await Promise.all(['native_outbox', 'agent_catalog', 'runtime_agent_catalog'].map(table => this.sink!.rows(req.scope, table)))).flat(); this.target(req.scope);
    const root = String(req.params.conversationId);
    const facts = rows.filter(r => r.table === 'native_outbox' && r.data.Source === 'store').flatMap(row => { try { return [{ row, p: JSON.parse(String(row.data.Payload)) }]; } catch { return []; } });
    const pending = facts.filter(e => e.row.data.DataType === 'permission' && e.p.op !== 'delete' && e.p.lifecycle_status === 'pending' && (e.p.root_conversation_id ?? e.row.data.RootConversationID ?? e.p.conversation_id) === root);
    const owners = [...new Set(pending.map(e => String(e.p.conversation_id)))];
    if (owners.length > 32) return { state: 'failed', code: 'UNSUPPORTED' };
    const previews: ReplicaRow[] = [];
    for (const owner of owners) {
      const response = await this.rpc(target, 'gateway.listPendingInteractions', { conversationId: owner }, req.key + ':' + owners.indexOf(owner), req.deadlineAt);
      this.target(req.scope);
      if (!Array.isArray(response) || response.length > 512) throw new BusinessError('PROTOCOL_ERROR', 'Invalid pending interaction recovery');
      for (const value of response) {
        const d = object(value), id = typeof d.id === 'string' ? d.id : '', kind = d.interactionType === 'question' ? 'question' : d.interactionType === 'approval' ? 'permission' : undefined;
        const match = pending.filter(e => e.p.conversation_id === owner && kind && typeof e.p.permission_id === 'string' && equivalent(e.p.permission_id, id, kind) && e.p.kind === kind && (!d.turnId || d.turnId === e.p.turn_id));
        if (!id || !kind || match.length !== 1 || d.conversationId !== owner || !match[0].p.turn_id || d.turnId && d.turnId !== match[0].p.turn_id) continue;
        const permission = match[0].p, turnId = String(permission.turn_id);
        const agents = new Set(facts.filter(e => e.row.data.DataType === 'turn' && e.p.op !== 'delete' && e.p.conversation_id === owner && e.p.turn_id === turnId).map(e => e.p.agent_id).filter((id): id is string => typeof id === 'string' && !!id));
        if (agents.size !== 1) continue;
        const props = { ...d, ...(typeof d.metadata === 'string' ? object(JSON.parse(d.metadata)) : d.metadata && typeof d.metadata === 'object' ? d.metadata as object : {}) };
        const data = { rootConversationId: root, ownerConversationId: owner, turnId, agentId: [...agents][0], requestId: id, kind, props, expiresAt: d.expiresAtMs };
        if (new TextEncoder().encode(JSON.stringify(data)).byteLength > 262144) continue;
        previews.push({ table: 'interaction_details', key: 'interaction-detail:' + JSON.stringify([root, owner, turnId, id]), version: String(Date.now()), data });
      }
    }
    this.target(req.scope); this.sink.preview(req.scope, previews);
    return { state: 'succeeded', result: { runtimeId: req.scope.runtimeId, conversationId: root, recovered: previews.length } };
  }
  private async execute(req: CommandRequest): Promise<CommandResult> {
    const t = this.target(req.scope); let p = req.params;
    const admissionId=req.kind==='conversation.create'?undefined:typeof p.conversationId==='string'?p.conversationId:undefined;
    const option=p.config&&typeof p.config==='object'?p.config as Record<string,unknown>:{};
    const needsModels=(req.kind==='conversation.create'&&Array.isArray(p.members)&&p.members.some((m:any)=>m.modelId!==undefined))||(['conversation.create','conversation.configure'].includes(req.kind)&&(option.modelId!==undefined||option.thinkingLevel!==undefined))||req.kind==='member.update'&&p.modelId!==undefined||req.kind==='member.add'&&p.modelId!==undefined||req.kind==='conversation.setOption'&&['model','runtime.thinkingLevel'].includes(String(p.optionId));
    const needsCatalog=needsModels||req.kind==='member.add';
    try{this.admit(req.scope,admissionId,needsCatalog,needsModels);}catch(error){return {state:'failed',code:error instanceof BusinessError?error.code:'SYNC_NOT_READY',failureEffect:'none'};}
    if (req.kind === 'interaction.refresh') return this.recoverInteractions(req, t);
    if(req.kind==='message.send'&&Array.isArray(p.inputParts)){
      const parts=p.inputParts as import('../../../model/business').InputPart[];
      const mentions=parts.filter(i=>i.kind==='memberMention').map(i=>({memberId:i.memberId}));
      const attachments=parts.filter(i=>i.kind==='attachment').map(i=>i.attachmentId);
      if(p.attachmentIds!==undefined&&canonical(p.attachmentIds)!==canonical(attachments))return {state:'failed',code:'INVALID_ARGUMENT'};
      req={...req,params:{...p,...(mentions.length?{mentions}:{}),...(!mentions.length?{text:String(p.text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')}:{}),attachmentIds:attachments}};p=req.params;
    }

    if (req.kind === 'attachment.stage' || req.kind === 'attachment.discard' || req.kind === 'attachment.access' || req.kind==='draft.stage') return this.executeAttachment(req, t);
    // These guards run before any business write RPC; only they certify no effects.
    if (['conversation.pin', 'conversation.archive', 'member.add', 'member.update', 'member.remove'].includes(req.kind) || req.kind === 'message.send' && p.mentions !== undefined) {
      if (!this.sink) return { state: 'failed', code: 'SYNC_NOT_READY', failureEffect: 'none' };
      const rows = (await Promise.all(['native_outbox', 'agent_catalog', 'runtime_agent_catalog'].map(table => this.sink!.rows(req.scope, table)))).flat(); this.target(req.scope);
      const view = this.recipe.decode(rows, req.scope), conv = view.conversations.find(c => c.conversationId === p.conversationId);
      if (!conv && (req.kind === 'conversation.pin' || req.kind === 'message.send' || p.responsibility !== undefined)) return { state: 'failed', code: 'SYNC_NOT_READY', failureEffect: 'none' };
      if (req.kind === 'conversation.pin' && !conv?.header?.actions.pin.supported || req.kind === 'conversation.archive' && conv?.header?.actions.archive.supported === false) return { state: 'failed', code: 'UNSUPPORTED', failureEffect: 'none' };
      if (req.kind === 'member.add') {
        const candidate = view.memberCandidates.find(c => c.agentId === p.agentId);
        const existing = view.members.filter(m => m.conversationId === p.conversationId && m.actor.kind === 'agent' && m.actor.agentId === p.agentId && m.status !== 'removed');
        if (existing.some(m => m.role === 'coordinator') || candidate && !candidate.multipleIdentities.supported && existing.length) return { state: 'failed', code: 'CONFLICT', failureEffect: 'none' };
        if (candidate && !candidate.add.supported) return { state: 'failed', code: 'UNSUPPORTED', failureEffect: 'none' };
      }
      if (req.kind === 'member.update' || req.kind === 'member.remove') {
        const member = view.members.find(m => m.conversationId === p.conversationId && m.memberId === p.memberId);
        if (!member && p.responsibility !== undefined) return { state: 'failed', code: 'SYNC_NOT_READY', failureEffect: 'none' };
        const fields = req.kind === 'member.remove' ? ['remove'] : [p.displayName !== undefined ? 'editName' : '', p.modelId !== undefined ? 'editModel' : '', p.responsibility !== undefined ? 'editResponsibility' : ''].filter(Boolean);
        if (fields.some(field => member?.capabilities?.[field as 'editName' | 'editModel' | 'editResponsibility' | 'remove']?.supported === false)) return { state: 'failed', code: 'UNSUPPORTED', failureEffect: 'none' };
        if (p.responsibility !== undefined && !member?.capabilities?.editResponsibility.supported) return { state: 'failed', code: 'SYNC_NOT_READY', failureEffect: 'none' };
      }
      if (req.kind === 'message.send') {
        if (conv?.mode !== 'group' || !Array.isArray(p.mentions) || p.targetMemberId !== undefined) return { state: 'failed', code: 'INVALID_ARGUMENT', failureEffect: 'none' };
        const ids = [...new Set((p.mentions as { memberId: string }[]).map(m => m.memberId))];
        if (ids.some(id => !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id) || !view.members.some(m => m.conversationId === p.conversationId && m.memberId === id && m.status === 'active'))) return { state: 'failed', code: 'CONFLICT', failureEffect: 'none' };
        const escape=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
        const escaped = escape(String(p.text));
        // Copy request fields: operation hashing continues to bind the public input.
        req = { ...req, params: { ...p, text: Array.isArray(p.inputParts)?(p.inputParts as import('../../../model/business').InputPart[]).map(i=>i.kind==='text'?escape(i.text):i.kind==='memberMention'?`<member-mention member-id="${i.memberId}"/>`:'').join(''):ids.map(id => `<member-mention member-id="${id}"/>`).join(' ') + ' ' + escaped } };
      }
    }
    p = req.params;
    let method: string, params: Record<string, unknown>,attachmentEffects=false;
    switch (req.kind) {
      case 'draft.commit': method='gateway.commitDraftAttachments';params={draftId:p.draftId,conversationId:p.conversationId,attachmentIds:p.attachmentIds};break;
      case 'draft.discard':method='gateway.discardDraftAttachments';params={draftId:p.draftId,attachmentIds:p.attachmentIds};break;
      case 'workspace.create': method='gateway.createWorkspace';params={name:p.name};break;
      case 'conversation.create':
        {
          const config = p.config as Record<string, unknown> | undefined;
          const initialConfig = config ? [
            ...(config.modelId === undefined ? [] : [{ optionId: 'model', value: config.modelId }]),
            ...(config.permissionPreset === undefined ? [] : [{ optionId: 'runtime.permissionPreset', value: config.permissionPreset }]),
            ...(config.thinkingLevel === undefined ? [] : [{ optionId: 'runtime.thinkingLevel', value: config.thinkingLevel }]),
          ] : [];
          method = 'gateway.newSession';
          if (p.mode === 'single') params = { schemaVersion: 1, conversationId: p.conversationId, title: p.name, ...(p.workspaceId?{workspaceSelection:{workspaceRef:p.workspaceId}}:{}), conversationMode: 'single', agentId: p.agentId, ...(p.subAgentId?{subAgentId:p.subAgentId}:{}),
            ...(config?.modelId ? { model: config.modelId } : {}), ...(initialConfig.length ? { config: initialConfig } : {}) };
          else if (p.mode === 'group') {
            const members = (p.members as { agentId: string; displayName?: string; modelId?:string;responsibility?:{mode:string;text?:string};clientMemberKey?:string }[]).map(member => ({ agentId: member.agentId, ...(member.displayName ? { identityName: member.displayName } : {}),...(member.modelId?{model:member.modelId}:{}),agentCard:{...(member.responsibility?{description:member.responsibility.mode==='override'?member.responsibility.text:''}:{}),...(member.clientMemberKey?{wuyingSdkClientMemberKey:member.clientMemberKey}:{})} }));
            let coordinatorAgentId = p.coordinatorAgentId as string | undefined;
            if (!members.length || config?.modelId) {
              if(!coordinatorAgentId){const primary=(t.agents as any[]).filter(a=>a.routing?.role==='primary'&&a.routing?.mode==='direct'&&a.routing?.primaryAgentId===a.id&&a.enabled===true&&a.available===true);if(primary.length===1)coordinatorAgentId=primary[0].id;}
              if (!coordinatorAgentId) return { state: 'failed', code: 'UNSUPPORTED' };
              const member = members.find(m => m.agentId === coordinatorAgentId);
              if (member) Object.assign(member, { ...(config?.modelId?{model:config.modelId}:{}), memberRole: 'primary_receiver' });
              else members.push({ agentId: coordinatorAgentId, agentCard:{}, ...(config?.modelId?{model:config.modelId}:{}), memberRole: 'primary_receiver' } as typeof members[number]);
            }
            params = { schemaVersion: 1, conversationId: p.conversationId, title: p.name, ...(p.workspaceId?{workspaceSelection:{workspaceRef:p.workspaceId}}:{}), conversationMode: 'group',
              group: { ...(coordinatorAgentId ? { coordinatorAgentId } : {}), members }, ...(initialConfig.length ? { config: initialConfig } : {}) };
          }
          else return { state: 'failed', code: 'INVALID_ARGUMENT' };
          break;
        }
      case 'message.send':
        method = 'gateway.sendMessage'; params = { conversationId: p.conversationId, prompt: p.text, idempotencyKey: p.clientMessageId, clientUserMessageId: p.clientMessageId,
          ...(p.targetMemberId ? { agentTarget: { schemaVersion: 1, memberId: p.targetMemberId } } : {}) };
        if ((p.attachmentIds as string[] | undefined)?.length) {
          const ports=this.attachmentPorts(t,String(p.conversationId),req.deadlineAt);
          try { Object.assign(params, await this.attachments.prepare(req.scope, String(p.conversationId), p.attachmentIds as string[], String(p.text),ports)); }
          catch (error) { return this.scopedReadiness&&ports.hasEffects()?{state:'unknown'}:{ state: 'failed', code: error instanceof BusinessError ? error.code : 'BUSINESS_REJECTED',...(this.scopedReadiness?{failureEffect:'none' as const}:{}) }; }
          attachmentEffects=this.scopedReadiness&&ports.hasEffects();
        }
        break;
      case 'conversation.pin': method = 'gateway.updateSession'; params = { conversationId: p.conversationId, pinned: p.pinned }; break;
      case 'conversation.rename': method = 'gateway.updateSession'; params = { conversationId: p.conversationId, title: p.name, titleSource: 'manual' }; break;
      case 'conversation.archive': method = 'gateway.updateSession'; params = { conversationId: p.conversationId, extraPatch: { archived: true } }; break;
      case 'conversation.unarchive': method = 'gateway.updateSession'; params = { conversationId: p.conversationId, extraPatch: { archived: false } }; break;
      case 'conversation.configure': method = 'gateway.updateConversationConfig'; params = { conversationId: p.conversationId, expectedVersion: p.expectedVersion, ...(p.config as Record<string, unknown>) }; break;
      case 'conversation.setOption': method = 'gateway.setConfigOption'; params = { conversationId: p.conversationId, optionId: p.optionId, value: p.value }; break;
      case 'member.add': method = 'gateway.addConversationMember'; params = { conversationId: p.conversationId, memberId: p.memberId, agentId: p.agentId,
        ...(p.displayName ? { identityName: p.displayName } : {}), ...(p.modelId ? { model: p.modelId } : {}),...(p.responsibility?{agentCard:{description:(p.responsibility as {mode:string;text?:string}).mode==='inherit'?'':(p.responsibility as {text:string}).text}}:{}) }; break;
      case 'member.update': method = 'gateway.updateConversationMember'; params = { conversationId: p.conversationId, memberId: p.memberId, expectedVersion: p.expectedVersion,
        ...(p.displayName !== undefined ? { identityName: p.displayName } : {}), ...(p.modelId !== undefined ? { model: p.modelId } : {}),
        ...(p.responsibility !== undefined ? { agentCard: { description: (p.responsibility as { mode: string; text?: string }).mode === 'inherit' ? '' : (p.responsibility as { text: string }).text } } : {}) }; break;
      case 'member.remove': method = 'gateway.removeConversationMember'; params = { conversationId: p.conversationId, memberId: p.memberId, expectedVersion: p.expectedVersion }; break;
      case 'turn.steer': method='gateway.steerTurn';params={conversationId:p.conversationId,turnId:p.turnId,prompt:p.text,messageId:req.key};break;
      case 'execution.cancel': {
        const current=executionSnapshot(await this.rpc(t,'gateway.getSession',{conversationId:p.conversationId,projectionOnly:true},undefined,req.deadlineAt),{runtimeId:req.scope.runtimeId,conversationId:String(p.conversationId)});this.target(req.scope);const execution=current.executions.find(e=>e.executionId===p.executionId);
        if(!execution||!execution.cancel.supported||execution.revision!==p.expectedVersion)return {state:'failed',code:'CONFLICT'};
        method='gateway.cancelConversationTurn';params={conversationId:execution.ownerConversationId,turnId:execution.turnId};break;
      }
      case 'turn.cancel': method = 'gateway.cancelConversationTurn'; params = { conversationId: p.conversationId, turnId: p.turnId }; break;
      case 'interaction.permission':
      case 'interaction.question':
        {
          if (!this.sink) return { state: 'failed', code: 'SYNC_NOT_READY' };
          const rows = await this.interactionRows(req.scope);
          return this.interactions.execute(req, rows, (method, params, key) => { this.target(req.scope);this.admit(req.scope,admissionId,needsCatalog,needsModels); return this.rpc(t, method, params, key, req.deadlineAt); });
        }
      default: return { state: 'failed', code: 'UNSUPPORTED' };
    }
    try{this.admit(req.scope,admissionId,needsCatalog,needsModels);}catch(error){return attachmentEffects?{state:'unknown'}:{state:'failed',code:error instanceof BusinessError?error.code:'SYNC_NOT_READY',failureEffect:'none'};}
    if (this.requests.size >= 1000) return attachmentEffects?{state:'unknown'}:{ state: 'failed', code: 'UNSUPPORTED' };
    // Keep only correlation metadata, never the prompt/attachment body, for late result lookup.
    this.requests.set(req.key, { ...req, lateOwner:this.messages?{client:this.messages,target:t}:undefined, params: { conversationId: p.conversationId, clientMessageId: p.clientMessageId, memberId: p.memberId, mode:p.mode, members:Array.isArray(p.members)?p.members.map((m:any)=>({clientMemberKey:m.clientMemberKey})):undefined, attachmentIds: p.attachmentIds, hasAttachments:Array.isArray(p.attachmentIds)&&p.attachmentIds.length>0 } });
    try { const result = this.normalize(req, await this.rpc(t, method, params, req.key, req.deadlineAt)); this.requests.delete(req.key); return result; }
    catch (error) { const e = error as { code?: string; acceptance?: string; execution?: string }; this.logDiagnostic('warn','mindcenter.command ' + JSON.stringify({ traceId: req.traceId, code: typeof e.code === 'string' && /^[A-Z_]{1,64}$/.test(e.code) ? e.code : 'REQUEST_FAILED', acceptance: e.acceptance, execution: e.execution })); if (error instanceof BusinessError && (error.outcome === 'confirmed' || error.outcome === 'not_started' && error.code === 'SYNC_NOT_READY' && error.retryable) && !attachmentEffects) { this.requests.delete(req.key); return { state: 'failed', code: error.code, ...(error.outcome === 'not_started' ? {failureEffect:'none' as const} : {}), ...(error.retryable ? {retryable:true} : {}) }; } return { state: 'unknown' }; }
  }
  private unacceptedState(state: RequestState, key: string): BusinessError | undefined {
    // unknown_or_expired 不证明未执行；只接纳同一请求的服务端明确事实。
    if(state.requestId===key && state.lookup==='found' && state.acceptance==='not_accepted' && state.execution==='not_started' && state.result===null)
      return new BusinessError('SYNC_NOT_READY','Relay confirms that the operation was not admitted','not_started',true);
  }
  private async query(scope: Scope, key: string, recovery?: { kind: string; params: Record<string, unknown> }): Promise<CommandResult> {
    const currentTarget=this.target(scope),pending=this.requests.get(key);
    if(pending?.lateResult){
      if(canonical(pending.scope)!==canonical(scope))throw new BusinessError('FORBIDDEN','Operation scope mismatch');
      if(!pending.lateOwner||pending.lateOwner.client!==this.messages||pending.lateOwner.target!==currentTarget)return {state:'unknown'};
      this.requests.delete(key);return pending.lateResult;
    }
    const interaction = this.interactions.lookup(scope, key, 'read_only');
    if (interaction && this.messages) {
      const state = await this.messages.relayGetRequest(interaction.requestKey);
      this.target(scope);
      const rejected=this.unacceptedState(state,interaction.requestKey);
      if(rejected)return this.interactions.fail(scope,key,rejected,'read_only');
      if (state.lookup !== 'found' || !state.result) return { state: 'unknown' };
      try { return this.interactions.finish(scope, key, this.decodeRPC(state.result, interaction.requestKey), 'read_only'); }
      catch (error) { return this.interactions.fail(scope, key, error, 'read_only'); }
    }
    if (recovery?.kind === 'interaction.question' && this.messages) {
      const p = recovery.params;
      if (!['conversationId','interactionId','ownerConversationId','turnId','agentId','nativeId','expectedVersion'].every(k=>typeof p[k]==='string' && (p[k] as string).length>0)) return {state:'unknown'};
      const state = await this.messages.relayGetRequest(key);
      this.target(scope);
      const rejected=this.unacceptedState(state,key);
      if(rejected)return {state:'failed',code:rejected.code,failureEffect:'none',retryable:rejected.retryable};
      if (state.lookup !== 'found' || !state.result) return {state:'unknown'};
      try {
        const value = this.decodeRPC(state.result,key) as {interactionId?:unknown};
        if (value?.interactionId !== p.nativeId) return {state:'unknown'};
        return {state:'succeeded',result:interactionResult(String(p.interactionId),value,'question')};
      } catch (e) {
        if (e instanceof BusinessError && e.outcome === 'confirmed' && ['INVALID_ARGUMENT','UNSUPPORTED','FORBIDDEN','UNAUTHENTICATED','NOT_FOUND','CONFLICT'].includes(e.code)) return {state:'failed',code:e.code,failureEffect:'none'};
        return {state:'unknown'};
      }
    }
    const attachment = this.attachmentResults.get(key);
    if (attachment) {
      if (canonical(attachment.scope) !== canonical(scope)) throw new BusinessError('FORBIDDEN', 'Attachment operation scope mismatch');
      return attachment.result ?? { state: 'unknown' };
    }
    const req = this.requests.get(key) ?? (recovery && ['member.add','member.update','member.remove','conversation.rename','conversation.pin','conversation.create','message.send','turn.steer'].includes(recovery.kind) ? { key, traceId: key, scope, kind: recovery.kind as CommandRequest['kind'], params: recovery.params } : undefined);
    if (req && canonical(req.scope) !== canonical(scope)) throw new BusinessError('FORBIDDEN', 'Operation scope mismatch');
    if (!req || !this.messages) return { state: 'unknown' }; // AG durable operation lookup remains pending; never replay writes.
    const state = await this.messages.relayGetRequest(key);
    this.target(scope);
    const rejected=this.unacceptedState(state,key),mayHaveAttachmentEffects=this.scopedReadiness&&req.kind==='message.send'&&(req.params.hasAttachments!==false||Array.isArray(req.params.attachmentIds)&&req.params.attachmentIds.length>0);
    if(rejected&&!mayHaveAttachmentEffects){this.requests.delete(key);return {state:'failed',code:rejected.code,failureEffect:'none',retryable:rejected.retryable};}
    if (state.lookup !== 'found' || !state.result) return { state: 'unknown' };
    try { const result = this.normalize(req, this.decodeRPC(state.result, key)); this.requests.delete(key); return result; }
    catch (e) { const mayHaveAttachmentEffects=this.scopedReadiness&&req.kind==='message.send'&&(req.params.hasAttachments!==false||Array.isArray(req.params.attachmentIds)&&req.params.attachmentIds.length>0); if (e instanceof BusinessError && e.outcome === 'confirmed'&&!mayHaveAttachmentEffects) { this.requests.delete(key); return { state: 'failed', code: e.code }; } return { state: 'unknown' }; }
  }
  async close() { this.closed = true;this.historyReader?.reader.close();this.historyReader=undefined;this.presenceLife?.abort();clearInterval(this.presenceTimer);this.conversationOwnerIndex?.resolver.close();this.conversationOwnerIndex=undefined;this.processChunks.clear();this.processStreams.clear(); this.wakeTargetWaiters(); clearInterval(this.heartbeat); clearInterval(this.catalogRefresh); clearTimeout(this.resumeTimer); this.attachments.close(); this.attachmentResults.clear(); this.interactions.close(); this.sink = undefined; this.authentication.close(); this.directory.close(); this.connectionEpoch++; await this.messages?.close(); this.targets.clear(); this.selectedRuntimes.clear(); this.catalogTasks.clear(); this.requests.clear(); }
}
