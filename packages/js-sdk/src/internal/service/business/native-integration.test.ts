import { afterEach, expect, it, vi } from 'vitest';
import { NativeProjection, nativePayload, nativeEntityKey } from './native-projection';
import { ProductionIntegration } from '../../integrate/gateway/production-integration';
import { BusinessError } from './common';
import { AgMessageError } from '../../integrate/agentim/message/errors';
import { testScope } from './test-fixture';
import { IDBFactory } from 'fake-indexeddb';
import { Service } from './service';
import { ConversationManager } from '../../../manager/conversation-manager';
import { AttachmentManager } from '../../../manager/attachment-manager';
import { agOutboxType } from './agmessage-envelope';
import { sha256Hex } from '../../integrate/agentim/message/canonical';
import { RelayError } from '../../integrate/agentim/relay/errors';
import type { Logger } from '../../../config';
const mock = vi.hoisted(() => ({ options: undefined as any, receiver: undefined as any, asyncReceiver:undefined as any, relayError:undefined as any, delivery: undefined as any, received: undefined as any, messageStatus: undefined as any, requests: [] as any[], clients: 0, groupPending: false, holdOpen: false, releaseOpen: undefined as undefined | (()=>void), localGroupUnknown:false, holdGroupGet: false, releaseGroupGet: undefined as undefined | (()=>void), failTarget: '', rpcErrorCode: '', agents: [] as any[] }));
vi.mock('../../integrate/agentim/message/client', () => ({ AgMessageClient: class {
 constructor(options: any) { mock.clients++; mock.options=options; }
 onDelivery(fn: any) { mock.delivery = fn; return () => {}; }
 onReceived(fn: any) { mock.received = fn; return () => {}; }
 onColdGroupUpdate() { return () => {}; }
 subscribeGroupSyncStates() { return () => {}; }
 onInitialSyncProgress() { return () => {}; }
 groups = new Map<string,any>();
 listGroupSyncStates() { return [...this.groups.values()]; }
 async listDirectoryPage(q:any) { const g={groupId:'agv_'+q.conversationId,conversationId:q.conversationId,controllerUserId:q.controllerUserId,membershipGeneration:1,status:'ready',state:'deferred',targetSeq:'0',receivedSeq:'0',appliedSeq:'0',hasUpdates:false}; if(!this.groups.has(g.groupId))this.groups.set(g.groupId,g);return {groups:[this.groups.get(g.groupId)],hasMore:false,nextCursor:null}; }
 async syncGroup(id:string) { this.groups.get(id).state='ready'; }
 getGroupSyncState(id:string) { return this.groups.get(id); }
 getInitialSyncProgress() { return {discoveryComplete:true}; }
 onError() { return () => {}; }
 onRelayError(fn:any) {mock.relayError=fn;return () => {};}
 onRelayLateResponse() { return () => {}; }
 onRelayRequest(fn: any) { mock.receiver = fn; }
 onRelayMessage(fn:any) {mock.asyncReceiver=fn;}
 onStatus(fn: any) { mock.messageStatus = fn; if (!mock.groupPending) queueMicrotask(()=>fn({link:'group_message',state:'ready'})); return () => {}; }
 linkState() { return 'ready'; }
 async connect() { if (mock.groupPending) await new Promise(()=>{}); } async close() {}
 async verifiedConversationId(_groupId:string) { return mock.localGroupUnknown ? undefined : 'c'; }
 async getGroup({groupId}: any) { if(mock.holdGroupGet) await new Promise<void>(resolve=>{mock.releaseGroupGet=resolve}); return {groupId,conversationId:'c',status:'ready'}; }
 async relayRequest(req: any) { mock.requests.push(req);if(req.targetUserId===mock.failTarget)throw new Error('unreachable'); if(req.data.op==='open' && mock.holdOpen) await new Promise<void>(resolve=>{mock.releaseOpen=resolve}); const p=req.data.payload; const q=p?.params??{}; const result=p?.method==='gateway.listAgents'?mock.agents:p?.method==='gateway.newSession'?{conversation:{id:q.conversationId}}:['gateway.addConversationMember','gateway.updateConversationMember','gateway.removeConversationMember'].includes(p?.method)?{id:q.memberId}:p?.method==='gateway.sendMessage'?{turnId:'turn',messageId:'agent-message',conversationMessage:{id:'user-message'}}:{}; return {status:'completed',data:req.data.op==='open'?{kind:'connected',body:{gatewayCascade:{instanceId:'install'}}}:mock.rpcErrorCode?{jsonrpc:'2.0',id:p.id,error:{code:-32000,message:'rejected',data:{code:mock.rpcErrorCode}}}:{jsonrpc:'2.0',id:p.id,result}}; }
} }));
const all: Service[]=[];
it('decodes Gateway failures with result:null without hiding their business error',()=>{
 const integration=production();
 const decode=(integration as unknown as {decodeRPC:(reply: any,id:string)=>unknown}).decodeRPC.bind(integration);
 const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
 const error={code:-32002,message:'private rejection details',data:{code:'conflict'}};
 for(const data of [{jsonrpc:'2.0',id:'request',error}, {jsonrpc:'2.0',id:'request',result:null,error}]) {
  expect(()=>decode({status:'completed',data},'request')).toThrowError(expect.objectContaining({code:'CONFLICT',outcome:'confirmed'}));
 }
 expect(JSON.stringify(warn.mock.calls)).not.toContain('private rejection details');
 expect(decode({status:'completed',data:{jsonrpc:'2.0',id:'request',result:{ok:true}}},'request')).toEqual({ok:true});
 for(const data of [
  {jsonrpc:'2.0',id:'wrong',result:null,error},
  {jsonrpc:'2.0',id:'request',result:{ok:true},error},
  {jsonrpc:'2.0',id:'request',result:null,error:null},
  {jsonrpc:'2.0',id:'request',result:null,error:{message:'malformed'}},
  {jsonrpc:'2.0',id:'request'},
 ]) expect(()=>decode({status:'completed',data},'request')).toThrowError(expect.objectContaining({code:'PROTOCOL_ERROR'}));
 expect(()=>decode({status:'failed',data:{jsonrpc:'2.0',id:'request',result:null,error}},'request')).toThrowError(expect.objectContaining({code:'PROTOCOL_ERROR'}));
 warn.mockRestore();
});
it('logs bounded delivery failure metadata without message content', () => {
 const integration=production();
 const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
 const error=new AgMessageError({code:'INTERNAL',message:'durable handler failed for group group-1 seq 42; appliedSeq is blocked',groupId:'group-1',cause:new BusinessError('SYNC_NOT_READY','private message content')});
 const report=(integration as unknown as {reportMessageError:(error:AgMessageError)=>void}).reportMessageError.bind(integration);
 for(let i=0;i<12;i++)report(error);
 expect(warn).toHaveBeenCalledTimes(2);
 const entries=warn.mock.calls.map(([line])=>String(line));
 expect(entries[0]).toContain('"stage":"apply_durable"');
 expect(entries[0]).toContain('"causeCode":"SYNC_NOT_READY"');
 expect(entries[0]).toContain('"seq":"42"');
 expect(entries[1]).toContain('"attempt":10');
 expect(entries.join(' ')).not.toContain('private message content');
 report(new AgMessageError({code:'INTERNAL',message:'durable handler failed for group group-2 seq 7; appliedSeq is blocked',groupId:'group-2',cause:new BusinessError('PROTOCOL_ERROR','Same entity version has different content')}));
 expect(warn.mock.calls[2][0]).toContain('"causeReason":"entity_version_conflict"');
});
function production() {
 const p=new ProductionIntegration({loginToken:'test',sessionId:'s',endUserId:'u'},{clientId:'c'});
 vi.spyOn(p.authentication,'runtimeData').mockImplementation(async (runtimeId,dataType)=>({runtimeId,schemaVersion:'1',dataVersion:dataType==='agent.list'?'1':'2',payload:dataType==='agent.list'?{schemaVersion:'1',dataType,agents:[]}:{schemaVersion:'1',dataType,models:[]}}));
 return p;
}
afterEach(async()=>{for(const s of all.splice(0))await s.close();vi.restoreAllMocks();mock.requests=[];mock.asyncReceiver=undefined;mock.relayError=undefined;mock.clients=0;mock.groupPending=false;mock.holdOpen=false;mock.releaseOpen=undefined;mock.holdGroupGet=false;mock.localGroupUnknown=false;mock.releaseGroupGet=undefined;mock.failTarget='';mock.rpcErrorCode='';mock.agents=[];mock.delivery=undefined;mock.received=undefined;mock.messageStatus=undefined;});
const row = (id:number,p:object) => ({ ID:id,Source:'store',DataType:'conversation',EntityKey:'c',Payload:JSON.stringify({op:'upsert',conversation_id:'c',conversation_role:'group',deleted_at:'0',last_activity_at:'1',...p}) });
it('projects decimal zero deletion markers and preserves raw rows', () => {
 const wire=row(1,{}), before=JSON.stringify(wire);
 const view=new NativeProjection().decode([{table:'native_outbox',key:'c',version:'1',data:wire}],testScope);
 expect(view.conversations.map(c=>c.conversationId)).toEqual(['c']);expect(JSON.stringify(wire)).toBe(before);
 expect(new NativeProjection().decode([{table:'native_outbox',key:'c',version:'2',data:row(2,{deleted_at:'2'})}],testScope).conversations).toEqual([]);
});
it('reads AG persisted group policy and coordinator model without claiming provider application', () => {
 const conversation=row(1,{model:'',permission_preset:'ask',group_config_revision:'7'});
 const member={ID:2,Source:'store',DataType:'conversation_member',EntityKey:'member',RootConversationID:'c',Payload:JSON.stringify({op:'upsert',conversation_id:'c',root_conversation_id:'c',member_id:'member',agent_identity_id:'agent',identity_name:'Auto',role:'coordinator',status:'active',removed_at:'0',model:'qwen-plus'})};
 const view=new NativeProjection().decode([conversation,member].map((wire,i)=>({table:'native_outbox',key:nativeEntityKey(wire),version:String(i+1),data:wire})),testScope);
 expect(view.configs).toMatchObject([{conversationId:'c',desired:{modelId:'qwen-plus',permissionPreset:'ask'},writeVersion:'7',application:'unknown'}]);
 expect(view.members).toMatchObject([{memberId:'member',modelId:'qwen-plus',writeVersion:'7'}]);
});
it('derives a single-conversation config write version from AG-owned desired fields',()=>{
 const wire=row(1,{conversation_role:'primary',model:'provider/model',permission_preset:'ask'});
 const view=new NativeProjection().decode([{table:'native_outbox',key:'single',version:'1',data:wire}],testScope);
 expect(view.configs[0].writeVersion).toBe('cfg:'+sha256Hex(new TextEncoder().encode('provider/model\0ask')));
 expect(view.conversations[0].capabilities.configure.supported).toBe(true);
});
it('does not advertise config edits for voice calls or unversioned groups',()=>{
 for(const p of [{conversation_role:'primary',conversation_kind:'voice_call'}, {conversation_role:'group'}]) {
  const view=new NativeProjection().decode([{table:'native_outbox',key:'c',version:'1',data:row(1,p)}],testScope);
  expect(view.conversations[0].capabilities.configure.supported).toBe(false);
 }
});
it('only offers AG-marked active primary agents as group coordinators',()=>{
 const agents=[{id:'primary',displayName:'Auto',enabled:true,available:true,routing:{role:'primary'}},{id:'profile',displayName:'Qoder',enabled:true,available:true},{id:'offline',displayName:'Other',enabled:true,available:false,routing:{role:'primary'}}];
 const view=new NativeProjection().decode([{table:'agent_catalog',key:'runtime',version:'1',data:{agents}}],testScope);
 expect(view.agents.map(a=>[a.agentId,a.capabilities.group.supported])).toEqual([['primary',true],['profile',false],['offline',false]]);
});
it('uses Gateway product membership and RuntimeData enrichment without exposing inventory-only instances',()=>{
 const view=new NativeProjection().decode([
  {table:'agent_catalog',key:testScope.runtimeId,version:'1',data:{agents:[{id:'primary',enabled:true,available:true,routing:{role:'primary'}},{id:'relay-only',enabled:true,available:true,routing:{role:'primary'}}]}},
  {table:'runtime_agent_catalog',key:testScope.runtimeId,version:'7',data:{agents:[{agentInstanceId:'primary',name:'Auto',enabled:true,probeStatus:'available',routingRole:'primary'},{agentInstanceId:'offline',name:'Other',enabled:true,probeStatus:'unreachable',routingRole:'primary'}]}},
  {table:'runtime_model_catalog',key:testScope.runtimeId,version:'8',data:{models:[{agentId:'primary',modelId:'qwen-max',name:'Qwen Max',enabled:true}]}}
 ],testScope);
 expect(view.agents.map(a=>[a.agentId,a.capabilities.group.supported])).toEqual([['primary',true],['relay-only',true]]);
 expect(view.modelCatalogReady).toBe(true);
 expect(view.models).toMatchObject([{agentId:'primary',modelId:'qwen-max',name:'Qwen Max',available:true}]);
});
it('excludes hooks and child instances, preserves not-installed status and keeps the selected primary',()=>{
 const agents=[
  {id:'primary',name:'Auto',type:'genericws',bizType:'builtin',enabled:true,available:true,routing:{role:'primary'}},
  {id:'codex',type:'acp',bizType:'standard',enabled:true,available:true},
  {id:'missing',type:'acp',bizType:'standard',enabled:true,available:false,probeStatus:'not_installed'},
  {id:'hook',type:'hook',enabled:true,available:true},
  {id:'child',type:'genericws',subAgentId:'main-group',enabled:true,available:true},
 ];
 const inventory=[{agentInstanceId:'other-primary',name:'Auto',adapterType:'genericws',enabled:true,probeStatus:'available'},
  {agentInstanceId:'codex',adapterType:'acp',enabled:true,probeStatus:'available'}];
 const rows=[{table:'agent_catalog',key:testScope.runtimeId,version:'1',data:{agents}},
  {table:'runtime_agent_catalog',key:testScope.runtimeId,version:'2',data:{agents:inventory}}];
 const view=new NativeProjection().decode(rows,testScope);
 expect(view.agents.map(a=>a.agentId)).toEqual(['primary','codex','missing']);
 expect(view.agents[0].category).toBe('primary');
 expect(view.agents[2]).toMatchObject({probeStatus:'not_installed',availability:'unavailable'});
 rows[0].data.agents=[];
 expect(new NativeProjection().decode(rows,testScope).agents).toEqual([]);
});
it('uses AG provider-qualified model selection IDs and deduplicates equivalent choices',()=>{
 const view=new NativeProjection().decode([{table:'runtime_model_catalog',key:testScope.runtimeId,version:'9',data:{models:[
  {agentId:'agent',provider:'qwen',modelId:'max',name:'Qwen Max',enabled:true},
  {agentId:'agent',provider:'qwen',modelId:'qwen/max',name:'Duplicate',enabled:true},
  {agentId:'agent',provider:'other',modelId:'max',name:'Other Max',enabled:true},
 ]}}],testScope);
 expect(view.models.map(m=>m.modelId)).toEqual(['qwen/max','other/max']);
});
it('deduplicates delta/final by source entity and validates known data only',()=>{
 expect(nativeEntityKey({...row(1,{}),DataType:'text_delta'})).toBe(nativeEntityKey({...row(2,{}),DataType:'text_final'}));
 expect(nativeEntityKey({...row(1,{}),Source:'hub',DataType:'hub_frame'})).not.toBe(nativeEntityKey({...row(2,{}),Source:'hub',DataType:'hub_frame'}));
 expect(nativeEntityKey({...row(1,{}),Source:'hub',DataType:'hub_frame',RootConversationID:'root-a'}))
  .not.toBe(nativeEntityKey({...row(1,{}),Source:'hub',DataType:'hub_frame',RootConversationID:'root-b'}));
 expect(()=>nativePayload(row(1,{last_activity_at:9007199254740992}))).toThrow();
 expect(()=>nativePayload({...row(1,{}),Payload:'{'})).toThrow();
 expect(nativePayload({...row(1,{}),Source:'hub',Payload:'opaque'})).toBeUndefined();
 expect(nativePayload({Source:'store',DataType:'conversation_message',Payload:JSON.stringify({conversation_id:'c',id:'m',member_id:'u',message_sequence:'1',revision:'1',created_at:'1',summary_output_json:{text:'hi'}})})).toMatchObject({op:'upsert',id:'m'});
});
it('uses a reasoning start item to locate the public message span without exposing reasoning',()=>{
 const wire=(id:number,type:string,p:object)=>({ID:id,Source:'store',DataType:type,EntityKey:String(id),RootConversationID:'root',Payload:JSON.stringify({op:'upsert',conversation_id:'child',turn_id:'turn',msg_id:'child:msg_'+id,position:String(id),status:'completed',...p})});
 const product={ID:4,Source:'store',DataType:'conversation_message',EntityKey:'product',RootConversationID:'root',Payload:JSON.stringify({op:'upsert',conversation_id:'root',id:'product',member_id:'member',turn_id:'turn',source_conversation_id:'child',start_item_id:'child:msg_1',end_item_id:'child:msg_3',message_sequence:'1',revision:'1',created_at:'1',deleted_at:'0',execution_status:'completed',summary_output_json:{text:'public reply'}})};
 const rows=[wire(1,'reasoning',{kind:'reasoning',data_json:'private thought'}),wire(2,'text_delta',{kind:'assistant_message',data_json:{content:[{type:'text',text:'draft'}]}}),wire(3,'text_final',{kind:'assistant_message',data_json:JSON.stringify({content:[{type:'text',text:'public reply'}]})}),product].map(w=>({table:'native_outbox',key:nativeEntityKey(w),version:String(w.ID),data:w}));
 const view=new NativeProjection().decode(rows,testScope);
 expect(view.messages).toMatchObject([{messageId:'product',blocks:[{kind:'text',text:'public reply'}]}]);
 expect(view.items.map(i=>({itemId:i.itemId,blocks:i.blocks}))).toEqual([{itemId:'child:msg_2',blocks:[{kind:'text',text:'draft'}]},{itemId:'child:msg_3',blocks:[{kind:'text',text:'public reply'}]}]);
 expect(JSON.stringify(view)).not.toContain('private thought');
});
it.each([false,true])('keeps each public hub delta and converges on Store (single=%s)',(single)=>{
 const child=single?'c':'child';
 const frame=(id:number,type:string,body:object)=>({ID:id,Source:'hub',DataType:'hub_frame',EntityKey:'m',RootConversationID:'c',Payload:JSON.stringify({frame_type:type,body:{type,messageId:'m',...body},sequence:id,timestamp:id,conversation_id:child,...(single?{}:{presentation_conversation_id:'c'}),run_id:'run',message_id:'m',agent_id:'agent',visibility:'public'})});
 const wires=[frame(1,'TEXT_MESSAGE_START',{role:'assistant'}),frame(2,'TEXT_MESSAGE_CONTENT',{delta:'Hel'}),frame(3,'TEXT_MESSAGE_CONTENT',{delta:'lo'})];
 const rows=wires.map(w=>({table:'native_outbox',key:nativeEntityKey(w),version:String(w.ID),data:w}));
 const project=()=>new NativeProjection().decode(rows,testScope);
 if(single){
  const mismatched=rows.map(r=>({...r,data:{...r.data,RootConversationID:'other'}}));
  expect(new NativeProjection().decode(mismatched,testScope).messages).toHaveLength(0);
  expect(new NativeProjection().decode(rows.slice(0,2),testScope).messages[0].blocks).toEqual([{kind:'text',text:'Hel'}]);
 }
 expect(JSON.parse(wires[0].Payload).presentation_conversation_id).toBe(single?undefined:'c');
 expect(project().messages).toMatchObject([{messageId:`live:${child}:run:m`,state:'streaming',blocks:[{kind:'text',text:'Hello'}]}]);
 const replacement=frame(7,'TEXT_MESSAGE_CONTENT',{delta:'Replaced',replace:true});
 rows.push({table:'native_outbox',key:nativeEntityKey(replacement),version:'7',data:replacement});
 expect(project().messages[0].blocks).toEqual([{kind:'text',text:'Replaced'}]);
 rows.pop();
 const providerFrame={...frame(8,'TEXT_MESSAGE_CONTENT',{delta:'ignored'}),Payload:JSON.stringify({frame_type:'TEXT_MESSAGE_CONTENT',body:{type:'TEXT_MESSAGE_CONTENT'},visibility:'internal'})};
 expect(nativePayload(providerFrame)).toMatchObject({visibility:'internal'});
 rows.push({table:'native_outbox',key:nativeEntityKey(providerFrame),version:'8',data:providerFrame});
 expect(project().messages[0].blocks).toEqual([{kind:'text',text:'Hello'}]);
 rows.pop();
 rows.push({table:'native_outbox',key:'private',version:'4',data:{...frame(4,'TEXT_MESSAGE_CONTENT',{delta:'secret'}),Payload:JSON.stringify({...JSON.parse(frame(4,'TEXT_MESSAGE_CONTENT',{delta:'secret'}).Payload),visibility:'internal'})}});
 expect(project().messages[0].blocks).toEqual([{kind:'text',text:'Hello'}]);
 const product={ID:5,Source:'store',DataType:'conversation_message',EntityKey:'product',RootConversationID:'c',Payload:JSON.stringify({op:'upsert',conversation_id:'c',id:'product',member_id:'member',turn_id:'run',source_conversation_id:child,end_item_id:child+':msg_m',message_sequence:'1',revision:'1',created_at:'1',deleted_at:'0',summary_output_json:{}})};
 rows.push({table:'native_outbox',key:'product',version:'5',data:product});
 expect(project().messages).toMatchObject([{messageId:'product',blocks:[{kind:'text',text:'Hello'}]}]);
 rows.push({table:'native_outbox',key:'final',version:'6',data:{...product,ID:6,Payload:JSON.stringify({...JSON.parse(product.Payload),summary_output_json:{text:'Hello'}})}});
 rows.splice(rows.findIndex(r=>r.key==='product'),1);
 expect(project().messages).toMatchObject([{messageId:'product',blocks:[{kind:'text',text:'Hello'}]}]);
 expect(project().messages).toHaveLength(1);
});
it('fills the single pending Store bubble from Hub text before its Item span is known',()=>{
 const root='c',run='run',messageId='m';
 const frame=(id:number,type:string,body:object)=>({ID:id,Source:'hub',DataType:'hub_frame',EntityKey:String(id),RootConversationID:root,Payload:JSON.stringify({frame_type:type,body:{type,messageId,...body},sequence:id,timestamp:id,conversation_id:root,run_id:run,message_id:messageId,agent_id:'agent',visibility:'public'})});
 const product=(id:number,status:string,summary:object)=>({ID:id,Source:'store',DataType:'conversation_message',EntityKey:'product',RootConversationID:root,Payload:JSON.stringify({op:'upsert',conversation_id:root,source_conversation_id:root,id:'product',member_id:'agent-member',turn_id:run,start_item_id:status==='pending'?'':root+':msg_m',end_item_id:status==='pending'?'':root+':msg_m',execution_status:status,message_sequence:'2',revision:String(id),created_at:'1',deleted_at:'0',summary_output_json:summary})});
 const rows=[product(1,'pending',{}),frame(2,'TEXT_MESSAGE_START',{role:'assistant'}),frame(3,'TEXT_MESSAGE_CONTENT',{delta:'即时回复'})].map(w=>({table:'native_outbox',key:nativeEntityKey(w),version:String(w.ID),data:w}));
 const project=()=>new NativeProjection().decode(rows,testScope).messages;
 expect(project()).toMatchObject([{messageId:'product',state:'pending',blocks:[{kind:'text',text:'即时回复'}]}]);
 expect(project()).toHaveLength(1);
 rows[0]={table:'native_outbox',key:nativeEntityKey(product(4,'completed',{text:'最终回复'})),version:'4',data:product(4,'completed',{text:'最终回复'})};
 expect(project()).toMatchObject([{messageId:'product',state:'completed',blocks:[{kind:'text',text:'最终回复'}]}]);
 expect(project()).toHaveLength(1);
});
it('isolates interleaved public text, private reasoning and tool frames across runs',()=>{
 const frame=(id:number,frame_type:string,message_id:string,body:object,visibility='public',run_id='run')=>({ID:id,Source:'hub',DataType:'hub_frame',EntityKey:String(id),RootConversationID:'root',Payload:JSON.stringify({frame_type,body:{type:frame_type,messageId:message_id,...body},sequence:id,timestamp:id,conversation_id:'child',presentation_conversation_id:'root',run_id,message_id,agent_id:'agent',visibility})});
 const wires=[
  frame(1,'TEXT_MESSAGE_START','a',{role:'assistant'}),
  frame(2,'REASONING_MESSAGE_CONTENT','thought',{delta:'private reasoning'},'internal'),
  frame(3,'TEXT_MESSAGE_START','b',{role:'assistant'},'public','other-run'),
  frame(4,'TEXT_MESSAGE_CONTENT','b',{delta:'second'},'public','other-run'),
  frame(5,'TEXT_MESSAGE_CONTENT','a',{delta:'first'}),
  frame(6,'TOOL_CALL_START','tool',{toolCallName:'test-tool'}),
  frame(7,'TEXT_MESSAGE_CONTENT','a',{delta:'secret'},'internal'),
  frame(8,'TEXT_MESSAGE_CONTENT','a',{delta:' final',replace:true}),
  frame(9,'TEXT_MESSAGE_END','a',{}),
  frame(10,'RUN_FINISHED','a',{}),
  frame(11,'TEXT_MESSAGE_END','b',{},'public','other-run'),
 ];
 const rows=wires.reverse().map(w=>({table:'native_outbox',key:nativeEntityKey(w),version:String(w.ID),data:w}));
 const view=new NativeProjection().decode(rows,testScope);
 expect(view.messages.map(m=>[m.turnId,m.blocks,m.state]).sort()).toEqual([
  ['other-run',[{kind:'text',text:'second'}],'completed'],
  ['run',[{kind:'text',text:' final'}],'completed'],
 ].sort());
 expect(JSON.stringify(view)).not.toContain('private reasoning');
 expect(JSON.stringify(view)).not.toContain('secret');
 expect(view.items).toHaveLength(2);
});
it('persists source row and cursor before ACK, rejects foreign/malformed data, replays idempotently',async()=>{
 const p=production();
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'t',imUserId:'u',imWssEndpoint:'wss://example.test',imApiEndpoint:'https://example.test'} as any);
 vi.spyOn(p.authentication,'directory').mockResolvedValue({principal:{tenantId:'tenant',userId:'u'},machines:[{runtimeId:'runtime',target:'machine',name:'Local'}]});
 const s=new Service(p,new IDBFactory(),crypto.randomUUID());all.push(s);await s.runtimes({});await s.query({}, {runtimeId:'runtime'},v=>v.agents);
 const deliver=(wire:object,sender='machine')=>mock.receiver({senderUserId:sender,data:{protocol:'gateway.outbox.relay.v1',machineId:'machine',row:wire}});
 const wire=row(1,{});await expect(deliver(wire)).resolves.toMatchObject({ackId:1});
 const scope=s.replica.scope('runtime');expect(await s.replica.database.checkpoint(scope,'native:store')).toBe('1');
 expect((await s.replica.database.read(scope)).rows.find(r=>r.table==='native_outbox')?.data).toEqual(wire);
 await expect(deliver(wire)).resolves.toMatchObject({ackId:1});
 const privateRow={ID:2,Source:'hub',DataType:'hub_frame',EntityKey:'private',Payload:JSON.stringify({visibility:'internal',frame_type:'CUSTOM',body:{secret:'private reasoning'}})};
 await expect(deliver(privateRow)).resolves.toMatchObject({ackId:2});
 expect(await s.replica.database.checkpoint(scope,'native:hub')).toBe('2');
 expect(JSON.stringify((await s.replica.database.read(scope)).rows)).toContain('private reasoning');
 expect(JSON.stringify((await s.replica.read('runtime')).view)).not.toContain('private reasoning');
 for(let i=0;i<1001;i++) expect((await p.command.execute({scope,key:'rename-'+i,traceId:'test',kind:'conversation.rename',params:{conversationId:'c',name:'name'}})).state).toBe('succeeded');
 await expect(deliver(row(2,{}),'foreign')).rejects.toThrow();
 await expect(deliver(row(2,{last_activity_at:'bad'}))).rejects.toThrow();
 expect(await s.replica.database.checkpoint(scope,'native:store')).toBe('1');
 const write=vi.spyOn(s.replica.database,'apply').mockRejectedValueOnce(new Error('disk failure'));
 await expect(deliver(row(2,{}))).rejects.toThrow('disk failure');write.mockRestore();
 expect(await s.replica.database.checkpoint(scope,'native:store')).toBe('1');
 mock.messageStatus({link:'control_relay',state:'degraded'});expect(()=>s.replica.scope('runtime')).toThrow();
});
it('applies a durable AG virtual-group outbox row before delivery completion',async()=>{
 const p=production();
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'t',imUserId:'u',imWssEndpoint:'wss://example.test/relay/v1/ws',imApiEndpoint:'https://example.test'} as any);
 vi.spyOn(p.authentication,'directory').mockResolvedValue({principal:{tenantId:'tenant',userId:'u'},machines:[{runtimeId:'runtime',target:'machine',name:'Local'}]});
 const s=new Service(p,new IDBFactory(),crypto.randomUUID());all.push(s);
 await s.query({}, {runtimeId:'runtime'},v=>v.agents);await vi.waitFor(()=>expect(mock.delivery).toBeTypeOf('function'));
 expect(mock.clients).toBe(1);
 mock.messageStatus({link:'group_message',state:'degraded'});
 expect((await s.replica.read('runtime')).projection.phase).toBe('stale');
 mock.messageStatus({link:'group_message',state:'ready'});
 expect((await s.replica.read('runtime')).projection.phase).toBe('ready');
 const wire={...row(8,{}),RootConversationID:'c'};
 const frame={deliveryClass:'durable',localOrigin:false,groupId:'agv_test',senderUserId:'machine',data:{type:agOutboxType,machineId:'machine',rootConversationId:'c',row:wire}};
 await mock.delivery(frame);
 const scope=s.replica.scope('runtime');expect(await s.replica.database.checkpoint(scope,'agmsg:agv_test:store')).toBe('8');
 expect((await s.replica.read('runtime')).view.conversations.map(c=>c.conversationId)).toEqual(['c']);
 await mock.delivery(frame);expect((await s.replica.database.read(scope)).rows.filter(r=>r.table==='native_outbox')).toHaveLength(1);
 const privateRow={ID:9,Source:'hub',DataType:'hub_frame',EntityKey:'private',RootConversationID:'c',Payload:JSON.stringify({visibility:'internal',frame_type:'REASONING_MESSAGE_CONTENT',body:{type:'REASONING_MESSAGE_CONTENT',delta:'private reasoning'}})};
 await mock.delivery({...frame,data:{...frame.data,row:privateRow}});
 expect(await s.replica.database.checkpoint(scope,'agmsg:agv_test:hub')).toBe('9');
 expect(JSON.stringify((await s.replica.database.read(scope)).rows)).toContain('private reasoning');
 expect(JSON.stringify((await s.replica.read('runtime')).view)).not.toContain('private reasoning');
 await expect(mock.delivery({...frame,senderUserId:'foreign'})).rejects.toMatchObject({code:'PROTOCOL_ERROR'});
 await expect(mock.delivery({...frame,data:{type:'entity_upsert',data_msg:{}}})).rejects.toMatchObject({code:'PROTOCOL_ERROR'});
 await expect(mock.delivery({...frame,data:{...frame.data,row:{...wire,RootConversationID:'other'}}})).rejects.toMatchObject({code:'FORBIDDEN'});
 await expect(mock.delivery({...frame,data:{...frame.data,row:{...wire,GroupID:'agv_other'}}})).rejects.toMatchObject({code:'FORBIDDEN'});
 const failed=vi.spyOn(s.replica.database,'apply').mockRejectedValueOnce(new Error('disk failure'));
 await expect(mock.delivery({...frame,data:{...frame.data,row:{...wire,ID:9}}})).rejects.toThrow('disk failure');failed.mockRestore();
 expect(await s.replica.database.checkpoint(scope,'agmsg:agv_test:store')).toBe('8');
});
it('shows public Hub text from the received inbox before durable business application', async()=>{
 const p=production();
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'t',imUserId:'u',imWssEndpoint:'wss://example.test/relay/v1/ws',imApiEndpoint:'https://example.test'} as any);
 vi.spyOn(p.authentication,'directory').mockResolvedValue({principal:{tenantId:'tenant',userId:'u'},machines:[{runtimeId:'runtime',target:'machine',name:'Local'}]});
 const s=new Service(p,new IDBFactory(),crypto.randomUUID());all.push(s);
 await s.query({}, {runtimeId:'runtime'},v=>v.agents);await vi.waitFor(()=>expect(mock.received).toBeTypeOf('function'));
 const hub=(id:number,type:string,body:object)=>({ID:id,Source:'hub',DataType:'hub_frame',EntityKey:String(id),RootConversationID:'c',Payload:JSON.stringify({frame_type:type,body:{type,messageId:'m',...body},sequence:id,timestamp:id,conversation_id:'c',run_id:'run',message_id:'m',agent_id:'agent',visibility:'public'})});
 const delivery=(wire:object)=>({deliveryClass:'durable',localOrigin:false,groupId:'agv_test',senderUserId:'machine',verifiedConversationId:'c',data:{type:agOutboxType,machineId:'machine',rootConversationId:'c',row:wire}});
 await s.replica.read('runtime','c');
 const diskRead=vi.spyOn(s.replica.database,'readAccount');
 const preview=vi.spyOn(s.replica,'preview');
 mock.holdGroupGet=true;
 const start=hub(1,'TEXT_MESSAGE_START',{role:'assistant'}), content=hub(2,'TEXT_MESSAGE_CONTENT',{delta:'immediate'});
 mock.received(delivery(start));mock.received(delivery(content));
 await vi.waitFor(()=>expect(preview).toHaveBeenCalledTimes(2));
 expect((await s.replica.read('runtime','c')).view.messages.map(m=>m.blocks)).toContainEqual([{kind:'text',text:'immediate'}]);
 mock.holdGroupGet=false;
 expect(diskRead).not.toHaveBeenCalled();diskRead.mockRestore();
 const scope=s.replica.scope('runtime');
 expect(await s.replica.database.checkpoint(scope,'agmsg:agv_test:hub')).toBeNull();
 mock.received(delivery(content));
 expect((await s.replica.read('runtime','c')).view.messages).toHaveLength(1);
 await mock.delivery(delivery(start));await mock.delivery(delivery(content));
 expect((await s.replica.read('runtime','c')).view.messages).toHaveLength(1);
 expect(await s.replica.database.checkpoint(scope,'agmsg:agv_test:hub')).toBe('2');
});
it('applies verified history without a per-frame group RPC',async()=>{
 const p=production();
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'t',imUserId:'u',imWssEndpoint:'wss://example.test/relay/v1/ws',imApiEndpoint:'https://example.test'} as any);
 vi.spyOn(p.authentication,'directory').mockResolvedValue({principal:{tenantId:'tenant',userId:'u'},machines:[{runtimeId:'runtime',target:'machine',name:'Local'}]});
 const s=new Service(p,new IDBFactory(),crypto.randomUUID());all.push(s);
 await s.query({}, {runtimeId:'runtime'},v=>v.agents);
 mock.holdGroupGet=true;
 const wire={...row(101,{name:'recovered'}),RootConversationID:'c'};
 await mock.delivery({deliveryClass:'durable',localOrigin:false,groupId:'agv_test',verifiedConversationId:'c',senderUserId:'machine',data:{type:agOutboxType,machineId:'machine',rootConversationId:'c',row:wire}});
 expect(mock.releaseGroupGet).toBeUndefined();
 expect((await s.replica.read('runtime')).view.conversations[0].name).toBe('recovered');
 await expect(mock.delivery({deliveryClass:'durable',localOrigin:false,groupId:'agv_test',verifiedConversationId:'c',senderUserId:'machine',data:{type:agOutboxType,machineId:'machine',rootConversationId:'other',row:wire}})).rejects.toMatchObject({code:'FORBIDDEN'});
});
it('notifies a Hub preview while the ordinary subscription query is blocked',async()=>{
 const p=production();
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'t',imUserId:'u',imWssEndpoint:'wss://example.test/relay/v1/ws',imApiEndpoint:'https://example.test'} as any);
 vi.spyOn(p.authentication,'directory').mockResolvedValue({principal:{tenantId:'tenant',userId:'u'},machines:[{runtimeId:'runtime',target:'machine',name:'Local'}]});
 const s=new Service(p,new IDBFactory(),crypto.randomUUID());all.push(s);
 await s.query({}, {runtimeId:'runtime'},v=>v.agents);
 const scope=s.replica.scope('runtime');
 const initial=await s.replica.database.readAccount(scope,'runtime','c');
 const archived=Array.from({length:5100},(_,i)=>({table:'native_outbox',key:'old-'+i,version:String(i+100),data:{Source:'hub',DataType:'hub_frame',RootConversationID:'c',Payload:JSON.stringify({frame_type:'CUSTOM',sequence:i+100})}}));
 const seeded=vi.spyOn(s.replica.database,'readAccount').mockResolvedValueOnce(initial.map((source,i)=>i===0?{...source,rows:[...source.rows,...archived]}:source));
 const snapshots:any[]=[];
 const sub=await s.observe({}, {runtimeId:'runtime',conversationId:'c'}, v=>v.messages, {onSnapshot:v=>snapshots.push(v),onError:e=>{throw e}});
 seeded.mockRestore();
 const read=s.replica.database.readAccount.bind(s.replica.database);
 let release!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve});
 const blocked=vi.spyOn(s.replica.database,'readAccount').mockImplementationOnce(async(...args)=>{await held;return read(...args)});
 s.replica.bus.emit();
 await vi.waitFor(()=>expect(blocked).toHaveBeenCalled());
 const frame=(id:number,type:string,body:object)=>({table:'native_outbox',key:String(id),version:String(id),data:{ID:id,Source:'hub',DataType:'hub_frame',EntityKey:String(id),RootConversationID:'c',Payload:JSON.stringify({frame_type:type,body:{type,messageId:'m',...body},sequence:id,timestamp:id,conversation_id:'c',run_id:'run',message_id:'m',visibility:'public'})}});
 s.replica.preview(scope,[frame(1,'TEXT_MESSAGE_START',{role:'assistant'}),frame(2,'TEXT_MESSAGE_CONTENT',{delta:'before database completes'})]);
 await vi.waitFor(()=>expect(snapshots.at(-1).data[0]?.blocks).toEqual([{kind:'text',text:'before database completes'}]));
 expect(blocked).toHaveBeenCalledTimes(1);
 await s.replica.store({scope,streamId:'test-hub',checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:[{op:'upsert',row:frame(1,'TEXT_MESSAGE_START',{role:'assistant'})}]});
 s.replica.preview(scope,[frame(3,'TEXT_MESSAGE_CONTENT',{delta:' again'})]);
 await vi.waitFor(()=>expect(snapshots.at(-1).data[0]?.blocks).toEqual([{kind:'text',text:'before database completes again'}]));
 expect(blocked).toHaveBeenCalledTimes(1);
 // A non-Hub commit previously invalidated the baseline and blocked preview
 // until the unrelated slow query completed.
 await s.replica.store({scope,streamId:'test-catalog',checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:[{op:'upsert',row:{table:'runtime_model_catalog',key:'runtime',version:'1',data:{models:[]}}}]});
 s.replica.preview(scope,[frame(4,'TEXT_MESSAGE_CONTENT',{delta:' after Store commit'})]);
 await vi.waitFor(()=>expect(snapshots.at(-1).data[0]?.blocks).toEqual([{kind:'text',text:'before database completes again after Store commit'}]));
 expect(blocked).toHaveBeenCalledTimes(1);
 sub.unsubscribe();release();blocked.mockRestore();
});
it('uses one client and keeps control RPC available while group sync is pending',async()=>{
 mock.groupPending=true;
 const p=production();
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'t',imUserId:'u',imWssEndpoint:'wss://example.test/relay/v1/ws',imApiEndpoint:'https://example.test'} as any);
 vi.spyOn(p.authentication,'directory').mockResolvedValue({principal:{tenantId:'tenant',userId:'u'},machines:[{runtimeId:'runtime',target:'machine',name:'Local'}]});
 const s=new Service(p,new IDBFactory(),crypto.randomUUID());all.push(s);
 await expect(s.query({}, {runtimeId:'runtime'},v=>v.agents)).resolves.toMatchObject({data:[]});
 expect(mock.clients).toBe(1);
 expect(mock.requests.some(r=>r.data.op==='open')).toBe(true);
 expect(mock.requests.some(r=>r.data.payload?.method==='gateway.listAgents')).toBe(true);
});
it('preserves IM open rate limiting as a distinct runtime error with unknown outcome',async()=>{
 const p=production();
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'t',imUserId:'u',imWssEndpoint:'wss://example.test/relay/v1/ws',imApiEndpoint:'https://example.test'} as any);
 vi.spyOn(p.authentication,'directory').mockResolvedValue({principal:{tenantId:'tenant',userId:'u'},machines:[{runtimeId:'runtime',target:'machine',name:'Local'}]});
 const s=new Service(p,new IDBFactory(),crypto.randomUUID());all.push(s);
 const integration=p as unknown as {envelope:(...args:unknown[])=>Promise<unknown>};
 const envelope=vi.spyOn(integration,'envelope').mockRejectedValueOnce(new RelayError({
  code:'BUSY',message:'request rate limit exceeded',acceptance:'unknown',execution:'unknown',
 }));
 await expect(s.catalogQuery({}, {runtimeId:'runtime'},v=>v.agents)).rejects.toMatchObject({
  code:'SYNC_NOT_READY',message:'Selected Runtime relay open was rate limited',outcome:'unknown',retryable:false,
 });
 expect(envelope).toHaveBeenCalledTimes(1);
 await expect(s.catalogQuery({}, {runtimeId:'runtime'},v=>v.agents)).resolves.toMatchObject({data:[]});
});
it('invalidates control sessions on reconnect and rejects a late old open',async()=>{
 const p=production();
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'t',imUserId:'u',imWssEndpoint:'wss://example.test/relay/v1/ws',imApiEndpoint:'https://example.test'} as any);
 vi.spyOn(p.authentication,'directory').mockResolvedValue({principal:{tenantId:'tenant',userId:'u'},machines:[{runtimeId:'runtime',target:'machine',name:'Local'}]});
 const s=new Service(p,new IDBFactory(),crypto.randomUUID());all.push(s);await s.runtimes({});
 mock.holdOpen=true;
 const pending=s.query({}, {runtimeId:'runtime'},v=>v.agents);
 await vi.waitFor(()=>expect(mock.releaseOpen).toBeTypeOf('function'));
 mock.messageStatus({link:'control_relay',state:'degraded'});
 mock.holdOpen=false;mock.releaseOpen!();
 await expect(pending).rejects.toMatchObject({code:'CLIENT_CLOSED'});
 await expect(s.query({}, {runtimeId:'runtime'},v=>v.agents)).resolves.toMatchObject({data:[]});
 expect(mock.requests.filter(r=>r.data.op==='open')).toHaveLength(2);
 expect(mock.clients).toBe(1);
});
it('restores a selected Runtime and durable delivery after control reconnect without a new query',async()=>{
 const p=production();
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'t',imUserId:'u',imWssEndpoint:'wss://example.test/relay/v1/ws',imApiEndpoint:'https://example.test'} as any);
 vi.spyOn(p.authentication,'directory').mockResolvedValue({principal:{tenantId:'tenant',userId:'u'},machines:[{runtimeId:'runtime',target:'machine',name:'Local'}]});
 const s=new Service(p,new IDBFactory(),crypto.randomUUID());all.push(s);
 await s.query({}, {runtimeId:'runtime'},v=>v.agents);
 const first=s.replica.scope('runtime');
 mock.messageStatus({link:'control_relay',state:'degraded'});
 expect(()=>s.replica.scope('runtime')).toThrow();
 const wire={...row(10,{}),RootConversationID:'c'};
 const frame={deliveryClass:'durable',localOrigin:false,groupId:'agv_test',senderUserId:'machine',data:{type:agOutboxType,machineId:'machine',rootConversationId:'c',row:wire}};
 let delivered=false;
 const pending=mock.delivery(frame).then(()=>{delivered=true});
 await new Promise(resolve=>setTimeout(resolve,10));
 expect(delivered).toBe(false);
 mock.messageStatus({link:'control_relay',state:'ready'});
 await vi.waitFor(()=>expect(s.replica.scope('runtime').authGeneration).not.toBe(first.authGeneration));
 await expect(pending).resolves.toBeUndefined();
 expect((await s.replica.read('runtime')).view.conversations.map(c=>c.conversationId)).toEqual(['c']);
 expect(mock.requests.filter(r=>r.data.op==='open')).toHaveLength(2);
 expect(mock.clients).toBe(1);
});
it('retries an in-flight durable frame against the new Runtime scope after control reconnect',async()=>{
 const p=production();
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'t',imUserId:'u',imWssEndpoint:'wss://example.test/relay/v1/ws',imApiEndpoint:'https://example.test'} as any);
 vi.spyOn(p.authentication,'directory').mockResolvedValue({principal:{tenantId:'tenant',userId:'u'},machines:[{runtimeId:'runtime',target:'machine',name:'Local'}]});
 const s=new Service(p,new IDBFactory(),crypto.randomUUID());all.push(s);
 await s.query({}, {runtimeId:'runtime'},v=>v.agents);
 mock.localGroupUnknown=true;mock.holdGroupGet=true;
 const wire={...row(11,{}),RootConversationID:'c'};
 const frame={deliveryClass:'durable',localOrigin:false,groupId:'agv_test',senderUserId:'machine',data:{type:agOutboxType,machineId:'machine',rootConversationId:'c',row:wire}};
 const pending=mock.delivery(frame);
 await vi.waitFor(()=>expect(mock.releaseGroupGet).toBeTypeOf('function'));
 mock.messageStatus({link:'control_relay',state:'degraded'});
 mock.holdGroupGet=false;mock.releaseGroupGet!();
 mock.messageStatus({link:'control_relay',state:'ready'});
 await expect(pending).resolves.toBeUndefined();
 expect((await s.replica.read('runtime')).view.conversations.map(c=>c.conversationId)).toEqual(['c']);
});
it('persists AG message fragments and applies only after verified assembly',async()=>{
 const p=production();
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'t',imUserId:'u',imWssEndpoint:'wss://example.test/relay/v1/ws',imApiEndpoint:'https://example.test'} as any);
 vi.spyOn(p.authentication,'directory').mockResolvedValue({principal:{tenantId:'tenant',userId:'u'},machines:[{runtimeId:'runtime',target:'machine',name:'Local'}]});
 const s=new Service(p,new IDBFactory(),crypto.randomUUID());all.push(s);
 await s.query({}, {runtimeId:'runtime'},v=>v.agents);await vi.waitFor(()=>expect(mock.delivery).toBeTypeOf('function'));
 const wire={...row(12,{name:'large'.repeat(9000)}),RootConversationID:'c'};
 const body=new TextEncoder().encode(JSON.stringify({type:agOutboxType,machineId:'machine',rootConversationId:'c',row:wire}));
 const digest=sha256Hex(body), size=18*1024, count=Math.ceil(body.length/size);
 const frames=Array.from({length:count},(_,index)=>({deliveryClass:'durable',localOrigin:false,groupId:'agv_test',senderUserId:'machine',data:{type:agOutboxType+'.chunk',machineId:'machine',rootConversationId:'c',source:'store',outboxId:12,sha256:digest,index,count,encoding:'base64',data:btoa(String.fromCharCode(...body.slice(index*size,(index+1)*size)))}}));
 for(const frame of frames.slice(0,-1)) await mock.delivery(frame);
 expect((await s.replica.read('runtime')).view.conversations).toEqual([]);
 const scope=s.replica.scope('runtime');expect((await s.replica.database.read(scope)).rows.filter(r=>r.table==='agmsg_chunk')).toHaveLength(count-1);
 await mock.delivery(frames.at(-1));
 expect((await s.replica.read('runtime')).view.conversations.map(c=>c.conversationId)).toEqual(['c']);
 expect((await s.replica.database.read(scope)).rows.filter(r=>r.table==='agmsg_chunk'&&!r.deleted)).toEqual([]);
 await expect(mock.delivery(frames.at(-1))).resolves.toBeUndefined();
});
it('applies an AG outbox batch in source order and tolerates replay',async()=>{
 const p=production();
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'t',imUserId:'u',imWssEndpoint:'wss://example.test/relay/v1/ws',imApiEndpoint:'https://example.test'} as any);
 vi.spyOn(p.authentication,'directory').mockResolvedValue({principal:{tenantId:'tenant',userId:'u'},machines:[{runtimeId:'runtime',target:'machine',name:'Local'}]});
 const s=new Service(p,new IDBFactory(),crypto.randomUUID());all.push(s);
 await s.query({}, {runtimeId:'runtime'},v=>v.agents);await vi.waitFor(()=>expect(mock.delivery).toBeTypeOf('function'));
 const rows=[{...row(12,{name:'first'}),RootConversationID:'c'},{...row(13,{name:'second'}),RootConversationID:'c'}];
 const frame={deliveryClass:'durable',localOrigin:false,groupId:'agv_test',senderUserId:'machine',data:{type:agOutboxType+'.batch',machineId:'machine',rootConversationId:'c',rows}};
 const apply=vi.spyOn(s.replica.database,'apply');
 await mock.delivery(frame);
 expect(apply).toHaveBeenCalledTimes(1);
 expect(apply.mock.calls[0][0].changes).toHaveLength(2);
 const scope=s.replica.scope('runtime');
 expect((await s.replica.database.read(scope)).rows.filter(r=>r.table==='native_outbox'&&!r.deleted)).toMatchObject([{version:'13'}]);
 await expect(mock.delivery(frame)).resolves.toBeUndefined();
 expect((await s.replica.database.read(scope)).rows.filter(r=>r.table==='native_outbox'&&!r.deleted)).toMatchObject([{version:'13'}]);
 const regrouped={...frame,data:{...frame.data,rows:[...rows,{...row(14,{name:'third'}),RootConversationID:'c'}]}};
 await expect(mock.delivery(regrouped)).resolves.toBeUndefined();
 expect((await s.replica.database.read(scope)).rows.filter(r=>r.table==='native_outbox'&&!r.deleted)).toMatchObject([{version:'14'}]);
 await expect(mock.delivery({...frame,data:{...frame.data,rows:[rows[1],rows[0]]}})).rejects.toMatchObject({code:'PROTOCOL_ERROR'});
 const before=(await s.replica.database.read(scope)).rows.filter(r=>r.table==='native_outbox'&&!r.deleted);
 await expect(mock.delivery({...frame,data:{...frame.data,rows:[...rows,{...row(15,{name:'wrong scope'}),RootConversationID:'other'}]}})).rejects.toMatchObject({code:'FORBIDDEN'});
 expect((await s.replica.database.read(scope)).rows.filter(r=>r.table==='native_outbox'&&!r.deleted)).toEqual(before);
});
it('hides dependent rows behind conversation tombstones and maps AG error turns',()=>{
 const rows=[{table:'native_outbox',key:'t',version:'1',data:{...row(1,{}),DataType:'turn',Payload:JSON.stringify({op:'upsert',conversation_id:'child',root_conversation_id:'c',turn_id:'t',status:'error'})}}];
 expect(new NativeProjection().decode(rows,testScope).turns[0].state).toBe('failed');
 rows.push({table:'native_outbox',key:'c',version:'2',data:row(2,{op:'delete',scope:'conversation_cascade'})});
 expect(new NativeProjection().decode(rows,testScope).turns).toEqual([]);
});

it('lists more than eight devices without connecting and retains failed/missing routes',async()=>{
 const p=production();
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'t',imUserId:'u',imWssEndpoint:'wss://example.test',imApiEndpoint:'https://example.test'} as any);
 const machines=Array.from({length:12},(_,i)=>({runtimeId:'r'+i,target:i===0?undefined:'machine'+i,name:'Device '+i}));
 vi.spyOn(p.authentication,'directory').mockResolvedValue({principal:{tenantId:'tenant',userId:'u'},machines});
 const s=new Service(p,new IDBFactory(),crypto.randomUUID());all.push(s);
 expect((await s.runtimes({})).data).toHaveLength(12);expect(mock.requests).toHaveLength(0);
 await expect(s.query({}, {runtimeId:'r0'},v=>v.agents)).rejects.toMatchObject({code:'UNSUPPORTED'});
 mock.failTarget='machine1';await expect(s.query({}, {runtimeId:'r1'},v=>v.agents)).rejects.toMatchObject({code:'SYNC_NOT_READY'});
 expect((await s.runtimes({})).data.every(r=>r.state==='unknown')).toBe(true);
 expect((await s.runtimes({})).data).toHaveLength(12);
 await Promise.all([s.query({}, {runtimeId:'r2'},v=>v.agents),s.query({}, {runtimeId:'r2'},v=>v.agents)]);
 expect(mock.requests.filter(r=>r.targetUserId==='machine2'&&r.data.op==='open')).toHaveLength(1);
 mock.messageStatus({link:'control_relay',state:'degraded'});expect((await s.runtimes({})).data).toHaveLength(12);
 expect((await s.runtimes({})).data.every(r=>r.state==='unknown')).toBe(true);
});
it('refreshes the AG route role when the selected primary Agent changes',async()=>{
 const p=production();
 vi.spyOn(p.authentication,'runtimeData').mockImplementation(async (runtimeId,dataType)=>({runtimeId,schemaVersion:'1',dataVersion:'3',payload:dataType==='agent.list'?{schemaVersion:'1',dataType,agents:[{agentInstanceId:'auto',name:'Auto',enabled:true,probeStatus:'available'}]}:{schemaVersion:'1',dataType,models:[]}}));
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'t',imUserId:'u',imWssEndpoint:'wss://example.test',imApiEndpoint:'https://example.test'} as any);
 vi.spyOn(p.authentication,'directory').mockResolvedValue({principal:{tenantId:'tenant',userId:'u'},machines:[{runtimeId:'runtime',target:'machine',name:'Local'}]});
 mock.agents=[{id:'auto',enabled:true,available:true,routing:{role:'primary'}}];
 const s=new Service(p,new IDBFactory(),crypto.randomUUID());all.push(s);
 expect((await s.query({}, {runtimeId:'runtime'},v=>v.agents)).data[0].capabilities.group.supported).toBe(true);
 mock.agents=[{id:'auto',enabled:true,available:true,routing:{role:'secondary'}}];
 await (p as any).refreshCatalog((p as any).targets.get('runtime'));
 expect((await s.query({}, {runtimeId:'runtime'},v=>v.agents)).data[0].capabilities.group.supported).toBe(false);
});
it('maps single/group create, archive, member add and targeted text to existing AG contracts',async()=>{
 const p=production();
 mock.agents=[{id:'agent',enabled:true,available:true,routing:{role:'primary',mode:'direct',primaryAgentId:'agent'}},{id:'worker',enabled:true,available:true,routing:{role:'secondary'}}];
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'t',imUserId:'u',imWssEndpoint:'wss://example.test',imApiEndpoint:'https://example.test'} as any);
 vi.spyOn(p.authentication,'directory').mockResolvedValue({principal:{tenantId:'tenant',userId:'u'},machines:[{runtimeId:'runtime',target:'machine',name:'Local'}]});
 const s=new Service(p,new IDBFactory(),crypto.randomUUID());all.push(s);
 const conversations=new ConversationManager(s);
 const single=await conversations.createConversation({}, {runtimeId:'runtime',mode:'single',name:'Direct',agentId:'agent',config:{modelId:'provider/model',permissionPreset:'ask'}});
 const create=mock.requests.find(r=>r.data.payload?.method==='gateway.newSession');
 expect(create.data.payload.params).toMatchObject({conversationId:single.conversationId,conversationMode:'single',agentId:'agent',model:'provider/model',config:[{optionId:'model',value:'provider/model'},{optionId:'runtime.permissionPreset',value:'ask'}]});
 const groupRef=await conversations.createConversation({}, {runtimeId:'runtime',mode:'group',name:'Group',members:[{agentId:'agent',displayName:'Agent'}],config:{modelId:'provider/model'}});
 const group=mock.requests.filter(r=>r.data.payload?.method==='gateway.newSession').at(-1);
 expect(group.data.payload.params.group).toEqual({coordinatorAgentId:'agent',members:[{agentId:'agent',identityName:'Agent',agentCard:{},memberRole:'primary_receiver',model:'provider/model'}]});
 await conversations.updateConversationConfig({}, {...groupRef,expectedVersion:'7',config:{modelId:'provider/new',permissionPreset:'ask'}});
 expect(mock.requests.at(-1).data.payload).toMatchObject({method:'gateway.updateConversationConfig',params:{conversationId:groupRef.conversationId,expectedVersion:'7',modelId:'provider/new',permissionPreset:'ask'}});
 for (const [optionId,value] of [['model','provider/new'],['runtime.permissionPreset','ask']] as const) {
  await conversations.setConversationConfigOption({}, {...single,optionId,value});
  expect(mock.requests.at(-1).data.payload).toMatchObject({method:'gateway.setConfigOption',params:{conversationId:single.conversationId,optionId,value}});
  expect(mock.requests.at(-1).data.payload.params).not.toHaveProperty('expectedVersion');
 }
 const count=mock.requests.length;
 expect(()=>conversations.setConversationConfigOption({}, {...single,optionId:'runtime.permissionPreset',value:'invalid'})).toThrowError(expect.objectContaining({code:'INVALID_ARGUMENT'}));
 expect(mock.requests).toHaveLength(count);
 await conversations.archiveConversation({},single);
 expect(mock.requests.at(-1).data.payload).toMatchObject({method:'gateway.updateSession',params:{extraPatch:{archived:true}}});
 await conversations.unarchiveConversation({},single);
 expect(mock.requests.at(-1).data.payload).toMatchObject({method:'gateway.updateSession',params:{extraPatch:{archived:false}}});
 const member=await conversations.addMember({}, {...groupRef,agentId:'worker'});
 expect(member.memberId).toBeTruthy();
 expect(mock.requests.at(-1).data.payload).toMatchObject({method:'gateway.addConversationMember',params:{memberId:member.memberId,agentId:'worker'}});
 await conversations.updateMember({}, {...groupRef,memberId:member.memberId,expectedVersion:'7',displayName:'Updated'});
 expect(mock.requests.at(-1).data.payload).toMatchObject({method:'gateway.updateConversationMember',params:{memberId:member.memberId,expectedVersion:'7',identityName:'Updated'}});
 await conversations.removeMember({}, {...groupRef,memberId:member.memberId,expectedVersion:'8'});
 expect(mock.requests.at(-1).data.payload).toMatchObject({method:'gateway.removeConversationMember',params:{memberId:member.memberId,expectedVersion:'8'}});
 await conversations.sendMessage({}, {...groupRef,text:'hello',targetMemberId:member.memberId});
 expect(mock.requests.at(-1).data.payload).toMatchObject({method:'gateway.sendMessage',params:{agentTarget:{schemaVersion:1,memberId:member.memberId}}});
});
it('reports AG version conflicts as a confirmed CONFLICT',async()=>{
 const p=production();
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'t',imUserId:'u',imWssEndpoint:'wss://example.test',imApiEndpoint:'https://example.test'} as any);
 vi.spyOn(p.authentication,'directory').mockResolvedValue({principal:{tenantId:'tenant',userId:'u'},machines:[{runtimeId:'runtime',target:'machine',name:'Local'}]});
 const s=new Service(p,new IDBFactory(),crypto.randomUUID());all.push(s);
 const conversations=new ConversationManager(s);
 await s.query({}, {runtimeId:'runtime'},v=>v.agents);
 mock.rpcErrorCode='conflict';
 await expect(conversations.updateMember({}, {runtimeId:'runtime',conversationId:crypto.randomUUID(),memberId:'member',expectedVersion:'7',displayName:'stale'})).rejects.toMatchObject({code:'CONFLICT',outcome:'confirmed'});
});
it('marks the synchronized interaction view as partial',async()=>{
 const p=production();
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'t',imUserId:'u',imWssEndpoint:'wss://example.test',imApiEndpoint:'https://example.test'} as any);
 vi.spyOn(p.authentication,'directory').mockResolvedValue({principal:{tenantId:'tenant',userId:'u'},machines:[{runtimeId:'runtime',target:'machine',name:'Local'}]});
 const s=new Service(p,new IDBFactory(),crypto.randomUUID());all.push(s);
 await expect(new ConversationManager(s).listInteractions({}, {runtimeId:'runtime',conversationId:crypto.randomUUID()})).resolves.toMatchObject({items:[],nextCursor:null,projection:{coverage:'partial'}});
});
it('cleans a failed replica initialization and can retry after transport revocation',async()=>{
 const p=production();
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'t',imUserId:'u',imWssEndpoint:'wss://example.test',imApiEndpoint:'https://example.test'} as any);
 vi.spyOn(p.authentication,'directory').mockResolvedValue({principal:{tenantId:'tenant',userId:'u'},machines:[{runtimeId:'runtime',target:'machine',name:'Local'}]});
 const s=new Service(p,new IDBFactory(),crypto.randomUUID());all.push(s);await s.runtimes({});
 const apply=vi.spyOn(s.replica.database,'apply').mockRejectedValueOnce(new Error('disk failure'));
 await expect(s.query({}, {runtimeId:'runtime'},v=>v.agents)).rejects.toThrow('disk failure');apply.mockRestore();
 expect(()=>mock.messageStatus({link:'control_relay',state:'degraded'})).not.toThrow();
 await expect(s.query({}, {runtimeId:'runtime'},v=>v.agents)).resolves.toMatchObject({data:[]});
 expect(mock.requests.filter(r=>r.data.op==='open')).toHaveLength(2);
 expect((await s.runtimes({})).data[0].state).toBe('unknown');
});

async function relayIntegration(logger?:Logger, relayRequestDiagnostics?:boolean){
 const p=new ProductionIntegration({loginToken:'fixture',sessionId:'fixture',endUserId:'fixture'},{clientId:'fixture',relayRequestDiagnostics},undefined,logger);
 Object.assign(p,{principal:{tenantId:testScope.tenantId,userId:testScope.userId},sink:{store:vi.fn(),checkpoint:vi.fn()},targets:new Map()});
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'fixture',imWssEndpoint:'wss://gateway.test'} as never);
 vi.spyOn(p.authentication,'clientIdentifier').mockReturnValue('fixture');
 await (p as any).openRelay(new AbortController().signal);
 (p as any).targets.set(testScope.runtimeId,{scope:testScope,target:'machine',session:'ours',agents:[]});
 return p;
}
const cascade=(sender='machine',sessionId='ours',extra:object={})=>({requestId:'diagnostic-request',senderUserId:sender,data:{protocol:'gateway.cascade.relay.v1',sessionId,op:'event',sequence:1,payload:{private:'PRIVATE_BODY'},...extra}});
it('keeps request timing enabled by default and disables its producer only when requested',async()=>{
 const logger={debug:vi.fn(),info:vi.fn(),warn:vi.fn(),error:vi.fn()};
 const defaultClient=await relayIntegration(logger);
 expect(mock.options.advanced.relayDiagnostics).toBeTypeOf('function');
 await defaultClient.close();
 const quietClient=await relayIntegration(logger,false);
 try {
  expect(mock.options.advanced.relayDiagnostics).toBeUndefined();
  mock.relayError(new RelayError({code:'BUSY'}));
  expect(logger.warn).toHaveBeenCalled();
  logger.warn.mockImplementation(()=>{throw Error('logger unavailable');});
  expect(()=>mock.relayError(new RelayError({code:'CONNECTION_LOST'}))).not.toThrow();
  logger.warn.mockImplementation(()=>Promise.reject(Error('async logger unavailable')));
  expect(()=>mock.relayError(new RelayError({code:'INTERNAL_ERROR'}))).not.toThrow();
  await new Promise(resolve=>setTimeout(resolve,0));
 } finally { await quietClient.close(); }
});
it('registers async relay receiver and ignores foreign sessions without business writes or warning floods',async()=>{
 const logger={debug:vi.fn(),info:vi.fn(),warn:vi.fn(),error:vi.fn()};const p=await relayIntegration(logger);
 try{
  expect(mock.asyncReceiver).toBeTypeOf('function');
  for(let i=0;i<1432;i++)await mock.asyncReceiver(cascade('machine','other-session'));
  await mock.asyncReceiver(cascade('foreign-machine','ours'));
  expect((p as any).sink.store).not.toHaveBeenCalled();expect(logger.warn).not.toHaveBeenCalled();expect(logger.debug.mock.calls.length).toBeLessThanOrEqual(3);
  expect(JSON.stringify(logger.debug.mock.calls)).not.toContain('PRIVATE_BODY');
 }finally{await p.close();}
});
it('does not route cascade events into durable outbox or execute payload RPC',async()=>{
 const logger={debug:vi.fn(),info:vi.fn(),warn:vi.fn(),error:vi.fn()};const p=await relayIntegration(logger);const before=mock.requests.length;
 try{await mock.asyncReceiver(cascade());expect((p as any).sink.store).not.toHaveBeenCalled();expect(mock.requests).toHaveLength(before);expect(JSON.stringify(logger.debug.mock.calls)).not.toContain('PRIVATE_BODY');}
 finally{await p.close();}
});
it('drops old-generation async callbacks and reports malformed owned events only at a bounded rate',async()=>{
 const logger={debug:vi.fn(),info:vi.fn(),warn:vi.fn(),error:vi.fn()};const p=await relayIntegration(logger);
 try{
  const old=mock.asyncReceiver;await (p as any).openRelay(new AbortController().signal);(p as any).targets.set(testScope.runtimeId,{scope:testScope,target:'machine',session:'ours',agents:[]});
  await old(cascade());expect(logger.warn).not.toHaveBeenCalled();expect(logger.debug).not.toHaveBeenCalled();
  for(let i=0;i<1432;i++)await mock.asyncReceiver(cascade('machine','ours',{sequence:-1}));
  expect(logger.warn.mock.calls.length).toBeGreaterThan(0);expect(logger.warn.mock.calls.length).toBeLessThanOrEqual(3);expect((p as any).sink.store).not.toHaveBeenCalled();
 }finally{await p.close();}
});
it('routes relay warnings to existing user logger, bounds repeats and isolates throwing loggers',async()=>{
 const logger={debug:vi.fn(),info:vi.fn(),warn:vi.fn(),error:vi.fn()};const p=await relayIntegration(logger);const consoleWarn=vi.spyOn(console,'warn').mockImplementation(()=>{});
 try{
  for(let i=0;i<1432;i++)mock.relayError(new RelayError({code:'CONNECTION_LOST',requestId:'diagnostic-request',message:'PRIVATE_BODY'}));
  expect(consoleWarn).not.toHaveBeenCalled();expect(logger.warn).toHaveBeenCalledTimes(3);expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('PRIVATE_BODY');expect(JSON.stringify(logger.warn.mock.calls)).toContain('diagnostic-request');
  logger.warn.mockImplementation(()=>{throw Error('logger unavailable');});expect(()=>mock.relayError(new RelayError({code:'BUSY'}))).not.toThrow();
 }finally{consoleWarn.mockRestore();await p.close();}
});
it('downgrades waiting for a not-yet-selected runtime without marking the message applied',async()=>{
 const logger={debug:vi.fn(),info:vi.fn(),warn:vi.fn(),error:vi.fn()};const p=await relayIntegration(logger);
 try{
  const report=(p as any).reportMessageError.bind(p);
  for(let i=0;i<1432;i++)report(new AgMessageError({code:'INTERNAL',message:'durable handler failed for group agv_wait seq 1; appliedSeq is blocked',groupId:'agv_wait',cause:new BusinessError('SYNC_NOT_READY','Runtime is not connected')}));
  expect(logger.warn).not.toHaveBeenCalled();expect(logger.debug.mock.calls.length).toBeLessThanOrEqual(4);expect((p as any).sink.store).not.toHaveBeenCalled();
  report(new AgMessageError({code:'INTERNAL',message:'durable handler failed for group agv_bad seq 1; appliedSeq is blocked',groupId:'agv_bad',cause:new BusinessError('PROTOCOL_ERROR','Same entity version has different content')}));
  expect(logger.warn).toHaveBeenCalledTimes(1);
 }finally{await p.close();}
});

it('bounds waiting logs across 1432 different groups without consuming real warning capacity',async()=>{
 const logger={debug:vi.fn(),info:vi.fn(),warn:vi.fn(),error:vi.fn()};const p=await relayIntegration(logger);
 try{
  for(let i=0;i<1432;i++)(p as any).reportMessageError(new AgMessageError({code:'INTERNAL',message:`durable handler failed for group agv_wait_${i} seq 1; appliedSeq is blocked`,groupId:`agv_wait_${i}`,cause:new BusinessError('SYNC_NOT_READY','Runtime is not connected')}));
  expect(logger.debug).toHaveBeenCalledTimes(4);expect(logger.warn).not.toHaveBeenCalled();expect((p as any).messageErrorAttempts.size).toBe(0);expect((p as any).sink.store).not.toHaveBeenCalled();
  (p as any).reportMessageError(new AgMessageError({code:'INTERNAL',message:'durable handler failed for group agv_bad seq 1; appliedSeq is blocked',groupId:'agv_bad',cause:new BusinessError('PROTOCOL_ERROR','Same entity version has different content')}));
  expect(logger.warn).toHaveBeenCalledTimes(1);
 }finally{await p.close();}
});

it('parks an unselected Runtime delivery without retries and resumes only after explicit authorization',async()=>{
 const p=production();
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'t',imUserId:'u',imWssEndpoint:'wss://example.test',imApiEndpoint:'https://example.test'} as any);
 vi.spyOn(p.authentication,'directory').mockResolvedValue({principal:{tenantId:'tenant',userId:'u'},machines:[{runtimeId:'runtime',target:'machine',name:'Local'}]});
 const service=new Service(p,new IDBFactory(),crypto.randomUUID());all.push(service);await service.runtimes({});await (p as any).ensureRelay(new AbortController().signal);
 const store=vi.spyOn(service.replica.database,'apply');let settled=false;
 const frame={deliveryClass:'durable',localOrigin:false,groupId:'agv_test',senderUserId:'machine',data:{type:agOutboxType,machineId:'machine',rootConversationId:'c',row:{...row(8,{}),RootConversationID:'c'}}};
 const waiting=mock.delivery(frame).then(()=>{settled=true;});
 vi.useFakeTimers();try{await vi.advanceTimersByTimeAsync(60000);expect(settled).toBe(false);expect(store).not.toHaveBeenCalled();expect((p as any).targetWaiters.size).toBe(1);}finally{vi.useRealTimers();}
 await service.query({}, {runtimeId:'runtime'},v=>v.agents);await waiting;
 expect(await service.replica.database.checkpoint(service.replica.scope('runtime'),'agmsg:agv_test:store')).toBe('8');expect((p as any).targetWaiters.size).toBe(0);
});
it('releases parked deliveries on close without accepting or persisting them',async()=>{
 const p=production();(p as any).messages={};const waiting=(p as any).waitForSelectedTarget('not-selected',(p as any).messages);
 const rejected=expect(waiting).rejects.toMatchObject({code:'CLIENT_CLOSED'});
 // 使用关闭标志+唤醒验证同一停止路径；不依赖测试替身的认证和Socket实现。
 (p as any).closed=true;(p as any).wakeTargetWaiters();await rejected;expect((p as any).targetWaiters.size).toBe(0);
});
it('invalidates both old and new conversation bindings on ownership movement, but no unrelated Runtime',()=>{
 const p=production(),client={};(p as any).messages=client;
 const scope=(runtimeId:string)=>({...testScope,runtimeId});
 const a={target:'machine-a',scope:scope('a')},b={target:'machine-b',scope:scope('b')},other={target:'machine-other',scope:scope('other')};
 (p as any).targets=new Map([['a',a],['b',b],['other',other]]);const invalidate=vi.fn();(p as any).sink={invalidate,summaryInvalidated:()=>{}};
 const state={groupId:'agv_test',controllerUserId:'machine-a',conversationId:'old-root',membershipGeneration:1,state:'ready',targetSeq:'1',receivedSeq:'1',appliedSeq:'1'};
 (p as any).groupReadinessChanged(client,state);expect(invalidate.mock.calls).toEqual([[a.scope,['old-root']]]);invalidate.mockClear();
 (p as any).groupReadinessChanged(client,{...state,controllerUserId:'machine-b',conversationId:'new-root',membershipGeneration:2});
 expect(invalidate.mock.calls).toEqual([[a.scope,['old-root']],[b.scope,['new-root']]]);
});

it('accepts authorized v2 recovery frames and fences reads until a complete covered baseline',async()=>{
 const p=production();
 vi.spyOn(p.authentication,'getIMCredentials').mockResolvedValue({token:'t',imUserId:'u',imWssEndpoint:'wss://example.test/relay/v1/ws',imApiEndpoint:'https://example.test'} as any);
 vi.spyOn(p.authentication,'directory').mockResolvedValue({principal:{tenantId:'tenant',userId:'u'},machines:[{runtimeId:'runtime',target:'machine',name:'Local'}]});
 const s=new Service(p,new IDBFactory(),crypto.randomUUID());all.push(s);
 await s.query({}, {runtimeId:'runtime'},v=>v.agents);
 const send=(seq:string,phase:string,extra:Record<string,unknown>={})=>mock.delivery({seq,deliveryClass:'durable',localOrigin:false,groupId:'agv_test',senderUserId:'machine',data:{type:'gateway.outbox.agmessage.v2.recovery',machineId:'machine',rootConversationId:'c',sourceGeneration:'source-generation',recoveryId:'r',recoverySequence:1,h:8,phase,...extra}});
 await send('9','begin');expect((await s.replica.read('runtime')).projection.phase).toBe('initializing');
 await send('10','page',{page:1,rows:[{version:8,dataType:'conversation',entityKey:'c',conversationId:'c',payload:row(8,{}).Payload}]});
 await send('11','baseline_end',{totalPages:1});
 expect((await s.replica.database.read(s.replica.scope('runtime'))).rows.filter(r=>r.table==='native_outbox')).toHaveLength(0);
 await send('12','covered',{totalPages:1,k:8});
 mock.messageStatus({link:'group_message',state:'ready'});
 const result=await s.replica.read('runtime');expect(result.projection.phase).toBe('ready');expect(result.view.conversations.map(c=>c.conversationId)).toEqual(['c']);
 await expect(send('13','begin',{machineId:'foreign'})).rejects.toMatchObject({code:'PROTOCOL_ERROR'});
});
