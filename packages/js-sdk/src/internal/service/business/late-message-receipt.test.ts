import {afterEach,expect,it,vi} from 'vitest';
import {ProductionIntegration} from '../../integrate/gateway/production-integration';
import {RelayError} from '../../integrate/agentim/relay/errors';
import {testScope} from './test-fixture';
import {Operations} from './operations';
import {Lifetime} from './common';
import {Database} from '../../storage/business-database';
import {IDBFactory} from 'fake-indexeddb';
const state=vi.hoisted(()=>({clients:[] as any[],sends:0,queries:0,lastRequest:undefined as any}));
vi.mock('../../integrate/agentim/message/client',()=>({AgMessageClient:class{
 late:any;
 constructor(){state.clients.push(this);}
 onDelivery(){} onReceived(){} onColdGroupUpdate(){} subscribeGroupSyncStates(){} onInitialSyncProgress(){} onError(){} onRelayError(){} onRelayRequest(){} onRelayMessage(){} onStatus(){}
 onRelayLateResponse(fn:any){this.late=fn;}
 async connect(){} async close(){}
 async relayRequest(req:any){state.sends++;state.lastRequest=req;throw new RelayError({code:'RESPONSE_TIMEOUT',requestId:'original-key',acceptance:'accepted',execution:'unknown'});}
 async relayGetRequest(key:string){state.queries++;return {requestId:key,lookup:'unknown_or_expired',acceptance:'unknown',execution:'unknown',result:null};}
}}));
const open:ProductionIntegration[]=[],cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const action of cleanup.splice(0))await action();for(const p of open.splice(0))await p.close();state.clients=[];state.sends=0;state.queries=0;vi.restoreAllMocks();});
async function setup(dispatch=true){
 const p=new ProductionIntegration({loginToken:'fixture',sessionId:'fixture',endUserId:'fixture'},{clientId:'fixture'},undefined,{info(){},debug(){},warn(){},error(){}});open.push(p);
 Object.assign(p,{principal:{tenantId:testScope.tenantId,userId:testScope.userId},sink:{store:vi.fn(),checkpoint:vi.fn()},targets:new Map()});
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'fixture',imWssEndpoint:'wss://gateway.test'} as never);vi.spyOn(p.authentication,'clientIdentifier').mockReturnValue('fixture');
 await (p as any).openRelay(new AbortController().signal);
 const target={scope:testScope,target:'machine',session:'original-session',agents:[]};(p as any).targets.set(testScope.runtimeId,target);
 const command={key:'original-key',traceId:'original-trace',scope:testScope,kind:'message.send',params:{conversationId:'group',clientMessageId:'original-key',text:'NEVER_REPLAY_THIS_BODY'}};
 const sendsBefore=state.sends;if(dispatch){expect(await (p as any).execute(command)).toEqual({state:'unknown'});expect(state.sends-sendsBefore).toBe(1);}
 const late={requestId:'original-key',senderUserId:'machine',status:'completed',data:{jsonrpc:'2.0',id:'original-key',result:{turnId:'turn',messageId:'native-message',conversationMessage:{id:'public-message'}}}};
 return {p,target,client:state.clients.at(-1),late};
}
it('recovers an actually received late message acceptance from the original request without replay or a Relay history record',async()=>{
 const {p,client,late}=await setup();client.late?.(late);
 expect(await (p as any).query(testScope,'original-key')).toEqual({state:'succeeded',result:{runtimeId:'runtime',conversationId:'group',turnId:'turn',messageId:'public-message',clientMessageId:'original-key'}});
 expect(state.sends).toBe(1);expect(state.queries).toBe(0);
});
it('does not infer success from a foreign sender, wrong key or malformed reply',async()=>{
 for(const change of [(r:any)=>r.senderUserId='foreign',(r:any)=>r.requestId='other',(r:any)=>r.data.id='other',(r:any)=>delete r.data.result.turnId,(r:any)=>r.status='failed']){
  const {p,client,late}=await setup();change(late);client.late?.(late);expect(await (p as any).query(testScope,'original-key')).toEqual({state:'unknown'});
 }
});
it('does not consume late receipts across a replaced owner Target or client connection',async()=>{
 const a=await setup();(a.p as any).targets.set(testScope.runtimeId,{...a.target});a.client.late?.(a.late);expect(await (a.p as any).query(testScope,'original-key')).toEqual({state:'unknown'});
 const b=await setup();await (b.p as any).openRelay(new AbortController().signal);(b.p as any).targets.set(testScope.runtimeId,b.target);b.client.late?.(b.late);expect(await (b.p as any).query(testScope,'original-key')).toEqual({state:'unknown'});
});

it('the actual Operations waiter and durable receipt recover a late acceptance within the caller budget, with exactly one dispatch',async()=>{
 const {p,client,late}=await setup(false),db=new Database(new IDBFactory(),crypto.randomUUID()),life=new Lifetime(),operations=new Operations(db,p.command,life);
 cleanup.push(async()=>{operations.close();life.close();await db.close();});
 const pending=operations.run({timeout:10000,traceId:'original-trace'},testScope,'message.send',{conversationId:'group',text:'NEVER_REPLAY_THIS_BODY'},x=>x,{mutationId:'original-operation'});void pending.catch(()=>{});
 await vi.waitFor(()=>expect(state.sends).toBe(1));const key=state.lastRequest.requestId;late.requestId=key;late.data.id=key;client.late(late);
 await expect(pending).resolves.toMatchObject({messageId:'public-message',turnId:'turn',clientMessageId:key});
 expect(await operations.lookup(testScope,{runtimeId:'runtime',conversationId:'group',mutationId:'original-operation'})).toMatchObject({state:'succeeded',result:{turnId:'turn',messageId:'public-message'}});
 expect(state.sends).toBe(1);expect((await db.operation(key))?.state).toBe('succeeded');
});
it('does not return a previously received receipt after its owning Target was retired',async()=>{
 const {p,client,late,target}=await setup();client.late(late);(p as any).targets.set(testScope.runtimeId,{...target});expect(await (p as any).query(testScope,'original-key')).toEqual({state:'unknown'});
});

it('keeps the first valid late acceptance and ignores duplicates after its once-only consumption',async()=>{
 const {p,client,late}=await setup();client.late(late);const duplicate=structuredClone(late);duplicate.data.result.turnId='different';client.late(duplicate);
 expect(await (p as any).query(testScope,'original-key')).toMatchObject({state:'succeeded',result:{turnId:'turn'}});client.late(duplicate);expect(await (p as any).query(testScope,'original-key')).toEqual({state:'unknown'});expect(state.sends).toBe(1);
});
it('the same opaque key cannot expose an original receipt through another authorized Runtime scope',async()=>{
 const {p,client,late,target}=await setup();client.late(late);const other={...testScope,runtimeId:'other-runtime'};(p as any).targets.set(other.runtimeId,{...target,scope:other});
 await expect((p as any).query(other,'original-key')).rejects.toMatchObject({code:'FORBIDDEN'});expect(await (p as any).query(testScope,'original-key')).toMatchObject({state:'succeeded',result:{turnId:'turn'}});expect(state.sends).toBe(1);
});
async function createFixture(mode:'single'|'group'='single'){
 const f=await setup(false),members=mode==='group'?[{agentId:'worker',clientMemberKey:'one'},{agentId:'worker',clientMemberKey:'two'}]:[];
 const command={key:'create-key',traceId:'create-trace',scope:testScope,kind:'conversation.create',params:{conversationId:'expected-conversation',mode,agentId:'primary',members,name:'PRIVATE_NAME'}};
 expect(await (f.p as any).execute(command)).toEqual({state:'unknown'});
 const late:any={requestId:'create-key',senderUserId:'machine',status:'completed',data:{jsonrpc:'2.0',id:'create-key',result:{conversation:{id:'expected-conversation',privateBody:'NEVER_CACHE'},members:mode==='group'?[{id:'coordinator',role:'primary_receiver',privateBody:'NEVER_CACHE'},{id:'m-one',agentCard:{wuyingSdkClientMemberKey:'one',privateBody:'NEVER_CACHE'}},{id:'m-two',agentCard:JSON.stringify({wuyingSdkClientMemberKey:'two'})}]:[],privateBody:'NEVER_CACHE'}}};
 return {...f,late};
}
it.each(['single','group'] as const)('recovers the exact original late %s creation with bounded metadata and one create dispatch',async mode=>{
 const {p,client,late}=await createFixture(mode);client.late(late);expect(JSON.stringify((p as any).requests.get('create-key').lateResult)).not.toContain('NEVER_CACHE');
 const result=await (p as any).query(testScope,'create-key');expect(result).toMatchObject({state:'succeeded',result:{runtimeId:testScope.runtimeId,conversationId:'expected-conversation'}});
 if(mode==='group')expect(result.result).toMatchObject({mappingState:'complete',memberMappings:[{clientMemberKey:'one',memberId:'m-one'},{clientMemberKey:'two',memberId:'m-two'}],coordinatorMemberId:'coordinator'});
 expect(state.sends).toBe(1);expect(state.queries).toBe(0);
});
it('rejects wrong creation identity, duplicate/conflicting/oversized member mappings and foreign receipts',async()=>{
 const changes:((r:any)=>void)[]=[r=>r.data.result.conversation.id='other',r=>r.senderUserId='foreign',r=>r.data.id='other',r=>r.data.result.members.push({...r.data.result.members[1],id:'duplicate-key'}),r=>r.data.result.members[2].id='m-one',r=>r.data.result.members=Array.from({length:130},()=>({id:'extra'})),r=>r.data.result.members[1].agentCard='x'.repeat(4097),r=>r.data.result.members[1].id='x'.repeat(513),r=>r.data.result.members.pop(),r=>r.data.result.members.push({id:'second-coordinator',role:'coordinator'})];
 for(const change of changes){const {p,client,late}=await createFixture('group');change(late);client.late(late);expect(await (p as any).query(testScope,'create-key')).toEqual({state:'unknown'});}
});
it('preserves a coordinator who is also one of the requested members',async()=>{
 const {p,client,late}=await createFixture('group');late.data.result.members.shift();late.data.result.members[0].role='primary_receiver';client.late(late);
 expect(await (p as any).query(testScope,'create-key')).toMatchObject({state:'succeeded',result:{coordinatorMemberId:'m-one',mappingState:'complete',memberMappings:[{clientMemberKey:'one',memberId:'m-one'},{clientMemberKey:'two',memberId:'m-two'}]}});expect(state.sends).toBe(1);
});
it('supports the full 128 requested member boundary plus one independent coordinator',async()=>{
 const {p,client,late}=await createFixture('group'),request=(p as any).requests.get('create-key');request.params.members=Array.from({length:128},(_,i)=>({agentId:'agent-'+i,clientMemberKey:'key-'+i}));
 late.data.result.members=[{id:'coordinator',role:'primary_receiver'},...request.params.members.map((m:any,i:number)=>({id:'member-'+i,agentCard:{wuyingSdkClientMemberKey:m.clientMemberKey}}))];client.late(late);
 const receipt=await (p as any).query(testScope,'create-key');expect(receipt.state).toBe('succeeded');expect(receipt.result.memberMappings).toHaveLength(128);expect(state.sends).toBe(1);
});
it('cannot consume a late creation across Scope, Target or connection replacement',async()=>{
 const a=await createFixture();a.client.late(a.late);const other={...testScope,runtimeId:'other-runtime'};(a.p as any).targets.set(other.runtimeId,{...a.target,scope:other});await expect((a.p as any).query(other,'create-key')).rejects.toMatchObject({code:'FORBIDDEN'});
 const b=await createFixture();(b.p as any).targets.set(testScope.runtimeId,{...b.target});b.client.late(b.late);expect(await (b.p as any).query(testScope,'create-key')).toEqual({state:'unknown'});
 const c=await createFixture();await (c.p as any).openRelay(new AbortController().signal);(c.p as any).targets.set(testScope.runtimeId,c.target);c.client.late(c.late);expect(await (c.p as any).query(testScope,'create-key')).toEqual({state:'unknown'});
});
it('Operations persists a genuinely late create receipt without reissuing gateway.newSession',async()=>{
 const {p,client}=await setup(false),db=new Database(new IDBFactory(),crypto.randomUUID()),life=new Lifetime(),operations=new Operations(db,p.command,life);cleanup.push(async()=>{operations.close();life.close();await db.close();});
 const pending=operations.run({timeout:10000},testScope,'conversation.create',{mode:'single',agentId:'primary',name:'PRIVATE_NAME'},x=>x,{mutationId:'create-operation'});void pending.catch(()=>{});await vi.waitFor(()=>expect(state.sends).toBe(1));
 const request=state.lastRequest,key=request.requestId,id=request.data.payload.params.conversationId;client.late({requestId:key,senderUserId:'machine',status:'completed',data:{jsonrpc:'2.0',id:key,result:{conversation:{id}}}});
 await expect(pending).resolves.toEqual({runtimeId:testScope.runtimeId,conversationId:id});expect((await db.operation(key))?.state).toBe('succeeded');expect(state.sends).toBe(1);expect(request.data.payload.method).toBe('gateway.newSession');
});
