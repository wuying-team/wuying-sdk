import {afterEach, expect, it, vi} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';
import type {Conversation, Page, Snapshot, Subscription} from '../../../model/business';
import {Service} from './service';
import {FixtureIntegration, testScope} from './test-fixture';
import {summaryConversation} from './summary-sidebar';
import {ConversationSummaries} from './summary-state';

const row = (id:string, state:Conversation['executionState'], runtimeId=testScope.runtimeId):Conversation =>
  ({runtimeId,conversationId:id,name:id,mode:'single',revision:'1',executionState:state,
    availability:'unknown',pinned:false,archived:false,lastActivityAt:'1',
    capabilities:{send:{supported:false},configure:{supported:false},members:{supported:false}}});
const page = (rows:Conversation[]) => ({items:rows,nextCursor:null});
const req = {runtimeId:testScope.runtimeId,pin:'unpinned' as const,archive:'active' as const};
const services:Service[] = [];
afterEach(async()=>{vi.useRealTimers();await Promise.all(services.splice(0).map(service=>service.close()));});
function setup(read:(scope:unknown,kind:string,params:Record<string,unknown>)=>Promise<unknown>) {
  const integration=Object.assign(new FixtureIntegration(),{scopedReadiness:true,read:vi.fn(read)});
  const service=new Service(integration,new IDBFactory());services.push(service);
  return {service,integration};
}
function deferred<T>() {let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>{resolve=r;});return {promise,resolve};}

it('requires the explicit aggregate state and preserves all four states',()=>{
  const wire={id:'c',name:'c',conversationRole:'group',status:'running'};
  expect(summaryConversation(wire,'r').executionState).toBe('unknown');
  for(const executionState of ['running','idle','error','unknown'] as const)
    expect(summaryConversation({...wire,executionState},'r').executionState).toBe(executionState);
  expect(summaryConversation({...wire,executionState:'running'},'r',()=>undefined).executionState).toBe('unknown');
});
it('shares page state with an exact observer without message rows or another RPC',async()=>{
  let state:Conversation['executionState']='running';
  const {service,integration}=setup(async()=>page([row('a',state),row('b','running')]));
  const pages:Snapshot<Page<Conversation>>[]=[], exact:Snapshot<Conversation>[]=[];
  vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']});
  const sidebar=await service.subscribeSummaryPage<Conversation>({},req,'sidebarRows',{onSnapshot:v=>pages.push(v),onError:()=>{}});
  const selected=await service.subscribeConversationSummary({}, {...req,conversationId:'a'}, {onSnapshot:v=>exact.push(v),onError:()=>{}});
  expect(integration.read).toHaveBeenCalledTimes(1);
  expect(exact.at(-1)?.data.executionState).toBe('running');
  state='idle';integration.sink!.summaryInvalidated!(testScope);
  await vi.advanceTimersByTimeAsync(5000);
  expect(integration.read).toHaveBeenCalledTimes(2);
  expect(exact.at(-1)?.data.executionState).toBe('idle');
  expect(pages.at(-1)?.data.items.map(x=>x.executionState)).toEqual(['idle','running']);
  sidebar.unsubscribe();selected.unsubscribe();
});
it('rejects an older page response after a newer exact request including its returned page',async()=>{
  const old=deferred<unknown>();
  const {service,integration}=setup(async(_scope,kind)=>kind==='sidebarRows'?old.promise:row('a','idle'));
  const stale=service.summaryPage<Conversation>({},req,'sidebarRows');
  await vi.waitFor(()=>expect(integration.read).toHaveBeenCalledTimes(1));
  await service.conversationSummary({}, {...req,conversationId:'a'});
  old.resolve(page([row('a','running')]));
  expect((await stale).data.items[0].executionState).toBe('idle');
});
it('rejects an older exact response after a newer page and notifies both observers',async()=>{
  const old=deferred<unknown>();
  const {service,integration}=setup(async(_scope,kind)=>kind==='conversationSummary'?old.promise:page([row('a','idle')]));
  const stale=service.conversationSummary({}, {...req,conversationId:'a'});
  await vi.waitFor(()=>expect(integration.read).toHaveBeenCalledTimes(1));
  await service.summaryPage<Conversation>({},req,'sidebarRows');
  old.resolve(row('a','running'));
  expect((await stale).data.executionState).toBe('idle');
});
it('fences late in-flight responses after disconnect and publishes unknown',async()=>{
  const old=deferred<unknown>();
  let reads=0;
  const {service,integration}=setup(async()=>++reads===1?page([row('a','running')]):old.promise);
  const pages:Snapshot<Page<Conversation>>[]=[];
  const sidebar=await service.subscribeSummaryPage<Conversation>({},req,'sidebarRows',{onSnapshot:v=>pages.push(v),onError:()=>{}});
  const stale=service.summaryPage<Conversation>({}, {...req,limit:2},'sidebarRows');
  await vi.waitFor(()=>expect(integration.read).toHaveBeenCalledTimes(2));
  integration.sink!.status(testScope,{phase:'unavailable',coverage:'partial'});
  expect(pages.at(-1)?.data.items[0].executionState).toBe('unknown');
  old.resolve(page([row('a','running')]));
  expect((await stale).data.items[0].executionState).toBe('unknown');
  sidebar.unsubscribe();
});
it('isolates the same conversation ID by runtime and authorization generation',()=>{
  const summaries=new ConversationSummaries();
  summaries.accept('auth1',summaries.begin(),[row('same','running','one'),row('same','idle','two')]);
  expect(summaries.row('auth1',{runtimeId:'one',conversationId:'same'})?.executionState).toBe('running');
  expect(summaries.row('auth1',{runtimeId:'two',conversationId:'same'})?.executionState).toBe('idle');
  expect(summaries.row('auth2',{runtimeId:'one',conversationId:'same'})).toBeUndefined();
});
it('does not let an older failed request clear a newer accepted state',()=>{
  const summaries=new ConversationSummaries(),old=summaries.begin(),next=summaries.begin();
  summaries.accept('auth',next,[row('a','idle')]);summaries.failed('auth',old,[{...req,conversationId:'a'}]);
  expect(summaries.row('auth',{...req,conversationId:'a'})?.executionState).toBe('idle');
});

it('limits a failed page to its own covered conversations',()=>{
  const summaries=new ConversationSummaries(),owner=Symbol();
  summaries.retain(owner);summaries.cover(owner,'auth',[{...req,conversationId:'a'},{...req,conversationId:'b'}]);
  summaries.accept('auth',summaries.begin(),[row('a','running'),row('b','running')]);
  summaries.failed('auth',summaries.begin(),[{...req,conversationId:'a'}]);
  expect(summaries.row('auth',{...req,conversationId:'a'})?.executionState).toBe('unknown');
  expect(summaries.row('auth',{...req,conversationId:'b'})?.executionState).toBe('running');
});
it('releases retired scope entries and tells a selected reader when its page stops covering it',()=>{
  const summaries=new ConversationSummaries(),pageOwner=Symbol(),selected=Symbol(),ref={...req,conversationId:'a'};
  summaries.retain(pageOwner);summaries.retain(selected);summaries.cover(pageOwner,'old',[ref]);summaries.cover(selected,'old',[ref],false);
  summaries.accept('old',summaries.begin(),[row('a','running')]);
  const events=vi.fn();summaries.bus.subscribe(events);
  summaries.cover(pageOwner,'old',[]);
  expect(summaries.covered('old',ref)).toBe(false);
  expect(events).toHaveBeenCalledWith({scope:'old',ownership:true});
  expect(summaries.row('old',ref)?.executionState).toBe('running');
  summaries.release(selected);summaries.release(pageOwner);
  expect(summaries.row('old',ref)).toBeUndefined();
});
it('falls back to one exact read when the selected conversation leaves the loaded page',async()=>{
  let visible=true;
  const {service,integration}=setup(async(_scope,kind)=>kind==='sidebarRows'?page(visible?[row('a','running')]:[row('b','running')]):row('a','idle'));
  const values:Conversation[]=[];
  vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']});
  const sidebar=await service.subscribeSummaryPage({},req,'sidebarRows',{onSnapshot:()=>{},onError:()=>{}});
  const current=await service.subscribeConversationSummary({}, {...req,conversationId:'a'},{onSnapshot:v=>values.push(v.data),onError:()=>{}});
  visible=false;integration.sink!.summaryInvalidated!(testScope);
  await vi.advanceTimersByTimeAsync(10000);
  expect(integration.read.mock.calls.filter(([,kind])=>kind==='conversationSummary')).toHaveLength(1);
  expect(values.at(-1)?.executionState).toBe('idle');
  current.unsubscribe();sidebar.unsubscribe();
});

it('keeps both owners when identical page observations share one RPC',async()=>{
 const response=deferred<unknown>();const {service,integration}=setup(async()=>response.promise);
 const observe=()=>service.subscribeSummaryPage<Conversation>({},req,'sidebarRows',{onSnapshot:()=>{},onError:()=>{}});
 const first=observe(),second=observe();await vi.waitFor(()=>expect(integration.read).toHaveBeenCalledTimes(1));
 response.resolve(page([row('a','running')]));const [one,two]=await Promise.all([first,second]);one.unsubscribe();
 const exact=await service.subscribeConversationSummary({}, {...req,conversationId:'a'},{onSnapshot:()=>{},onError:()=>{}});
 expect(integration.read).toHaveBeenCalledTimes(1);exact.unsubscribe();two.unsubscribe();
});
it('does not revive a page owner after initial observation is aborted',async()=>{
 const response=deferred<unknown>();let first=true;
 const {service,integration}=setup(async()=>{if(first){first=false;return response.promise;}return row('a','idle');});
 const controller=new AbortController();
 const watching=service.subscribeSummaryPage({},req,'sidebarRows',{onSnapshot:()=>{},onError:()=>{}});
 // The direct owner lifecycle is also exercised below for an explicit unsubscribe during a refresh.
 const cancelled=service.subscribeSummaryPage({signal:controller.signal},req,'sidebarRows',{onSnapshot:()=>{},onError:()=>{}});
 await vi.waitFor(()=>expect(integration.read).toHaveBeenCalledTimes(1));
 controller.abort();await expect(cancelled).rejects.toMatchObject({code:'CANCELLED'});
 response.resolve(page([row('a','running')]));(await watching).unsubscribe();
 const values:Conversation[]=[];const selected=await service.subscribeConversationSummary({}, {...req,conversationId:'a'},{onSnapshot:v=>values.push(v.data),onError:()=>{}});
 expect(integration.read).toHaveBeenCalledTimes(2);expect(values.at(-1)?.executionState).toBe('idle');selected.unsubscribe();
});
it('does not revive a page owner after unsubscribe during refresh',async()=>{
 const response=deferred<unknown>();let count=0;
 const {service,integration}=setup(async(_scope,kind)=>kind==='conversationSummary'?row('a','idle'):++count===1?page([row('a','running')]):response.promise);
 vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']});
 const sidebar=await service.subscribeSummaryPage({},req,'sidebarRows',{onSnapshot:()=>{},onError:()=>{}});
 integration.sink!.summaryInvalidated!(testScope);await vi.advanceTimersByTimeAsync(5000);sidebar.unsubscribe();
 response.resolve(page([row('a','running')]));await Promise.resolve();await Promise.resolve();
 const values:Conversation[]=[];const selected=await service.subscribeConversationSummary({}, {...req,conversationId:'a'},{onSnapshot:v=>values.push(v.data),onError:()=>{}});
 expect(integration.read.mock.calls.filter(([,kind])=>kind==='conversationSummary')).toHaveLength(1);
 expect(values.at(-1)?.executionState).toBe('idle');selected.unsubscribe();
});

it('invalidates the remaining page and selected reader when a shared refresh fails after its first owner leaves',async()=>{
 const refresh=deferred<unknown>();let reads=0;
 const {service,integration}=setup(async()=>++reads===1?page([row('a','running')]):refresh.promise.then(()=>{throw Error('offline');}));
 vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']});
 const observe=()=>service.subscribeSummaryPage({},req,'sidebarRows',{onSnapshot:()=>{},onError:()=>{}});
 const [one,two]=await Promise.all([observe(),observe()]);
 const values:Conversation[]=[];const selected=await service.subscribeConversationSummary({}, {...req,conversationId:'a'},{onSnapshot:v=>values.push(v.data),onError:()=>{}});
 integration.sink!.summaryInvalidated!(testScope);await vi.advanceTimersByTimeAsync(5000);
 one.unsubscribe();refresh.resolve(undefined);await vi.advanceTimersByTimeAsync(0);
 expect(values.at(-1)?.executionState).toBe('unknown');
 selected.unsubscribe();two.unsubscribe();
});

it('keeps a transient initial read failure subscribed and consumes later sidebar recovery without polling',async()=>{
 let first=true;
 const {service,integration}=setup(async(_scope,kind)=>{
  if(first){first=false;throw Object.assign(new Error('timeout'),{code:'TIMEOUT'});}
  return kind==='sidebarRows'?page([row('a','idle')]):row('a','idle');
 });
 // Production integrations report typed BusinessError instances.
 const {BusinessError}=await import('./common');
 integration.read.mockImplementationOnce(async()=>{first=false;throw new BusinessError('TIMEOUT','timeout');});
 vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']});
 const values:Conversation[]=[],errors=vi.fn();
 const selected=await service.subscribeConversationSummary({}, {...req,conversationId:'a'},{onSnapshot:v=>values.push(v.data),onError:errors});
 expect(errors).toHaveBeenCalledTimes(1);expect(values).toEqual([]);
 await vi.advanceTimersByTimeAsync(60000);expect(integration.read).toHaveBeenCalledTimes(1);
 const sidebar=await service.subscribeSummaryPage({},req,'sidebarRows',{onSnapshot:()=>{},onError:()=>{}});
 expect(values.at(-1)?.executionState).toBe('idle');
 expect(integration.read).toHaveBeenCalledTimes(2);
 selected.unsubscribe();sidebar.unsubscribe();
});
it('retires the owner when the initial exact read is denied',async()=>{
 const {BusinessError}=await import('./common');
 const {service}=setup(async()=>{throw new BusinessError('FORBIDDEN','revoked');});
 await expect(service.subscribeConversationSummary({}, {...req,conversationId:'a'},{onSnapshot:()=>{},onError:()=>{}})).rejects.toMatchObject({code:'FORBIDDEN'});
 expect((service as any).summaries.activeOwners.size).toBe(0);
 expect((service as any).summaries.owners.size).toBe(0);
 expect((service as any).summaries.entries.size).toBe(0);
});
it('requires a fresh observer after the authorization generation changes',async()=>{
 const {service,integration}=setup(async()=>row('a','running'));
 let generation='one';Object.assign(integration,{scopeGeneration:()=>generation});
 vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']});
 const values:Conversation[]=[],errors=vi.fn();
 await service.subscribeConversationSummary({}, {...req,conversationId:'a'},{onSnapshot:v=>values.push(v.data),onError:errors});
 generation='two';integration.sink!.summaryInvalidated!(testScope);await vi.advanceTimersByTimeAsync(5000);
 expect(errors).toHaveBeenCalledWith(expect.objectContaining({code:'FORBIDDEN'}));
 expect(values).toHaveLength(1);expect((service as any).summaries.activeOwners.size).toBe(0);
});

async function relaySummaryFixture(failure: unknown) {
  const {ProductionIntegration}=await import('../../integrate/gateway/production-integration');
  const production=new ProductionIntegration({authCode:'synthetic'},{clientId:'synthetic'});
  const relayRequest=vi.fn(async(request:{data:{payload:{id:string}}})=>{
    if(relayRequest.mock.calls.length===1)throw failure;
    return {status:'completed',data:{jsonrpc:'2.0',id:request.data.payload.id,result:{
      conversation:{id:'a',name:'a',conversationRole:'primary',executionState:'idle',status:'ready'},
    }}};
  });
  Object.assign(production,{targets:new Map([[testScope.runtimeId,{scope:testScope,target:'machine',session:'session',agents:[]}]]),messages:{relayRequest}});
  const fixture=setup((scope,kind,params)=>production.read(scope as typeof testScope,kind as 'conversationSummary',params));
  return {...fixture,relayRequest,production};
}
it.each([['RESPONSE_TIMEOUT','TIMEOUT'],['ACCEPT_TIMEOUT','TIMEOUT'],['PEER_OFFLINE','RUNTIME_OFFLINE']] as const)
('keeps actual %s from the production RPC subscribed and recovers on summary invalidation',async(code,expected)=>{
 const {RelayError}=await import('../../integrate/agentim/relay/errors');
 const {service,integration,relayRequest}=await relaySummaryFixture(new RelayError({code,message:'private transport details',acceptance:'unknown',execution:'unknown'}));
 const values:Conversation[]=[],errors=vi.fn();
 vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']});
 const selected=await service.subscribeConversationSummary({}, {...req,conversationId:'a'},{onSnapshot:v=>values.push(v.data),onError:errors});
 expect(errors).toHaveBeenCalledWith(expect.objectContaining({code:expected,outcome:'unknown',retryable:true}));
 expect(errors.mock.calls[0][0].message).not.toContain('private');
 await vi.advanceTimersByTimeAsync(60000);expect(relayRequest).toHaveBeenCalledTimes(1);
 integration.sink!.summaryInvalidated!(testScope);await vi.advanceTimersByTimeAsync(500);
 expect(relayRequest).toHaveBeenCalledTimes(2);expect(values.at(-1)?.executionState).toBe('idle');
 selected.unsubscribe();
});
it.each(['spoofed','unauthorized','unknown'] as const)('retires rather than retries a %s transport failure',async kind=>{
 const {RelayError}=await import('../../integrate/agentim/relay/errors');
 const failure=kind==='spoofed'?Object.assign(new Error('private'),{code:'RESPONSE_TIMEOUT'})
   :new RelayError({code:kind==='unauthorized'?'UNAUTHORIZED':'INTERNAL_ERROR',message:'private'});
 const {service,relayRequest}=await relaySummaryFixture(failure);
 await expect(service.subscribeConversationSummary({}, {...req,conversationId:'a'},{onSnapshot:()=>{},onError:()=>{}})).rejects.toMatchObject({code:'PROTOCOL_ERROR'});
 expect(relayRequest).toHaveBeenCalledTimes(1);
 expect((service as any).summaries.activeOwners.size).toBe(0);
});

it('keeps the original Relay outcome facts on the write RPC path',async()=>{
 const {RelayError}=await import('../../integrate/agentim/relay/errors');
 const failure=new RelayError({code:'RESPONSE_TIMEOUT',acceptance:'accepted',execution:'unknown'});
 const {production}=await relaySummaryFixture(failure);
 await expect((production as any).rpc({scope:testScope,target:'machine',session:'session',agents:[]},
   'gateway.cancelConversationTurn',{conversationId:'a',turnId:'turn'})).rejects.toBe(failure);
});
