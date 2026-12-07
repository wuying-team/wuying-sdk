import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GatewayRelayDemoClient, olderMessageCursor, continueInEpoch, isConfirmedOperation } from './client.mjs';
const response = (request, result) => ({ status: 'completed', data: { jsonrpc: '2.0', id: request.requestId, result } });
test('create passes canonical AG group contract and stable caller IDs', async () => {
  const api = new GatewayRelayDemoClient({ request: async r => {
    assert.equal(r.targetUserId, 'desktop'); assert.equal(r.timeoutPolicy, 'continue');
    assert.equal(r.persist, false); assert.equal(r.data.params.schemaVersion, 1);
    assert.deepEqual(r.data.params.group, {coordinatorAgentId:'ag-1', members:[{agentId:'ag-1'}]});
    assert.equal(r.data.params.conversationId,'conv'); assert.equal(r.requestId,'stable');
    return response(r,{conversation:{id:'conv'}});
  } }, 'desktop');
  assert.deepEqual(await api.createConversation('ag-1','title','conv',{requestId:'stable'}),{conversation:{id:'conv'}});
});
test('RPC mismatches and business errors reject; never treat ACK as success', async () => {
  for (const data of [{jsonrpc:'2.0',id:'other',result:[]},{jsonrpc:'2.0',id:'id',error:{code:403}}, {jsonrpc:'2.0',id:'id',error:null}, {jsonrpc:'2.0',id:'id',error:false},null]) {
    const api = new GatewayRelayDemoClient({ request:async()=>({status:'completed',data}) },'desktop');
    await assert.rejects(api.listAgents({requestId:'id'}));
  }
});
test('send carries durable AG idempotency and never retries unknown writes', async () => {
  let calls=0;
  const api=new GatewayRelayDemoClient({request:async r=>{
    calls++; assert.equal(r.data.params.idempotencyKey,'message'); assert.equal(r.data.params.clientUserMessageId,'message');
    throw Object.assign(new Error('timeout'),{code:'RESPONSE_TIMEOUT'});
  }},'desktop');
  await assert.rejects(api.sendMessage('conv','hello','message')); assert.equal(calls,1);
});
test('query uses AG RPC history, not Relay history; preserves cursor',async()=>{
  const api=new GatewayRelayDemoClient({request:async r=>{
    assert.equal(r.data.method,'gateway.listConversationMessages'); assert.equal(r.data.params.cursor,'opaque');
    return response(r,{messages:[],pageInfo:{nextCursor:'next'}});
  }},'desktop');
  assert.equal((await api.listMessages('conv','opaque')).pageInfo.nextCursor,'next');
});
test('invalid agent and session lists fail visibly',async()=>{
  const api=new GatewayRelayDemoClient({request:async r=>response(r,{})},'desktop');
  await assert.rejects(api.listAgents()); await assert.rejects(api.listConversations('ag'));
});

test('older history follows AG prevCursor, not forward cursor',()=>{
  assert.equal(olderMessageCursor({pageInfo:{prevCursor:'older',nextCursor:'newer'}}),'older');
  assert.equal(olderMessageCursor({pageInfo:{nextCursor:'newer'}}),undefined);
});
test('late create-list completion cannot select an old conversation after reconnect',async()=>{
  let epoch=1, release, selected=false;
  const pending=continueInEpoch(1,()=>epoch,()=>new Promise(resolve=>{release=resolve}),()=>{selected=true});
  epoch=2; release(); await pending; assert.equal(selected,false);
});

test('reconcile requires a correlated successful Relay and RPC result',()=>{
  const good={requestId:'id',lookup:'found',execution:'succeeded',result:{requestId:'id',status:'completed',data:{jsonrpc:'2.0',id:'id',result:{}}}};
  assert.equal(isConfirmedOperation(good,'id'),true);
  for(const patch of [{lookup:'unknown_or_expired'},{execution:'unknown'},{requestId:'other'},{result:{...good.result,status:'failed'}},{result:{...good.result,requestId:'other'}},{result:{...good.result,data:{...good.result.data,error:{code:403}}}}]) {
    assert.equal(isConfirmedOperation({...good,...patch},'id'),false);
  }
});
