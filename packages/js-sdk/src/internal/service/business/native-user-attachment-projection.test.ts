import {afterEach,describe,expect,it,vi} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';
import {NativeProjection,nativeEntityKey} from './native-projection';
import {messageBlocks} from './message-blocks';
import {FixtureIntegration,testScope} from './test-fixture';
import {Service} from './service';
import {ConversationManager} from '../../../manager/conversation-manager';
import {ConversationHistoryReader,type HistoryPorts} from './conversation-history';
import {agOutboxType} from './agmessage-envelope';
import type {ReplicaRow,Integration,StoreBatch} from './ports';
import type {HistoryRecord,VisibleGroup} from '../../integrate/agentim/message/types';

function row(type:string,p:Record<string,any>,version='1'):ReplicaRow {
 const wire={ID:version,Source:'store',DataType:type,EntityKey:JSON.stringify([p.conversation_id,p.turn_id,p.id??p.msg_id??'root']),RootConversationID:'root',Payload:JSON.stringify({op:'upsert',...p})};
 return {table:'native_outbox',key:nativeEntityKey(wire),version,data:wire};
}
const attachment={type:'attachment',attachmentId:'formal-id',name:'original.txt',size:53,kind:'text',mime:'text/plain',localPath:'C:\\private\\must-not-leak',url:'file:///private/must-not-leak'};
const data={content:'Canonical input must not replace summary text',inputParts:[{type:'text',text:'typed text'},attachment]};
const expectedAttachment={kind:'attachment',attachmentId:'formal-id',name:'original.txt',size:'53',attachmentKind:'text',mime:'text/plain'};
function fixture(group=true){
 const source=group?'child':'root';
 const root=row('conversation',{conversation_id:'root',conversation_role:group?'group':'primary',name:'Root',deleted_at:'0'});
 const message:any={conversation_id:'root',id:'message',member_id:'__user__',turn_id:'turn',source_conversation_id:source,start_item_id:'start',end_item_id:'end',message_sequence:'1',revision:'7',created_at:'1',deleted_at:'0',execution_status:'completed',summary_output_json:{text:'Summary <&> stays exact'}};
 const item=(id:string,position:string,kind:string,value:any=data,extra:Record<string,any>={},version='1')=>row('turn_item',{conversation_id:source,root_conversation_id:'root',turn_id:'turn',msg_id:id,position,kind,status:'completed',data_json:JSON.stringify(value),updated_at:'1',...extra},version);
 const anchors=[item('start','1','reasoning',{text:'start'}),item('end','3','assistant_message',{text:'end'})];
 const input=item('input','2','user_message');
 return {root,message,item,input,anchors,rows:(items:ReplicaRow[]=[input])=>[root,row('conversation_message',message),...anchors,...items]};
}
const decode=(rows:ReplicaRow[])=>new NativeProjection().decode(rows,testScope);
const attachments=(rows:ReplicaRow[])=>decode(rows).messages[0]?.blocks.filter(block=>block.kind==='attachment')??[];
const closes:(()=>Promise<unknown>|void)[]=[];afterEach(async()=>{for(const close of closes.splice(0))await close();});

describe('canonical user attachment references in product Message summaries',()=>{
 for(const group of [false,true])it((group?'group':'single')+' uses only the exact canonical span without changing text, sender, detail or revision',()=>{
  const f=fixture(group),rows=f.rows(),before=JSON.stringify(rows),view=decode(rows),message=view.messages[0];
  expect(message.blocks).toEqual([{kind:'text',text:'Summary <&> stays exact'},expectedAttachment]);
  expect(message).toMatchObject({conversationId:'root',messageId:'message',turnId:'turn',revision:'7',state:'completed',sender:{memberId:'__user__',actor:{kind:'unresolved'}}});
  expect(view.items.find(value=>value.itemId==='input')?.blocks).toEqual(messageBlocks(data));
  expect(JSON.stringify(message)).not.toContain('must-not-leak');expect(JSON.stringify(rows)).toBe(before);
 });
 for(const change of ['source','turn','before','after','missing-start','missing-end','inverted','deleted-row','deleted-item','deleted-message'] as const)it('does not recover from '+change,()=>{
  const f=fixture();let input=f.input;
  if(change==='source')input=f.item('input','2','user_message',data,{conversation_id:'other'});
  if(change==='turn')input=f.item('input','2','user_message',data,{turn_id:'other'});
  if(change==='before')input=f.item('input','0','user_message');if(change==='after')input=f.item('input','4','user_message');
  if(change==='missing-start')f.message.start_item_id='absent';if(change==='missing-end')f.message.end_item_id='absent';
  if(change==='inverted')[f.message.start_item_id,f.message.end_item_id]=[f.message.end_item_id,f.message.start_item_id];
  if(change==='deleted-row')input={...input,deleted:true};if(change==='deleted-item')input=f.item('input','2','user_message',data,{op:'delete'});
  if(change==='deleted-message')f.message.deleted_at='1';
  expect(attachments(f.rows([input]))).toEqual([]);
 });
 for(const kind of ['assistant_message','tool_call','reasoning','error'] as const)it('never uses '+kind+' attachment-shaped data',()=>{const f=fixture();expect(attachments(f.rows([f.item('input','2',kind)]))).toEqual([]);});
 for(const member of ['member','__system__'])it('never augments sender '+member,()=>{const f=fixture();f.message.member_id=member;expect(attachments(f.rows())).toEqual([]);});
 for(const inputParts of [[],null,'invalid',[{type:'attachment',attachmentId:'summary-id',name:'summary.txt'}]])it('honors an explicitly declared summary inputParts '+JSON.stringify(inputParts),()=>{
  const f=fixture();f.message.summary_output_json={text:'summary owner text',inputParts};
  expect(attachments(f.rows())).toEqual(inputParts instanceof Array&&inputParts.length?[{kind:'attachment',attachmentId:'summary-id',name:'summary.txt'}]:[]);
 });
 for(const summary of [undefined,null,[],''])it('does not infer attachments from an absent or nonobject summary '+String(summary),()=>{
  const f=fixture();f.message.summary_output_json=summary;expect(attachments(f.rows())).toEqual([]);
 });
 it('supports the exact one-item user span recorded in the real failure',()=>{
  const f=fixture();f.message.start_item_id='input';f.message.end_item_id='input';expect(attachments(f.rows())).toEqual([expectedAttachment]);
 });
 it('rejects a negative item position instead of accepting an invalid span',()=>{
  const f=fixture();expect(()=>decode(f.rows([f.item('input','-1','user_message')]))).toThrow();
 });
 for(const redacted of ['summary','item'] as const)it('does not restore attachment references after '+redacted+' redaction',()=>{
  const f=fixture();if(redacted==='summary')f.message.summary_output_json.contentRedacted=true;
  expect(attachments(f.rows(redacted==='item'?[f.item('input','2','user_message',{...data,contentRedacted:true})]:undefined))).toEqual([]);
 });
 for(const value of [{content:[attachment]},{preparedContent:[attachment]},{text:'file:///private/formal-id'},{artifacts:[attachment]},null,[]])it('ignores noncanonical input containers '+JSON.stringify(value),()=>{
  const f=fixture();expect(attachments(f.rows([f.item('input','2','user_message',value)]))).toEqual([]);
 });
 it('rejects malformed canonical JSON rather than repairing it from a different projection',()=>{
  const f=fixture();f.message.summary_output_json='{bad';expect(()=>decode(f.rows())).toThrow();
  f.message.summary_output_json={text:'summary'};expect(()=>decode(f.rows([f.item('input','2','user_message',data,{data_json:'{bad'})]))).toThrow();
 });
 it('deduplicates identical canonical references within and across user items',()=>{
  const f=fixture();expect(attachments(f.rows([f.item('input','2','user_message',{inputParts:[attachment,{...attachment}]}),f.item('copy','2','user_message',{inputParts:[{...attachment,size:'53'}]})]))).toEqual([expectedAttachment]);
 });
 for(const changed of [{name:'conflicting.txt'},{size:54},{mime:'image/png'},{kind:'image'}])it('rejects conflicting valid metadata for the same formal ID '+JSON.stringify(changed),()=>{
  const f=fixture();expect(attachments(f.rows([f.item('input','2','user_message',{inputParts:[attachment,{...attachment,...changed}]})]))).toEqual([]);
  expect(attachments(f.rows([f.input,f.item('copy','2','user_message',{inputParts:[{...attachment,...changed}]})]))).toEqual([]);
 });
 it('retains two distinct formal attachments in original span order',()=>{
  const f=fixture(),other={...attachment,attachmentId:'second',name:'second.txt'};
  expect(attachments(f.rows([f.item('input','2','user_message',{inputParts:[attachment,other]})]))).toEqual([expectedAttachment,{...expectedAttachment,attachmentId:'second',name:'second.txt'}]);
 });
 it('uses native positions rather than Item arrival order for distinct references',()=>{
  const f=fixture();f.message.start_item_id='first';f.message.end_item_id='second';
  const first=f.item('first','1','user_message',{inputParts:[attachment]}),second=f.item('second','2','user_message',{inputParts:[{...attachment,attachmentId:'second-id',name:'second.txt'}]});
  expect(attachments([...f.rows([]).slice(0,2),second,first])).toEqual([expectedAttachment,{...expectedAttachment,attachmentId:'second-id',name:'second.txt'}]);
 });
 it('updates the actual public message observer after only item arrival and item metadata updates',async()=>{
  const f=fixture(),integration=new FixtureIntegration({execute:vi.fn(async()=>({state:'unknown' as const})),query:vi.fn(async()=>({state:'unknown' as const}))});
  (integration as Integration).recipe=new NativeProjection();const service=new Service(integration,new IDBFactory(),crypto.randomUUID()),manager=new ConversationManager(service);closes.push(()=>service.close());
  const ref={runtimeId:'runtime',conversationId:'root'},snapshots:any[]=[],errors:unknown[]=[];
  const subscription=await manager.subscribeMessages({},ref,{onSnapshot:value=>snapshots.push(value),onError:value=>errors.push(value)});closes.push(()=>subscription.unsubscribe());
  const store=async(checkpoint:string,predecessor:string|null,rows:ReplicaRow[])=>integration.sink!.store({scope:testScope,streamId:'attachment',checkpoint,predecessor,phase:{kind:'incremental'},changes:rows.map(value=>({op:'upsert',row:value}))} as StoreBatch);
  await store('1',null,f.rows([]));await vi.waitFor(()=>expect(snapshots.at(-1)?.data.items[0]?.blocks).toEqual([{kind:'text',text:'Summary <&> stays exact'}]));
  await store('2','1',[f.input]);await vi.waitFor(()=>expect(snapshots.at(-1)?.data.items[0]?.blocks).toEqual([{kind:'text',text:'Summary <&> stays exact'},expectedAttachment]));
  await store('3','2',[f.item('input','2','user_message',{...data,inputParts:[{...attachment,name:'updated.txt'}]}, {},'2')]);
  await vi.waitFor(()=>expect(snapshots.at(-1)?.data.items[0]?.blocks[1]?.name).toBe('updated.txt'));
  expect(snapshots.at(-1)?.data.items[0]?.revision).toBe('7');expect(errors).toEqual([]);expect(integration.command.execute).not.toHaveBeenCalled();expect(integration.command.query).not.toHaveBeenCalled();
  expect((await manager.getMessageDetail({}, {...ref,messageId:'message'})).data?.items.find(value=>value.itemId==='input')?.blocks[1]).toMatchObject({attachmentId:'formal-id',name:'updated.txt'});
 });
 it('also derives the attachment through independent IM history without a Runtime RPC or fabricated Message revision',async()=>{
  const f=fixture(),groupId='agv_'+'a'.repeat(64),group={groupId,conversationId:'root',controllerUserId:'agi-owner',conversationIdIm:'agc_root',membershipGeneration:1,memberRevision:1,status:'ready',groupName:'Root',joinedAfterSeq:'0',persistedSeq:'100',localState:'ok'} as VisibleGroup;
  const records:HistoryRecord[]=[],add=(rows:ReplicaRow[])=>rows.forEach(value=>records.push({seq:String(records.length+1),senderUserId:'agi-owner',messageId:'im-'+records.length,clientMessageId:'client-'+records.length,data:JSON.parse(JSON.stringify({type:agOutboxType,machineId:'agi-owner',rootConversationId:'root',row:value.data}))}));add(f.rows([]));
  const ports:HistoryPorts={principal:{tenantId:'tenant',userId:'human'},controller:()=> 'agi-owner',runtime:()=> 'runtime',valid:()=>true,resolve:vi.fn(async()=>group),batch:vi.fn(async()=>group),history:vi.fn(async(id,after)=>{const values=records.filter(value=>BigInt(value.seq)>BigInt(after));return {groupId:id,records:values,snapshotMaxSeq:String(records.length),nextAfterSeq:values.at(-1)?.seq??after,more:false};})};
  const reader=new ConversationHistoryReader(ports);closes.push(()=>reader.close());
  expect((await reader.list({conversationId:'root'})).data.items[0].blocks).toEqual([{kind:'text',text:'Summary <&> stays exact'}]);
  add([f.input]);reader.notify(groupId);const result=await reader.list({conversationId:'root'});
  expect(result.data.items[0].blocks).toEqual([{kind:'text',text:'Summary <&> stays exact'},expectedAttachment]);expect(result.data.items[0].revision).toBe('7');expect(result.projection.controlReady).toBe(false);
 });
});
