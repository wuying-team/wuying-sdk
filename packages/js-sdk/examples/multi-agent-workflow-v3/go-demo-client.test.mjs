import {test} from 'node:test';
import {webcrypto} from 'node:crypto';
if(!globalThis.crypto)globalThis.crypto=webcrypto;
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {GoDemoClient} from './go-demo-client.mjs';
const manifest=JSON.parse(await fs.readFile(new URL('../../../go-sdk/mobile/api.json',import.meta.url),'utf8'));
class Socket {
 readyState=0;bufferedAmount=0;listeners=new Map();sent=[];handler;
 constructor(){queueMicrotask(()=>{this.readyState=1;this.emit('open',{})})}
 addEventListener(name,fn){this.listeners.set(name,[...(this.listeners.get(name)||[]),fn])}
 emit(name,value){for(const fn of this.listeners.get(name)||[])fn(value)}
 reply(frame){this.emit('message',{data:JSON.stringify(frame)})}
 send(raw){const frame=JSON.parse(raw);this.sent.push(frame);if(frame.type==='init')queueMicrotask(()=>this.reply({id:'init',type:'ready',protocol:'wuying-demo-go-v1',manifest}));else this.handler?.(frame)}
 close(){this.readyState=3;this.emit('close',{})}
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function fixture(t){const socket=new Socket();const client=await GoDemoClient.connect({authCode:'fixture'}, {},{url:'ws://127.0.0.1:30139/examples/multi-agent-workflow-v3/api/go/ws',socketFactory:()=>socket});t.after(()=>client.close());return {socket,client}}
const event=(id,kind,data,terminal=false)=>({id,event:{kind,data,terminal}});
test('all seven builders expose the current generated methods',async t=>{
 const {client}=await fixture(t);const titles={agent:'Agent',conversation:'Conversation',attachment:'Attachment',workspace:'Workspace',skill:'Skill',runtime:'Runtime',credit:'Credit'};let count=0;
 for(const [prefix,title]of Object.entries(titles)){const manager=await client['build'+title+'Manager']({});for(const method of manifest.methods.filter(m=>m.name.startsWith(prefix+'.'))){assert.equal(typeof manager[method.name === 'agent.getDownloadURL' ? 'getDownloadUrl' : method.name.split('.')[1]],'function');count++}}
 assert.equal(count,96);assert.equal('buildModelManager' in client,false);
});
test('unary preserves mutation identity, Int64 strings and errors without replay',async t=>{
 const {socket,client}=await fixture(t);const api=await client.buildConversationManager({});
 socket.handler=f=>{if(f.type==='start')queueMicrotask(()=>socket.reply(event(f.id,'result',{revision:'9223372036854775807'},true)))};
 const value=await api.respondQuestion({}, {runtimeId:'r',conversationId:'c',interactionId:'q',expectedVersion:'9223372036854775807',answer:{skip:true}},{mutationId:'stable'});
 assert.equal(value.revision,'9223372036854775807');assert.deepEqual(socket.sent.at(-1).envelope.options,[{mutationId:'stable'}]);
 socket.handler=f=>{if(f.type==='start')queueMicrotask(()=>socket.reply({id:f.id,event:{kind:'error',terminal:true,error:{code:'TIMEOUT',outcome:'unknown',retryable:false,traceId:'trace'}}}))};
 await assert.rejects(api.renameConversation({}, {runtimeId:'r',conversationId:'c',name:'new'}),e=>e.code==='TIMEOUT'&&e.outcome==='unknown'&&e.traceId==='trace');
 assert.equal(socket.sent.filter(f=>f.type==='start').length,2);
});
test('observe waits for first snapshot, keeps no lifetime deadline, and unsubscribes silently',async t=>{
 const {socket,client}=await fixture(t);const api=await client.buildRuntimeManager({});let calls=0,errors=0;
 socket.handler=f=>{if(f.type==='start')queueMicrotask(()=>socket.reply(event(f.id,'snapshot',{data:[],projection:{coverage:'complete'}},false)))};
 const sub=await api.subscribeRuntimes({timeout:20},{onSnapshot(){calls++},onError(){errors++}});
 const start=socket.sent.find(f=>f.type==='start');assert.deepEqual(start.envelope,{request:{}});assert.equal(start.timeoutMillis,0);
 sub.unsubscribe();socket.reply(event(start.id,'snapshot',{data:['late']},false));await tick();assert.equal(calls,1);assert.equal(errors,0);assert.equal(socket.sent.at(-1).type,'cancel');assert.equal(client.pending.size,0);
});
test('AbortSignal stops only local waiting and rejects before send when already aborted',async t=>{
 const {socket,client}=await fixture(t);const api=await client.buildCreditManager({});const controller=new AbortController();
 const pending=api.describeCreditUsageInfo({signal:controller.signal},{usageType:'User'});await tick();controller.abort();
 await assert.rejects(pending,e=>e.code==='CANCELLED'&&e.outcome==='unknown');assert.equal(socket.sent.at(-1).type,'cancel');
 const previous=socket.sent.length;await assert.rejects(api.describeCreditUsageInfo({signal:controller.signal},{usageType:'User'}),e=>e.outcome==='not_started');assert.equal(socket.sent.length,previous);
});
test('Blob bytes and MIME use the existing staging ABI',async t=>{
 const {socket,client}=await fixture(t);const api=await client.buildAttachmentManager({});
 socket.handler=f=>{if(f.type==='start')queueMicrotask(()=>socket.reply(event(f.id,'result',{attachmentId:'a'},true)))};
 await api.stageAttachment({}, {runtimeId:'r',conversationId:'c',name:'file.bin',file:new Blob([new Uint8Array([0,255,128])],{type:'application/octet-stream'})});
 const frame=socket.sent.at(-1);assert.deepEqual([...Buffer.from(frame.data,'base64')],[0,255,128]);assert.equal(frame.envelope.request.mime,'application/octet-stream');assert.equal(Object.hasOwn(frame.envelope.request,'file'),false);
});
test('stream acceptance/chunks/completion and remote cancel use the accepted turn identity',async t=>{
 const {socket,client}=await fixture(t);const api=await client.buildConversationManager({});
 socket.handler=f=>{if(f.type==='start'&&f.method==='conversation.sendMessageStream')queueMicrotask(()=>socket.reply(event(f.id,'accepted',{runtimeId:'r',conversationId:'c',turnId:'turn'},false)));else if(f.type==='start')queueMicrotask(()=>socket.reply(event(f.id,'result',{state:'requested'},true)))};
 const stream=api.sendMessageStream({}, {runtimeId:'r',conversationId:'c',text:'fixture',clientCommandId:'stable'});await stream.accepted;assert.deepEqual(await stream.cancel({}),{state:'requested'});
 const stop=socket.sent.at(-1);assert.equal(stop.method,'conversation.cancelTurn');assert.deepEqual(stop.envelope.request,{runtimeId:'r',conversationId:'c',turnId:'turn'});
 const id=socket.sent.find(f=>f.method==='conversation.sendMessageStream').id;
 socket.reply(event(id,'chunk',{kind:'turn',turn:{state:'completed'}},false));socket.reply(event(id,'completed',{state:'completed'},true));
 const chunks=[];for await(const chunk of stream)chunks.push(chunk);assert.equal(chunks.length,1);assert.equal((await stream.result).state,'completed');assert.equal(client.pending.size,0);
});
test('stream iterator return cancels local wait and never issues remote turn cancellation',async t=>{
 const {socket,client}=await fixture(t);const api=await client.buildConversationManager({});
 const stream=api.sendMessageStream({}, {runtimeId:'r',conversationId:'c',text:'fixture'});await tick();await stream[Symbol.asyncIterator]().return();
 await assert.rejects(stream.result,e=>e.code==='CANCELLED');assert.equal(socket.sent.filter(f=>f.method==='conversation.cancelTurn').length,0);assert.equal(socket.sent.at(-1).type,'cancel');
});
test('message subscription callback and close release pending work',async t=>{
 const {socket,client}=await fixture(t);const api=await client.buildConversationManager({});let state;
 socket.handler=f=>{if(f.type==='start')queueMicrotask(()=>socket.reply(event(f.id,'snapshot',{data:[]},false)))};
 const sub=await api.subscribeMessages({}, {runtimeId:'r',conversationId:'c'},{onSnapshot:value=>{state=value},onError:assert.fail});const start=socket.sent.at(-1);
 socket.reply(event(start.id,'snapshot',{phase:'syncing'},false));assert.deepEqual(state,{phase:'syncing'});sub.unsubscribe();await client.close();assert.equal(client.pending.size,0);await assert.rejects(client.buildCreditManager({}),e=>e.code==='CLIENT_CLOSED');
});
test('timeout and transport loss preserve unknown and never retry',async t=>{
 const {socket,client}=await fixture(t);const api=await client.buildCreditManager({});
 await assert.rejects(api.describeCreditUsageInfo({timeout:5},{usageType:'User'}),e=>e.code==='TIMEOUT'&&e.outcome==='unknown');
 const promise=api.describeCreditUsageInfo({}, {usageType:'User'});await tick();socket.emit('close',{});await assert.rejects(promise,e=>e.code==='TRANSPORT_ERROR'&&e.outcome==='unknown');assert.equal(socket.sent.filter(f=>f.type==='start').length,2);
});
test('browser initialization cannot supply endpoint, file path or AK/SK',async()=>{
 for(const cfg of [{dataPath:'/tmp/unsafe'},{salesEndpoint:'https://fixture.invalid'},{accessKeyID:'fixture'}])await assert.rejects(GoDemoClient.connect({authCode:'fixture'},cfg,{url:'ws://127.0.0.1:30139/ws',socketFactory:()=>new Socket()}),e=>e.code==='INVALID_ARGUMENT');
});

test('slow stream consumers hit a bounded queue and stop local work',async t=>{
 const {socket,client}=await fixture(t);const api=await client.buildConversationManager({});const stream=api.sendMessageStream({}, {runtimeId:'r',conversationId:'c',text:'fixture'});await tick();const id=socket.sent.at(-1).id;
 socket.reply(event(id,'accepted',{runtimeId:'r',conversationId:'c',turnId:'t'},false));await stream.accepted;
 for(let n=0;n<300;n++)socket.reply(event(id,'chunk',{kind:'message',sequence:String(n)},false));
 await assert.rejects(stream.result,e=>e.code==='CALLBACK_OVERFLOW'&&e.outcome==='unknown');assert.equal(socket.sent.at(-1).type,'cancel');assert.equal(client.pending.size,0);
});


test('existing cloud file demo getDownloadUrl uses the Go getDownloadURL wire method',async t=>{
 const {socket,client}=await fixture(t);const api=await client.buildAgentManager({});
 socket.handler=f=>{if(f.type==='start')queueMicrotask(()=>socket.reply(event(f.id,'result',{url:'https://fixture.invalid/download'},true)))};
 assert.equal((await api.getDownloadUrl({}, {regionId:'region',wyDriveId:'drive',fileId:'file'})).url,'https://fixture.invalid/download');
 assert.equal(socket.sent.at(-1).method,'agent.getDownloadURL');
 assert.deepEqual(socket.sent.at(-1).envelope.request,{regionId:'region',wyDriveId:'drive',fileId:'file'});
});

test('message subscription rejects a Go setup failure before subscription readiness',async t=>{
 const {socket,client}=await fixture(t);const api=await client.buildConversationManager({});
 socket.handler=f=>{if(f.type==='start')queueMicrotask(()=>socket.reply({id:f.id,event:{kind:'error',terminal:true,error:{code:'INVALID_ARGUMENT',outcome:'not_started',retryable:false}}}))};
 await assert.rejects(api.subscribeMessages({}, {runtimeId:'',conversationId:'c'},{onSnapshot(){},onError:assert.fail}),e=>e.code==='INVALID_ARGUMENT');assert.equal(client.pending.size,0);
});
