import { expect, it, vi } from 'vitest';
import { hubActivities } from './hub-activity';
import type { ReplicaRow } from './ports';
import { NativeProjection } from './native-projection';
import { FixtureIntegration, testScope } from './test-fixture';
import { ConversationManager } from '../../../manager/conversation-manager';
import { Service } from './service';
import { IDBFactory } from 'fake-indexeddb';
const scope={tenantId:'t',userId:'u',runtimeId:'r',installationId:'i',authGeneration:'g'};
function frame(seq:number,type:string,body:object={},extra:object={}):ReplicaRow {
 return {table:'native_outbox',key:String(seq),version:String(seq),data:{ID:seq,Source:'hub',DataType:'hub_frame',RootConversationID:'c',Payload:JSON.stringify({frame_type:type,body:{type,...body},visibility:'public',sequence:seq,conversation_id:'c',run_id:'run',...extra})}};
}
it('streams public reasoning, text, tool arguments and results without waiting for Store spans',()=>{
 const rows=[frame(1,'REASONING_MESSAGE_START',{messageId:'thought'}),frame(2,'REASONING_MESSAGE_CONTENT',{messageId:'thought',delta:'Thinking'}),frame(3,'TEXT_MESSAGE_CONTENT',{messageId:'text',delta:'Hello'}),frame(4,'TOOL_CALL_START',{toolCallId:'tool',toolCallName:'read'}),frame(5,'TOOL_CALL_ARGS',{toolCallId:'tool',delta:'{"path":"demo"}'}),frame(6,'TOOL_CALL_RESULT',{toolCallId:'tool',content:'read result'})];
 let v=hubActivities(rows,scope,new Set());expect(v.map(a=>[a.kind,a.text,a.state])).toEqual([['reasoning','Thinking','running'],['text','Hello','running'],['tool','{"path":"demo"}','completed']]);expect(v[2].result).toBe('read result');
 const copy=JSON.stringify(rows);v=hubActivities([...rows,...rows,frame(7,'RUN_FINISHED')],scope,new Set());expect(v[0].frameCount).toBe(2);expect(v.every(a=>a.state==='completed')).toBe(true);expect(JSON.stringify(rows)).toBe(copy);
});
it('keeps runs and source conversations distinct; hides internal frames, users and deleted conversations',()=>{
 const rows=[frame(1,'TEXT_MESSAGE_CONTENT',{messageId:'same',delta:'A'}),frame(1,'TEXT_MESSAGE_CONTENT',{messageId:'same',delta:'B'},{run_id:'other'}),frame(2,'REASONING_MESSAGE_CONTENT',{messageId:'hidden',delta:'secret'},{visibility:'internal'}),frame(3,'TEXT_MESSAGE_CONTENT',{messageId:'user',delta:'user',role:'user'})];
 expect(hubActivities(rows,scope,new Set()).map(a=>a.text)).toEqual(['A','B']);expect(hubActivities(rows,scope,new Set(['c']))).toEqual([]);
 expect(hubActivities([frame(1,'TEXT_MESSAGE_CONTENT',{delta:'foreign',messageId:'x'},{conversation_id:'child'})],scope,new Set())).toEqual([]);
});
it('handles replacement, source-sequence conflicts, missing starts and errors',()=>{
 const rows=[frame(1,'TEXT_MESSAGE_CONTENT',{messageId:'m',delta:'old'}),frame(2,'TEXT_MESSAGE_CONTENT',{messageId:'m',delta:'new',replace:true}),frame(3,'RUN_ERROR',{message:'failed'})];
 const view=hubActivities(rows,scope,new Set());expect(view[0]).toMatchObject({text:'new',state:'failed'});expect(view[1]).toMatchObject({kind:'error',text:'failed'});
 expect(hubActivities([rows[0],frame(1,'TEXT_MESSAGE_CONTENT',{messageId:'m',delta:'conflict'})],scope,new Set())).toEqual([]);
});
it('honors terminal redaction, Store redaction and deletion even before or after late frames',()=>{
 const hub=[frame(1,'REASONING_MESSAGE_CONTENT',{messageId:'m',delta:'old secret'}),frame(2,'TEXT_MESSAGE_CONTENT',{messageId:'text',delta:'old reply'})];
 const store=(patch:object):ReplicaRow=>({table:'native_outbox',key:'store',version:'3',data:{Source:'store',DataType:'conversation_message',Payload:JSON.stringify({conversation_id:'c',source_conversation_id:'c',turn_id:'run',...patch})}});
 for(const gate of [frame(3,'RUN_FINISHED',{contentRedacted:true}),store({summary_output_json:{contentRedacted:true}}),store({op:'delete'}),store({deleted_at:10})]){
   expect(hubActivities([...hub,gate],scope,new Set())).toEqual([]);
   expect(hubActivities([gate,...hub],scope,new Set())).toEqual([]);
 }
});
it('uses canonical tool START snapshots and complete reasoning END content',()=>{
 const rows=[frame(1,'TOOL_CALL_START',{toolCallId:'t',toolCallName:'read',part:{state:{input:{path:'file'}}}}),frame(2,'TOOL_CALL_START',{toolCallId:'t',toolCallName:'read',part:{state:{input:{path:'file'}}}}),frame(3,'REASONING_MESSAGE_CONTENT',{messageId:'thought',delta:'draft'}),frame(4,'REASONING_MESSAGE_END',{messageId:'thought',content:'complete thought'})];
 const view=hubActivities(rows,scope,new Set());expect(JSON.parse(view[0].text)).toEqual({path:'file'});expect(view[1]).toMatchObject({text:'complete thought',state:'completed'});
 expect(hubActivities([rows[3]],scope,new Set())[0].text).toBe('complete thought');
});
it('replaces the START input snapshot with ARGS deltas instead of duplicating it',()=>{
 const rows=[frame(1,'TOOL_CALL_START',{toolCallId:'t',toolCallName:'read',part:{state:{input:{path:'demo'}}}}),frame(2,'TOOL_CALL_ARGS',{toolCallId:'t',delta:'{"path":"demo"}'})];
 expect(JSON.parse(hubActivities(rows,scope,new Set())[0].text)).toEqual({path:'demo'});
});
it('keeps user role across role-less content frames',()=>{
 expect(hubActivities([frame(1,'TEXT_MESSAGE_START',{messageId:'m',role:'user'}),frame(2,'TEXT_MESSAGE_CONTENT',{messageId:'m',delta:'user'})],scope,new Set())).toEqual([]);
});
it('uses the durable Turn identity when an otherwise public frame omits the top-level run',()=>{
 const row=frame(1,'TOOL_CALL_START',{toolCallId:'tool',toolCallName:'read'});
 const p=JSON.parse(row.data.Payload as string);delete p.run_id;
 row.data.Payload=JSON.stringify(p);row.data.TurnID='run';
 expect(hubActivities([row],scope,new Set())).toMatchObject([{turnId:'run',kind:'tool',name:'read'}]);
 delete row.data.TurnID;
 expect(hubActivities([row],scope,new Set())).toEqual([]);
});
it('rejects contradictory root, run and message identities',()=>{
 const root=frame(1,'TEXT_MESSAGE_CONTENT',{messageId:'m',delta:'wrong root'},{presentation_conversation_id:'other'});
 const run=frame(2,'TEXT_MESSAGE_CONTENT',{messageId:'m',delta:'wrong run',runId:'other'});
 const message=frame(3,'TEXT_MESSAGE_CONTENT',{messageId:'m',delta:'wrong message'},{message_id:'other'});
 expect(hubActivities([root,run,message],scope,new Set())).toEqual([]);
});
it('notifies the public conversation subscription while Hub frames are still streaming',async()=>{
 const integration=new FixtureIntegration();integration.recipe=new NativeProjection();
 const service=new Service(integration,new IDBFactory(),crypto.randomUUID());
 try {
  const manager=new ConversationManager(service),seen:string[]=[];
  const subscription=await manager.subscribeExecutionActivity({}, {runtimeId:testScope.runtimeId,conversationId:'c'}, {
   onSnapshot:s=>seen.push(s.data.find(a=>a.kind==='reasoning')?.text || ''),onError:()=>{},
  });
  const preview=(seq:number,delta:string)=>{
   const row=frame(seq,'REASONING_MESSAGE_CONTENT',{messageId:'thought',delta});
   service.replica.preview(testScope,[row]);
  };
  preview(1,'Thinking');
  await vi.waitFor(()=>expect(seen).toContain('Thinking'));
  preview(2,' further');
  await vi.waitFor(()=>expect(seen).toContain('Thinking further'));
  subscription.unsubscribe();
 } finally {await service.close();}
});
