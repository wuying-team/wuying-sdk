import { expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { ProductionIntegration } from '../../integrate/gateway/production-integration';
import { RelayError } from '../../integrate/agentim/relay/errors';
import { nativeInteractions } from './native-interactions';
import { nativeEntityKey } from './native-projection';
import { BusinessError, Lifetime } from './common';
import { Database } from '../../storage/business-database';
import { Operations } from './operations';
import { testScope } from './test-fixture';
import type { CommandRequest, ReplicaRow } from './ports';

const admission = () => new RelayError({ code:'BUSY', acceptance:'not_accepted', execution:'not_started' });
const failure = {state:'failed',code:'SYNC_NOT_READY',failureEffect:'none',retryable:true} as const;
function setup(error: unknown = admission()) {
  const wire = (ID:number, Source:string, DataType:string, Payload:object):ReplicaRow => {
    const data={ID,Source,DataType,EntityKey:String(ID),RootConversationID:'root',Payload:JSON.stringify(Payload)};
    return {table:'native_outbox',key:nativeEntityKey(data),version:String(ID),data};
  };
  const rows=[wire(1,'hub','hub_frame',{frame_type:'RUN_FINISHED',body:{type:'RUN_FINISHED',outcome:{type:'interrupt',interrupts:[{id:'perm',reason:'confirmation',metadata:{id:'perm',options:[{id:'once',kind:'allow_once'}]}}]}},sequence:1,timestamp:1,conversation_id:'child',presentation_conversation_id:'root',run_id:'turn',agent_id:'agent',visibility:'public'}),wire(2,'store','permission',{op:'upsert',permission_id:'perm',conversation_id:'child',root_conversation_id:'root',turn_id:'turn',agent_id:'agent',kind:'permission',lifecycle_status:'pending',delivery_status:'delivered'})];
  const p=new ProductionIntegration({loginToken:'synthetic',sessionId:'synthetic',endUserId:'synthetic'},{clientId:'synthetic'});
  const req:CommandRequest={scope:testScope,kind:'interaction.permission',params:{conversationId:'root',interactionId:'perm',expectedVersion:nativeInteractions(rows,testScope)[0].interaction.writeVersion,optionId:'once'},key:'one',traceId:'synthetic'};
  const write=vi.fn().mockRejectedValue(error), relayGetRequest=vi.fn();
  Object.assign(p,{targets:new Map([[testScope.runtimeId,{scope:testScope,target:'machine',session:'session',agents:[]}]]),sink:{rows:async()=>rows},messages:{relayRequest:async(r:any)=>r.data.payload.method==='initialize'?{status:'completed',data:{jsonrpc:'2.0',id:r.requestId,result:{methods:['gateway.attachImGroupFile','gateway.prepareConversationAttachmentTarget','gateway.getImGroupAttachmentOperation']}}}:write(r),relayGetRequest,close:async()=>{}}});
  return {p,req,write,relayGetRequest};
}
it('preserves proven relay BUSY rejection and releases approval only for an explicit new attempt',async()=>{
  const x=setup();try {
    expect(await x.p.command.execute(x.req)).toEqual(failure);expect(x.write).toHaveBeenCalledTimes(1);
    x.write.mockImplementation(async(r:any)=>({status:'completed',data:{jsonrpc:'2.0',id:r.requestId,result:{interactionId:'perm',status:'approved'}}}));
    expect(await x.p.command.execute({...x.req,key:'two'})).toMatchObject({state:'succeeded'});expect(x.write).toHaveBeenCalledTimes(2);
  }finally{await x.p.close();}
});
it.each([
  new RelayError({code:'BUSY',acceptance:'accepted',execution:'not_started'}),
  new RelayError({code:'BUSY',acceptance:'not_accepted',execution:'unknown'}),
  new RelayError({code:'BUSY'}),new Error('timeout'),
  {code:'BUSY',acceptance:'not_accepted',execution:'not_started'},
])('retains uncertainty without complete trusted admission evidence: %j',async error=>{
  const x=setup(error);try{expect(await x.p.command.execute(x.req)).toEqual({state:'unknown'});expect(await x.p.command.execute({...x.req,key:'two'})).toEqual({state:'unknown'});expect(x.write).toHaveBeenCalledTimes(1);}finally{await x.p.close();}
});
it.each(['prepare','attach'] as const)('preserves safe BUSY outcome for imGroup %s',async action=>{
  const x=setup();try{await expect(x.p.imGroupAttachment(testScope,action,{conversationId:'root',operationId:'operation'})).rejects.toMatchObject({code:'SYNC_NOT_READY',outcome:'not_started',retryable:true});expect(x.write).toHaveBeenCalledTimes(1);}finally{await x.p.close();}
});
it('does not label an imGroup query timeout as an unknown write',async()=>{
  const x=setup(new Error('timeout'));try{await expect(x.p.imGroupAttachment(testScope,'query',{conversationId:'root',operationId:'operation'})).rejects.toMatchObject({code:'SYNC_NOT_READY',outcome:'not_started',retryable:true});}finally{await x.p.close();}
});
it('closes a late proven non-admission but never treats an expired lookup as proof',async()=>{
  const x=setup(new Error('timeout'));try {
    expect(await x.p.command.execute(x.req)).toEqual({state:'unknown'});
    for(const state of [
      {requestId:'one',lookup:'unknown_or_expired',acceptance:'not_accepted',execution:'not_started',result:null},
      {requestId:'other',lookup:'found',acceptance:'not_accepted',execution:'not_started',result:null},
      {requestId:'one',lookup:'found',acceptance:'accepted',execution:'not_started',result:null},
    ]){x.relayGetRequest.mockResolvedValue(state);expect(await x.p.command.query(testScope,'one')).toEqual({state:'unknown'});}
    x.relayGetRequest.mockResolvedValue({requestId:'one',lookup:'found',acceptance:'not_accepted',execution:'not_started',result:null});
    expect(await x.p.command.query(testScope,'one')).toEqual(failure);expect(x.write).toHaveBeenCalledTimes(1);
  }finally{await x.p.close();}
});
it('preserves retryable through immediate error, journal, lookup and repeated mutation',async()=>{
  const db=new Database(new IDBFactory(),crypto.randomUUID()),life=new Lifetime(),execute=vi.fn(async()=>failure);
  const operations=new Operations(db,{execute,query:async()=>failure},life),params={conversationId:'root',name:'name'},options={mutationId:'retryable-attempt'};
  try{
    for(let i=0;i<2;i++)await expect(operations.run({},testScope,'conversation.rename',params,v=>v,options)).rejects.toMatchObject({code:'SYNC_NOT_READY',outcome:'not_started',retryable:true});
    const record=(await db.operations(testScope))[0];
    await db.saveOperation({...record,state:'pending',retryable:undefined});
    await expect(operations.run({},testScope,'conversation.rename',params,v=>v,options)).rejects.toMatchObject({code:'SYNC_NOT_READY',outcome:'not_started',retryable:true});
    expect(execute).toHaveBeenCalledTimes(1);
    expect((await db.operations(testScope))[0]).toMatchObject({state:'failed',retryable:true});
    expect(await operations.lookup(testScope,{runtimeId:testScope.runtimeId,conversationId:'root',mutationId:options.mutationId})).toMatchObject({state:'failed',retryable:true});
  }finally{life.close();operations.close();await db.close();}
});
it.each(['recover','lookup'] as const)('persists retryable from %s and preserves it in late notifications',async mode=>{
  const db=new Database(new IDBFactory(),crypto.randomUUID()),life=new Lifetime(),operations=new Operations(db,{execute:async()=>failure,query:async()=>failure},life);
  const ref={runtimeId:testScope.runtimeId,conversationId:'root',mutationId:'pending'},key=(operations as any).mutationKey(testScope,ref.mutationId);
  await db.saveOperation({id:key,scope:testScope,kind:'conversation.rename',traceId:'trace',paramsHash:'hash',state:'pending',createdAt:Date.now(),target:'root',mutationId:'pending',correlation:{conversationId:'root'}});
  const notices:BusinessError[]=[];operations.subscribe(n=>{notices.push(n.error);return true;});
  try{
    if(mode==='recover')await operations.recover(testScope);else await operations.lookup(testScope,ref);
    expect((await db.operations(testScope))[0]).toMatchObject({state:'failed',retryable:true});
    expect(await operations.lookup(testScope,ref)).toMatchObject({state:'failed',retryable:true});
    if(mode==='lookup')await operations.recover(testScope);
    expect(notices).toMatchObject([{code:'SYNC_NOT_READY',outcome:'not_started',retryable:true}]);
  }finally{life.close();operations.close();await db.close();}
});

it('recovers approval through current authorization after reconnect without relaxing write or account boundaries',async()=>{
  const x=setup(new Error('timeout'));try{
    expect(await x.p.command.execute(x.req)).toEqual({state:'unknown'});
    const scope={...testScope,authGeneration:'reconnected'},instance=x.p as any,target={scope,target:'machine',session:'new-session',agents:[]};instance.targets.set(scope.runtimeId,target);
    x.relayGetRequest.mockResolvedValue({requestId:'one',lookup:'found',result:{status:'completed',data:{jsonrpc:'2.0',id:'one',result:{interactionId:'perm',status:'approved'}}}});
    expect(await x.p.command.query(scope,'one')).toMatchObject({state:'succeeded'});expect(x.write).toHaveBeenCalledTimes(1);
    expect(await x.p.command.execute({...x.req,scope,key:'new-write'})).toEqual({state:'failed',code:'CONFLICT'});
    for(const patch of [{userId:'other'},{tenantId:'other'},{runtimeId:'other'},{installationId:'other'}]){
      const foreign={...scope,...patch};instance.targets.set(foreign.runtimeId,{...target,scope:foreign});
      await expect(x.p.command.query(foreign,'one')).rejects.toMatchObject({code:'FORBIDDEN'});
    }
    expect(x.relayGetRequest).toHaveBeenCalledTimes(1);
  }finally{await x.p.close();}
});
it('rechecks current authorization after a recovery reply before accepting it',async()=>{
  const x=setup(new Error('timeout'));try{
    expect(await x.p.command.execute(x.req)).toEqual({state:'unknown'});
    const scope={...testScope,authGeneration:'new'},instance=x.p as any;instance.targets.set(scope.runtimeId,{scope,target:'machine',session:'new',agents:[]});
    x.relayGetRequest.mockImplementation(async()=>{instance.targets.clear();return {requestId:'one',lookup:'found',result:{status:'completed',data:{jsonrpc:'2.0',id:'one',result:{interactionId:'perm',status:'approved'}}}};});
    await expect(x.p.command.query(scope,'one')).rejects.toMatchObject({code:'FORBIDDEN'});expect(x.relayGetRequest).toHaveBeenCalledTimes(1);
  }finally{await x.p.close();}
});

it('keeps attachment effects unknown when only the final message was not admitted',async()=>{
  const x=setup();Object.assign(x.p,{scopedReadiness:true});
  x.relayGetRequest.mockImplementation(async(key:string)=>({requestId:key,lookup:'found',acceptance:'not_accepted',execution:'not_started',result:null}));
  try {
    for(const hasAttachments of [true,undefined])expect(await x.p.command.query(testScope,'with-effects',undefined,{kind:'message.send',params:{conversationId:'root',hasAttachments}})).toEqual({state:'unknown'});
    expect(await x.p.command.query(testScope,'without-effects',undefined,{kind:'message.send',params:{conversationId:'root',hasAttachments:false}})).toEqual(failure);expect(x.write).not.toHaveBeenCalled();
  }finally{await x.p.close();}
});
it('allows read-only imGroup recovery while the local conversation projection is not ready',async()=>{
  const x=setup();Object.assign(x.p,{scopedReadiness:true,controlReady:true});
  x.write.mockImplementation(async(r:any)=>({status:'completed',data:{jsonrpc:'2.0',id:r.requestId,result:{schemaVersion:1,conversationId:'root',operationId:'operation',state:'not_found'}}}));
  try{expect(await x.p.imGroupAttachment(testScope,'query',{conversationId:'root',operationId:'operation'})).toMatchObject({state:'not_found'});
    await expect(x.p.imGroupAttachment(testScope,'attach',{conversationId:'root',operationId:'operation'})).rejects.toMatchObject({code:'SYNC_NOT_READY',outcome:'not_started'});expect(x.write).toHaveBeenCalledTimes(1);
  }finally{await x.p.close();}
});
it('reports query initialization transport failures as read errors',async()=>{
  const x=setup();(x.p as any).messages.relayRequest=async()=>{throw new Error('timeout');};
  try{await expect(x.p.imGroupAttachment(testScope,'query',{conversationId:'root',operationId:'operation'})).rejects.toMatchObject({code:'SYNC_NOT_READY',outcome:'not_started',retryable:true});}finally{await x.p.close();}
});
it('restores retryable from the existing operation store without a database migration',async()=>{
  const factory=new IDBFactory(),name=crypto.randomUUID(),db=new Database(factory,name),life=new Lifetime(),first=new Operations(db,{execute:async()=>failure,query:async()=>failure},life);
  try{await expect(first.run({},testScope,'conversation.rename',{conversationId:'root',name:'name'},v=>v,{mutationId:'reopen'})).rejects.toMatchObject({retryable:true});}finally{life.close();first.close();await db.close();}
  const reopened=new Database(factory,name),freshLife=new Lifetime(),fresh=new Operations(reopened,{execute:vi.fn(),query:async()=>({state:'unknown'})},freshLife);
  try{expect(await fresh.lookup(testScope,{runtimeId:testScope.runtimeId,conversationId:'root',mutationId:'reopen'})).toMatchObject({state:'failed',retryable:true});}finally{freshLife.close();fresh.close();await reopened.close();}
});

it('keeps imGroup write outcomes unknown for accepted or incomplete BUSY facts',async()=>{
  for(const error of [new RelayError({code:'BUSY',acceptance:'accepted',execution:'not_started'}),new RelayError({code:'BUSY',acceptance:'not_accepted',execution:'unknown'}),new Error('timeout')]){
    const x=setup(error);try{for(const action of ['prepare','attach'] as const)await expect(x.p.imGroupAttachment(testScope,action,{conversationId:'root',operationId:'operation'})).rejects.toMatchObject({code:'OUTCOME_UNKNOWN',outcome:'unknown',retryable:false});}finally{await x.p.close();}
  }
});
it('preserves no-effect retryability for ordinary commands without attachment preparation',async()=>{
  const x=setup();try{expect(await x.p.command.execute({...x.req,kind:'conversation.rename',params:{conversationId:'root',name:'name'}})).toEqual(failure);expect(x.write).toHaveBeenCalledTimes(1);}finally{await x.p.close();}
});

// 旧A的查询可以释放A，但不能释放随后已开始执行的B。
it('does not release a newer approval gate when an old rejection is queried again',async()=>{
 const x=setup(new Error('timeout'));try{
  expect(await x.p.command.execute(x.req)).toEqual({state:'unknown'});
  x.relayGetRequest.mockResolvedValue({requestId:'one',lookup:'found',acceptance:'not_accepted',execution:'not_started',result:null});
  expect(await x.p.command.query(testScope,'one')).toEqual(failure);
  let finish!:(value:any)=>void;
  x.write.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
  const second=x.p.command.execute({...x.req,key:'two'});
  await vi.waitFor(()=>expect(x.write).toHaveBeenCalledTimes(2));
  expect(await x.p.command.query(testScope,'one')).toEqual(failure);
  const duplicate=x.p.command.execute({...x.req,key:'three'});
  await Promise.resolve();await Promise.resolve();expect(x.write).toHaveBeenCalledTimes(2);
  finish({status:'completed',data:{jsonrpc:'2.0',id:'two',result:{interactionId:'perm',status:'approved'}}});
  expect(await second).toMatchObject({state:'succeeded'});expect(await duplicate).toMatchObject({state:'succeeded'});
  expect(x.write).toHaveBeenCalledTimes(2);
 }finally{await x.p.close();}
});
