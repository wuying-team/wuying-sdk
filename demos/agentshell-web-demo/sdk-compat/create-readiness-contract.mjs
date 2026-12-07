/** A successful SDK create receipt can precede its asynchronous IM outbox group.
 * Wait inside the existing SDK synchronization owner, without another binding or
 * receipt database. The local proof exists only on this confirmed command stack. */
const createdBarrier = String.raw`
  private async joinCreatedConversation(task: Promise<GroupSyncState>, ctx: import('../../../model/business').Context, restart?: (remaining:import('../../../model/business').Context)=>Promise<GroupSyncState>): Promise<GroupSyncState> {
    const shared=(task as CreatedConversationWait).createdWait;
    if(!shared)return task;
    if(shared.life.closed){
      // The previous last waiter can leave while an uncancellable directory
      // call still owns the permit. A new caller must neither inherit that
      // cancellation nor open a concurrent writer. Recheck only after settle.
      const timeout=Math.min(5000,ctx.timeout??5000),deadline=Date.now()+timeout,life=new Lifetime();
      try{await wait(task.then(()=>{},()=>{}),{...ctx,timeout},life);}
      finally{life.close();}
      const remaining=deadline-Date.now();
      if(remaining<=0||ctx.signal?.aborted)throw new BusinessError(ctx.signal?.aborted?'CANCELLED':'SYNC_NOT_READY','Conversation activation wait ended');
      if(!restart)throw new BusinessError('SYNC_NOT_READY','Conversation activation must be checked again');
      return restart({...ctx,timeout:remaining});
    }
    const timeout=Math.min(ctx.timeout??5000,shared.deadline-Date.now());
    if(timeout<=0)throw new BusinessError('SYNC_NOT_READY','Created conversation wait budget expired');
    const waiter=Symbol('created conversation waiter'),life=new Lifetime();shared.waiters.add(waiter);
    try{return await wait(task,{...ctx,timeout},life);}
    finally{shared.waiters.delete(waiter);if(!shared.waiters.size)shared.life.close();life.close();}
  }
  private async waitCreatedConversation(scope: Scope, receipt: import('../../../model/business').ConversationRef, ctx: import('../../../model/business').Context): Promise<GroupSyncState> {
    const target=this.target(scope),client=this.messages,epoch=this.connectionEpoch;
    if(!client)throw new BusinessError('SYNC_NOT_READY','Message connection is not initialized');
    if(receipt.runtimeId!==scope.runtimeId||typeof receipt.conversationId!=='string'||!receipt.conversationId)throw new BusinessError('PROTOCOL_ERROR','Confirmed create receipt scope mismatch');
    const timeout=Math.min(5000,ctx.timeout??5000),deadline=Date.now()+timeout;
    if(!Number.isFinite(timeout)||timeout<=0)throw new BusinessError('SYNC_NOT_READY','Created conversation wait budget expired');
    if(ctx.signal?.aborted)throw new BusinessError('CANCELLED','Created conversation wait was cancelled');
    let pending=this.groupSyncTasks.get(target);
    if(!pending||pending.client!==client){pending={client,tasks:new Map()};this.groupSyncTasks.set(target,pending);}
    const key=receipt.conversationId,tasks=pending.tasks;
    let task=tasks.get(key);
    if(task&&!(task as CreatedConversationWait).createdWait){
      // An ordinary activation may already be checking this exact CID. Its
      // permit settles before a confirmed-create retry can start.
      const life=new Lifetime();
      try{return await wait(task,{...ctx,timeout},life);}
      catch(error){if(!(error instanceof BusinessError)||error.code!=='NOT_FOUND')throw error;}
      finally{life.close();}
      const remaining=deadline-Date.now();
      if(remaining<=0||ctx.signal?.aborted)throw new BusinessError('SYNC_NOT_READY','Created conversation wait budget expired');
      return this.waitCreatedConversation(scope,receipt,{...ctx,timeout:remaining});
    }
    if(!task){
      if(tasks.size>=128)throw new BusinessError('SYNC_NOT_READY','Conversation activation queue is full');
      const life=new Lifetime();let pages=0;
      const timer=setTimeout(()=>life.close(),timeout);
      const check=(page=false)=>{
        if(this.closed||this.messages!==client||this.connectionEpoch!==epoch||this.target(scope)!==target)throw new BusinessError('FORBIDDEN','Created conversation authorization changed');
        if(life.closed||Date.now()>=deadline)throw new BusinessError(Date.now()>=deadline?'SYNC_NOT_READY':'CANCELLED','Created conversation synchronization wait ended');
        if(page&&++pages>20)throw new BusinessError('SYNC_NOT_READY','Created conversation directory page budget exceeded');
      };
      const run=async()=>{
        for(let attempt=0;attempt<8;attempt++){
          check();
          try{return await this.syncConversationGroup(scope,receipt.conversationId,check);}
          catch(error){if(!(error instanceof CreatedConversationPending))throw error;}
          check();
          if(attempt===7)break;
          await wait(new Promise<void>(resolve=>{const next=setTimeout(done,Math.min(250,Math.max(1,deadline-Date.now())));function done(){clearTimeout(next);life.controller.signal.removeEventListener('abort',done);resolve();}life.controller.signal.addEventListener('abort',done,{once:true});}),{signal:life.controller.signal,timeout:Math.max(1,deadline-Date.now())},life);
        }
        throw new BusinessError('SYNC_NOT_READY','Created conversation is not synchronized yet');
      };
      task=run().finally(()=>{
        clearTimeout(timer);life.close();
        if(tasks.get(key)===task)tasks.delete(key);
      });
      (task as CreatedConversationWait).createdWait={life,deadline,waiters:new Set()};
      tasks.set(key,task);
      // Return promptly on cancellation/timeout, but retain the task's permit
      // until the actual outstanding directory/sync call has settled.
      void task.catch(()=>{});
    }
    return this.joinCreatedConversation(task,ctx,remaining=>this.waitCreatedConversation(scope,receipt,remaining));
  }
`;

const postCreate = String.raw`    const value=await this.operations.run({ ...c, timeout: Math.max(0, deadline - Date.now()) }, scope, kind, params, decode, mutation, correlation);
    if(kind==='conversation.create'&&this.integration.groupSync?.created){
      const receipt=value&&typeof value==='object'?value as Record<string,unknown>:undefined;
      const remaining=deadline-Date.now();
      if(receipt?.runtimeId===runtimeId&&typeof receipt.conversationId==='string'&&(params.conversationId===undefined||receipt.conversationId===params.conversationId)&&remaining>0&&!c.signal?.aborted){
        const life=new AbortController(),abort=()=>life.abort(),timeout=Math.min(5000,remaining),timer=setTimeout(abort,timeout);
        c.signal?.addEventListener('abort',abort,{once:true});this.life.controller.signal.addEventListener('abort',abort,{once:true});
        try{
          await wait(this.integration.groupSync.created(scope,{runtimeId,conversationId:receipt.conversationId},{...c,signal:life.signal,timeout}),{signal:life.signal,timeout},this.life);
        }catch(error){
          // Creation is already committed; ordinary readiness failure never
          // rewrites its receipt. Authorization retirement still wins.
          const code=error&&typeof error==='object'?(error as {code?:unknown}).code:undefined;
          if(code==='FORBIDDEN'||code==='UNAUTHENTICATED'||code==='CLIENT_CLOSED')throw new BusinessError(code,'Created conversation authorization retired after confirmation','unknown');
        }
        finally{clearTimeout(timer);c.signal?.removeEventListener('abort',abort);this.life.controller.signal.removeEventListener('abort',abort);life.abort();}
      }
      if(this.life.closed)throw new BusinessError('CLIENT_CLOSED','Created conversation client closed after confirmation','unknown');
      try{if(canonical(this.replica.scope(runtimeId))!==canonical(scope))throw new Error();}
      catch{throw new BusinessError('FORBIDDEN','Created conversation authorization changed after confirmation','unknown');}
    }
    return value;`;

export const transforms = [
  {file:'src/internal/service/business/ports.ts',changes:[
    {before:'  groupSync?: {',after:`  groupSync?: {
    /** Internal post-create read barrier. Only Service supplies an actual successful Operations receipt. */
    created?(scope: Scope, receipt: M.ConversationRef, ctx: M.Context): Promise<M.GroupSyncState>;`},
    {before:'    sync(scope: Scope, conversationId: string): Promise<M.GroupSyncState>;',after:'    sync(scope: Scope, conversationId: string, ctx?: M.Context): Promise<M.GroupSyncState>;'},
  ]},
  {file:'src/internal/service/business/service.ts',changes:[
    {before:'    return this.operations.run({ ...c, timeout: Math.max(0, deadline - Date.now()) }, scope, kind, params, decode, mutation, correlation);',after:postCreate},
    {before:'      return this.integration.groupSync.sync(this.replica.scope(req.runtimeId),req.conversationId);',after:'      return this.integration.groupSync.sync(this.replica.scope(req.runtimeId),req.conversationId,ctx);'},
  ]},
  {file:'src/internal/integrate/gateway/production-integration.ts',changes:[
    {before:"import { BusinessError, canonical, uuid } from '../../service/business/common';",after:"import { BusinessError, canonical, uuid, Lifetime, wait } from '../../service/business/common';"},
    {before:'interface Target {',after:"class CreatedConversationPending extends BusinessError { constructor(){super('SYNC_NOT_READY','Confirmed conversation is awaiting its IM group');} }\ntype CreatedConversationWait=Promise<GroupSyncState>&{createdWait?:{life:Lifetime;deadline:number;waiters:Set<symbol>}};\ninterface Target {"},
    {before:'  private groupReadinessSignatures=',after:createdBarrier+'\n  private groupReadinessSignatures='},
    {before:'  readonly groupSync = {',after:'  readonly groupSync = {\n    created: (scope:Scope,receipt:import(\'../../../model/business\').ConversationRef,ctx:import(\'../../../model/business\').Context)=>this.waitCreatedConversation(scope,receipt,ctx),'},
    {before:'    sync: async (scope:Scope,conversationId:string):Promise<GroupSyncState> => {',after:"    sync: async (scope:Scope,conversationId:string,ctx:import('../../../model/business').Context={}):Promise<GroupSyncState> => {"},
    {before:'      return task;\n    },\n    syncGroup:',after:'      return this.joinCreatedConversation(task,ctx,remaining=>this.groupSync.sync(scope,conversationId,remaining));\n    },\n    syncGroup:'},
    {before:'  private async syncConversationGroup(scope:Scope,conversationId:string):Promise<GroupSyncState> {',after:'  private async syncConversationGroup(scope:Scope,conversationId:string,createdCheck?: (page?:boolean)=>void):Promise<GroupSyncState> {\n      createdCheck?.();'},
    {before:'        try { result=await client.listDirectoryPage({cursor,limit:200,controllerUserId:target.target,conversationId}); }',after:'        createdCheck?.(true);\n        try { result=await client.listDirectoryPage({cursor,limit:200,controllerUserId:target.target,conversationId}); }'},
    {before:"        if(this.messages!==client||this.targets.get(scope.runtimeId)!==target)throw new BusinessError('FORBIDDEN','Runtime authorization changed');\n        for(const group of result.groups)",after:"        createdCheck?.();\n        if(this.messages!==client||this.targets.get(scope.runtimeId)!==target)throw new BusinessError('FORBIDDEN','Runtime authorization changed');\n        for(const group of result.groups)"},
    {before:"      if(matches.length===0)throw new BusinessError('NOT_FOUND','Conversation group was not found');",after:"      if(matches.length===0){if(createdCheck)throw new CreatedConversationPending();throw new BusinessError('NOT_FOUND','Conversation group was not found');}"},
    {before:'      const group=matches[0];\n      try { await client.syncGroup(group.groupId); }',after:"      const group=matches[0];\n      createdCheck?.();\n      if(createdCheck&&(group.conversationId!==conversationId||group.controllerUserId!==target.target||!Number.isSafeInteger(group.membershipGeneration)||group.membershipGeneration<1))throw new BusinessError('FORBIDDEN','Created conversation group owner mismatch');\n      if(createdCheck&&group.status==='preparing')throw new CreatedConversationPending();\n      if(createdCheck&&group.status!=='ready')throw new BusinessError('FORBIDDEN','Created conversation group access is unavailable');\n      try { await client.syncGroup(group.groupId); }"},
    {before:"      if(this.messages!==client||this.targets.get(scope.runtimeId)!==target)throw new BusinessError('FORBIDDEN','Runtime authorization changed');\n      const state=client.getGroupSyncState(group.groupId);",after:"      createdCheck?.();\n      if(this.messages!==client||this.targets.get(scope.runtimeId)!==target)throw new BusinessError('FORBIDDEN','Runtime authorization changed');\n      const state=client.getGroupSyncState(group.groupId);"},
    {before:"      if(!state||state.state!=='ready')throw new BusinessError('SYNC_NOT_READY','Conversation synchronization is incomplete');",after:"      if(!state||state.state!=='ready'){if(createdCheck){if(state?.state==='revoked')throw new BusinessError('FORBIDDEN','Created conversation group membership was revoked');throw new CreatedConversationPending();}throw new BusinessError('SYNC_NOT_READY','Conversation synchronization is incomplete');}",count:1},
    {before:'      this.bindings.set(canonical([scope,conversationId]),',after:"      if(createdCheck&&(state.groupId!==group.groupId||state.controllerUserId!==target.target||state.conversationId!==conversationId||state.membershipGeneration!==group.membershipGeneration||!client.isCurrentGroupMembership(group.groupId,state.membershipGeneration)))throw new BusinessError('FORBIDDEN','Created conversation membership changed during synchronization');\n      this.bindings.set(canonical([scope,conversationId]),"},
  ]},
];
