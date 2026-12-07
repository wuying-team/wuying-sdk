import { expect, it } from 'vitest';
import { NativeProjection, nativeEntityKey } from './native-projection';
import type { ReplicaRow, Scope } from './ports';
const scope: Scope = { tenantId:'t', userId:'u', runtimeId:'r', installationId:'i', authGeneration:'g' };
function frame(id:number,sequence:number,type:string,body:object) {
 const data={ID:id,Source:'hub',DataType:'hub_frame',EntityKey:'m',RootConversationID:'root',Payload:JSON.stringify({sequence,timestamp:sequence,frame_type:type,body:{type,messageId:'m',...body},conversation_id:'child',presentation_conversation_id:'root',run_id:'run',message_id:'m',visibility:'public'})};
 return {table:'native_outbox',key:nativeEntityKey(data),version:String(id),data};
}
const frames=()=>[frame(1,1,'TEXT_MESSAGE_START',{role:'assistant'}),frame(2,2,'TEXT_MESSAGE_CONTENT',{delta:'Hello'}),frame(3,3,'TEXT_MESSAGE_END',{})];
function product(p:object={}):ReplicaRow {
 return {table:'native_outbox',key:'product',version:'10',data:{Source:'store',DataType:'conversation_message',Payload:JSON.stringify({op:'upsert',id:'product',conversation_id:'root',source_conversation_id:'child',turn_id:'run',member_id:'member',start_item_id:'child:msg_m',end_item_id:'child:msg_m',created_at:'1',revision:'1',message_sequence:'1',execution_status:'running',summary_output_json:{},...p})}};
}
const decode=(rows:ReplicaRow[])=>new NativeProjection().decode(rows,scope);
it('deduplicates replayed Hub events across outbox IDs without mutating archives or accumulating reads',()=>{
 const rows=[...frames(),frame(9,2,'TEXT_MESSAGE_CONTENT',{delta:'Hello'})]; const before=JSON.stringify(rows);
 expect(decode(rows).messages[0].blocks).toEqual([{kind:'text',text:'Hello'}]);
 expect(decode(rows)).toEqual(decode([...rows].reverse())); expect(JSON.stringify(rows)).toBe(before);
});
it('does not guess conflicting payloads for one source sequence',()=>{
 expect(decode([...frames(),frame(9,2,'TEXT_MESSAGE_CONTENT',{delta:'other'})]).messages).toEqual([]);
});
it('uses one Store bubble and never concatenates a persisted summary with archived text',()=>{
 const rows=[...frames(),product()]; expect(decode(rows).messages).toHaveLength(1);
 expect(decode(rows).messages[0]).toMatchObject({messageId:'product',state:'streaming',blocks:[{kind:'text',text:'Hello'}]});
 rows[3]=product({summary_output_json:{text:'Hello'},execution_status:'completed'});
 expect(decode(rows).messages).toHaveLength(1); expect(decode(rows).messages[0].blocks).toEqual([{kind:'text',text:'Hello'}]);
});
it('does not resurrect empty terminal or removed Store content',()=>{
 for(const state of ['completed','failed','cancelled','interrupted','folded']) expect(decode([...frames(),product({execution_status:state})]).messages[0].blocks).toEqual([]);
 expect(decode([...frames(),product({deleted_at:'8'})]).messages).toEqual([]);
 expect(decode([...frames(),product({op:'delete'})]).messages).toEqual([]);
});
it('recognizes an earlier text item covered by a multi-item Store bubble',()=>{
 const rows=[...frames(),product({end_item_id:'child:msg_later',summary_output_json:{text:'final combined'}})];
 expect(decode(rows).messages).toHaveLength(1); expect(decode(rows).messages[0].blocks).toEqual([{kind:'text',text:'final combined'}]);
});
it('keeps equal text at distinct source sequences and applies replacement exactly once',()=>{
 const rows=[...frames(),frame(4,4,'TEXT_MESSAGE_CONTENT',{delta:'Hello'})];
 expect(decode(rows).messages[0].blocks).toEqual([{kind:'text',text:'HelloHello'}]);
 rows.push(frame(5,5,'TEXT_MESSAGE_CONTENT',{delta:'new',replace:true}),frame(6,5,'TEXT_MESSAGE_CONTENT',{delta:'new',replace:true}));
 expect(decode(rows).messages[0].blocks).toEqual([{kind:'text',text:'new'}]);
});
it('matches an interior Item by Store positions and suppresses late Hub when Store arrived first',()=>{
 const item=(id:string,position:string):ReplicaRow=>({table:'native_outbox',key:id,version:'12',data:{Source:'store',DataType:'turn_item',Payload:JSON.stringify({op:'upsert',conversation_id:'child',turn_id:'run',msg_id:id,position,kind:'assistant_message',data_json:{text:'part'}})}});
 const rows=[product({start_item_id:'first',end_item_id:'last',summary_output_json:{text:'authoritative'}}),item('first','1'),item('child:msg_m','2'),item('last','3')];
 const before=decode(rows); const after=decode([...rows,...frames()]);
 expect(after.messages).toEqual(before.messages); expect(after.items).toEqual(before.items);
});
it('does not invent an extra bubble while Store span Item rows are still missing',()=>{
 const rows=[...frames(),product({start_item_id:'first',end_item_id:'last',summary_output_json:{text:'authoritative'}})];
 expect(decode(rows).messages).toHaveLength(1);
 expect(decode(rows).messages[0].blocks).toEqual([{kind:'text',text:'authoritative'}]);
});

it.each(['m','msg_m'])('streams a public trailing text with message ID %s after a complete reasoning prefix', (messageId)=>{
 const hubFrame=(id:number,seq:number,type:string,body:object)=>{
  const row=frame(id,seq,type,body); const p=JSON.parse(row.data.Payload);
  p.message_id=messageId; p.body.messageId=messageId; row.data.Payload=JSON.stringify(p); return row;
 };
 const item=(id:string,position:string,kind:string):ReplicaRow=>({table:'native_outbox',key:id,version:'12',data:{Source:'store',DataType:'turn_item',Payload:JSON.stringify({op:'upsert',conversation_id:'child',turn_id:'run',msg_id:id,position,kind,status:'streaming',data_json:{text:'private reasoning'}})}});
 const base=[product({start_item_id:'thought'}),item('thought','1','reasoning'),item('child:msg_m','2','assistant_message')];
 const start=hubFrame(1,1,'TEXT_MESSAGE_START',{role:'assistant'});
 const partial=hubFrame(2,2,'TEXT_MESSAGE_CONTENT',{delta:'Hel'});
 const rest=hubFrame(3,3,'TEXT_MESSAGE_CONTENT',{delta:'lo'});
 const rows=[...base,start,partial]; const original=JSON.stringify(rows);
 expect(decode(rows).messages).toMatchObject([{messageId:'product',state:'streaming',blocks:[{kind:'text',text:'Hel'}]}]);
 expect(decode([...rows,rest]).messages).toMatchObject([{messageId:'product',blocks:[{kind:'text',text:'Hello'}]}]);
 expect(decode([...rows,rest,rest]).messages).toHaveLength(1);
 expect(JSON.stringify(decode(rows).messages)).not.toContain('private reasoning');
 expect(JSON.stringify(rows)).toBe(original);
 rows[0]=product({start_item_id:'thought',execution_status:'completed',summary_output_json:{text:'Final'}});
 expect(decode([...rows,rest]).messages).toMatchObject([{messageId:'product',state:'completed',blocks:[{kind:'text',text:'Final'}]}]);
 for (const kind of ['assistant_message','user_message','tool_call']) {
  expect(decode([base[0],item('thought','1',kind),base[2],start,partial]).messages[0].blocks).toEqual([]);
 }
 expect(decode([base[0],base[2],start,partial]).messages[0].blocks).toEqual([]);
 expect(decode([base[0],base[1],item('child:msg_m','3','assistant_message'),start,partial]).messages[0].blocks).toEqual([]);
});

it('keeps the Store message revision across Hub preview and final hydration',()=>{
 const hub=[frame(9001,1,'TEXT_MESSAGE_START',{role:'assistant'}),frame(9002,2,'TEXT_MESSAGE_CONTENT',{delta:'partial'})];
 const pending=decode([...hub,product({revision:'2',start_item_id:'',end_item_id:'',execution_status:'pending'})]).messages[0];
 const final=decode([...hub,product({revision:'3',execution_status:'completed',summary_output_json:{text:'complete answer'}})]).messages[0];
 expect(pending).toMatchObject({revision:'2',blocks:[{kind:'text',text:'partial'}]});
 expect(BigInt(final.revision)).toBeGreaterThanOrEqual(BigInt(pending.revision));
 expect(final).toMatchObject({revision:'3',state:'completed',blocks:[{kind:'text',text:'complete answer'}]});
 expect(decode([...hub,frame(9999,3,'TEXT_MESSAGE_CONTENT',{delta:'late'}),product({revision:'3',execution_status:'completed',summary_output_json:{text:'complete answer'}})]).messages[0]).toEqual(final);
});
