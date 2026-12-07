import {afterEach,describe,expect,it,vi} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';
import {ProductionIntegration} from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/integrate/gateway/production-integration';
import {FixtureIntegration,testScope} from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/test-fixture';
import {Service} from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/service';
import {ConversationManager} from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/manager/conversation-manager';
const ref={runtimeId:'runtime',conversationId:'source'},target='be98bd25-f394-489a-88af-4cdce9868b47';
const methods=['gateway.deleteSession','gateway.forkSession','gateway.promoteConversationToGroup','gateway.buildConversationContext'];
const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of cleanup.splice(0))await close();vi.restoreAllMocks();});
function fixture(){
 const p=new ProductionIntegration({authCode:'fixture'},{clientId:'fixture'});
 vi.spyOn(p as any,'target').mockReturnValue({scope:testScope,target:'authorized-fixture',agents:[]});
 const rpc=vi.spyOn(p as any,'rpc').mockImplementation(async(_t:any,method:any,q:any)=>{
  if(method==='initialize')return {methods};
  if(method==='gateway.deleteSession')return {conversationId:q.conversationId,deleted:true};
  if(method==='gateway.forkSession')return {conversation:{id:q.targetConversationId},created:true,idempotent:false};
  if(method==='gateway.promoteConversationToGroup')return {conversation:{id:'owner-group',conversationRole:'group'},created:true};
  if(method==='gateway.buildConversationContext')return {schema_version:1,conversation_id:q.conversationId,source_mode:q.sourceMode,target_mode:q.targetMode,handoff_id:'owner-handoff',recent_items:[],privateGrant:'discard'};
  if(method==='gateway.steerTurn')return {accepted:true,turnId:q.turnId,messageId:q.messageId};
  throw new Error('Unexpected fixture RPC');
 });
 const integration=new FixtureIntegration(p.command),service=new Service(integration,new IDBFactory(),crypto.randomUUID()),manager=new ConversationManager(service);
 cleanup.push(async()=>{await service.close();await p.close();});
 return {p,rpc,manager,service,integration};
}
describe('SDK formal conversation lifecycle over existing authorized Gateway contracts',()=>{
 it('deletes only after the owner confirms its exact identity and deleted flag',async()=>{
  const s=fixture();expect(await s.manager.deleteConversation({},ref,{mutationId:'delete-once'})).toEqual({...ref,deleted:true});
  expect(await s.manager.deleteConversation({},ref,{mutationId:'delete-once'})).toEqual({...ref,deleted:true});
  expect(s.rpc.mock.calls.filter(c=>c[1]==='gateway.deleteSession')).toHaveLength(1);
 });
 it('keeps fork source mutation ownership separate from the caller supplied target and durable replay',async()=>{
  const s=fixture();const request={...ref,turnId:'closed-turn',targetConversationId:target};
  const first=await s.manager.forkConversation({},request,{mutationId:'fork-once'});
  expect(first).toEqual({...ref,targetConversationId:target,created:true,idempotent:false});
  expect(await s.manager.forkConversation({},request,{mutationId:'fork-once'})).toEqual(first);
  await expect(s.manager.forkConversation({}, {...request,turnId:'another-turn'}, {mutationId:'fork-once'})).rejects.toMatchObject({code:'CONFLICT'});
  expect(s.rpc.mock.calls.filter(c=>c[1]==='gateway.forkSession')).toHaveLength(1);
  expect((await s.manager.getCommandReceipt({}, {...ref,clientCommandId:'fork-once'})).data.result).toEqual(first);
 });
 it('returns the actual promoted root without deriving its identity in the browser',async()=>{
  const s=fixture();const result=await s.manager.promoteConversationToGroup({},ref,{mutationId:'promote-once'});
  expect(result).toMatchObject({...ref,targetConversationId:'owner-group',created:true});
  expect(await s.manager.promoteConversationToGroup({},ref,{mutationId:'promote-once'})).toEqual(result);
  expect(s.rpc.mock.calls.filter(c=>c[1]==='gateway.promoteConversationToGroup')).toHaveLength(1);
 });
 it('uses a mutation receipt for context generation, retains owner binding and discards extra top-level fields',async()=>{
  const s=fixture();const req={...ref,sourceMode:'text' as const,targetMode:'voice' as const,trigger:'session_switch' as const};
  const r=await s.manager.buildConversationContext({},req,{mutationId:'context-once'});
  expect(r).toMatchObject({...ref,data:{handoff_id:'owner-handoff',conversation_id:'source',schema_version:1}});
  expect(r.data).not.toHaveProperty('privateGrant');
  expect(await s.manager.buildConversationContext({},req,{mutationId:'context-once'})).toEqual(r);
  expect(s.rpc.mock.calls.filter(c=>c[1]==='gateway.buildConversationContext')).toHaveLength(1);
 });
 it('rejects an unadvertised new mutation before dispatch and cannot label it success',async()=>{
  const s=fixture();s.rpc.mockResolvedValue({methods:[]});
  await expect(s.manager.deleteConversation({},ref)).rejects.toMatchObject({code:'UNSUPPORTED',outcome:'not_started'});
  expect(s.rpc.mock.calls.map(c=>c[1])).toEqual(['initialize']);
 });
 it('preserves optional steer caller identity through the actual SDK command and rejects changed idempotent input',async()=>{
  const s=fixture(),q={...ref,turnId:'active-turn',text:'Follow this direction',clientCommandId:'steer-key',clientMessageId:'original-queue-id'};
  expect(await s.manager.steerTurn({},q)).toMatchObject({turnId:q.turnId,messageId:q.clientMessageId});
  expect(s.rpc.mock.calls.find(c=>c[1]==='gateway.steerTurn')?.[2]).toEqual({conversationId:'source',turnId:'active-turn',prompt:q.text,messageId:q.clientMessageId});
  await expect(s.manager.steerTurn({}, {...q,text:'Changed text'})).rejects.toMatchObject({code:'CONFLICT'});
  expect(s.rpc.mock.calls.filter(c=>c[1]==='gateway.steerTurn')).toHaveLength(1);
 });
 it('keeps old steer callers valid when no public caller message identity is supplied',async()=>{
  const s=fixture();const r=await s.manager.steerTurn({}, {...ref,turnId:'turn',text:'hello',clientCommandId:'old-key'});
  expect(r.messageId).toMatch(/^mutation:/);
 });
 it('rejects malformed fork/context input without any RPC',async()=>{
  const s=fixture();expect(()=>s.manager.forkConversation({}, {...ref,turnId:'turn',targetConversationId:'not-uuid'})).toThrow();
  expect(()=>s.manager.buildConversationContext({}, {...ref,sourceMode:'wrong',targetMode:'text'} as any)).toThrow();
  expect(s.rpc).not.toHaveBeenCalled();
 });
 it.each(['fork','promote'] as const)('activates only the confirmed %s target using the existing bounded readiness hook',async kind=>{
  const s=fixture(),created=vi.fn(async(..._args:unknown[])=>{});Object.assign(s.integration,{groupSync:{created}});
  const result=kind==='fork'?await s.manager.forkConversation({}, {...ref,turnId:'closed',targetConversationId:target}):await s.manager.promoteConversationToGroup({},ref);
  expect(created).toHaveBeenCalledOnce();expect(created.mock.calls[0].slice(0,2)).toEqual([testScope,{runtimeId:'runtime',conversationId:result.targetConversationId}]);
  expect(s.rpc.mock.calls.filter(c=>c[1]!=='initialize')).toHaveLength(1);
 });
 it('preserves a committed fork on a readiness gap but rejects retired authorization without replay',async()=>{
  const s=fixture(),created=vi.fn(async()=>{throw Object.assign(new Error('gap'),{code:'NOT_FOUND'});});Object.assign(s.integration,{groupSync:{created}});
  const q={...ref,turnId:'closed',targetConversationId:target};
  expect(await s.manager.forkConversation({},q,{mutationId:'gap-fork'})).toMatchObject({targetConversationId:target});
  created.mockRejectedValueOnce(Object.assign(new Error('revoked'),{code:'FORBIDDEN'}));
  await expect(s.manager.forkConversation({},q,{mutationId:'gap-fork'})).rejects.toMatchObject({code:'FORBIDDEN',outcome:'unknown'});
  expect(s.rpc.mock.calls.filter(c=>c[1]==='gateway.forkSession')).toHaveLength(1);
 });
 it('does not dispatch after caller cancellation or when authorization retires during method discovery',async()=>{
  const s=fixture(),cancel=new AbortController();cancel.abort();
  await expect(s.manager.deleteConversation({signal:cancel.signal},ref)).rejects.toMatchObject({code:'CANCELLED'});expect(s.rpc).not.toHaveBeenCalled();
  s.rpc.mockImplementation(async()=>{s.service.operations.revoke(testScope);vi.mocked((s.p as any).target).mockImplementation(()=>{throw Object.assign(new Error('revoked'),{code:'FORBIDDEN'});});return {methods};});
  await expect(s.manager.deleteConversation({},ref)).rejects.toMatchObject({code:'FORBIDDEN'});
  expect(s.rpc.mock.calls.map(c=>c[1])).toEqual(['initialize']);
 });
 it('recovers a fork only from its original relay receipt and recorded target after volatile requests are lost',async()=>{
  const s=fixture(),q={...ref,turnId:'closed',targetConversationId:target};
  await s.manager.forkConversation({},q,{mutationId:'recover-fork'});
  const [rec]=await s.service.replica.database.operations(testScope);
  await s.service.replica.database.saveOperation({...rec,state:'pending',result:undefined});
  (s.p as any).requests.clear();let actualTarget='foreign';
  const relayGetRequest=vi.fn(async(key:string)=>({requestId:key,lookup:'found',result:{status:'completed',data:{jsonrpc:'2.0',id:key,result:{conversation:{id:actualTarget}}}}}));
  Object.assign(s.p,{messages:{relayGetRequest,close:async()=>{}}});
  expect((await s.manager.getCommandReceipt({}, {...ref,clientCommandId:'recover-fork'})).data.state).toBe('unknown');
  actualTarget=target;
  expect((await s.manager.getCommandReceipt({}, {...ref,clientCommandId:'recover-fork'})).data).toMatchObject({state:'succeeded',result:{...ref,targetConversationId:target}});
  expect(relayGetRequest.mock.calls.map(c=>c[0])).toEqual([rec.id,rec.id]);
  expect(s.rpc.mock.calls.filter(c=>c[1]==='gateway.forkSession')).toHaveLength(1);
  await expect(s.manager.getCommandReceipt({}, {...ref,conversationId:'foreign',clientCommandId:'recover-fork'})).rejects.toMatchObject({code:'FORBIDDEN'});
 });
 it.each([
  ['conversation.delete',{conversationId:'foreign',deleted:true},{conversationId:'source',deleted:true},{}],
  ['conversation.promote',{conversation:{id:'source',conversationRole:'group'}},{conversation:{id:'actual-group',conversationRole:'group'}},{}],
  ['conversation.context',{schema_version:1,conversation_id:'foreign',source_mode:'text',target_mode:'voice'},{schema_version:1,conversation_id:'source',source_mode:'text',target_mode:'voice'},{sourceMode:'text',targetMode:'voice'}],
 ] as const)('rejects mismatched %s read-only recovery without dispatching a replacement operation',async(kind,invalid,valid,extra)=>{
  const s=fixture();let value:unknown=invalid;
  const relayGetRequest=vi.fn(async(key:string)=>({requestId:key,lookup:'found',result:{status:'completed',data:{jsonrpc:'2.0',id:key,result:value}}}));
  Object.assign(s.p,{messages:{relayGetRequest,close:async()=>{}}});
  const recovery={kind,params:{conversationId:'source',...extra}};
  expect(await s.p.command.query(testScope,'same-relay-key',undefined,recovery)).toEqual({state:'unknown'});
  value=valid;expect(await s.p.command.query(testScope,'same-relay-key',undefined,recovery)).toMatchObject({state:'succeeded',result:ref});
  expect(s.rpc).not.toHaveBeenCalled();expect(relayGetRequest).toHaveBeenCalledTimes(2);
 });
});
