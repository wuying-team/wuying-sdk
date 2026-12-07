import {afterEach,describe,expect,it,vi} from 'vitest';
import type * as M from '../../../model/business';
import {LiveProcessProjection,LiveProcessRegistry} from './live-process';
import type {ReplicaRow} from './ports';
import {testScope} from './test-fixture';
const ref={runtimeId:testScope.runtimeId,conversationId:'root'};
const frame=(sequence:number,type:string,body:Record<string,unknown>={},extra:Record<string,unknown>={}):ReplicaRow=>({table:'native_outbox',key:String(sequence),version:String(sequence),data:{Source:'hub',DataType:'hub_frame',RootConversationID:'root',Payload:JSON.stringify({visibility:'public',conversation_id:'child',presentation_conversation_id:'root',run_id:'run',sequence:String(sequence),frame_type:type,body:{type,...body},...extra})}});
const message=(p:Record<string,unknown>={}):ReplicaRow=>({table:'native_outbox',key:'anchor',version:'1',data:{Source:'store',DataType:'conversation_message',Payload:JSON.stringify({id:'message',conversation_id:'root',source_conversation_id:'child',turn_id:'run',member_id:'member',revision:'1',...p})}});
const turn:M.Turn={...ref,turnId:'run',messageIds:['message'],state:'active',revision:'1'};
const presentation=(items:M.PresentationItem[],more:Partial<M.MessagePresentation>={}):M.MessagePresentation=>({schemaVersion:'1',snapshotRevision:'snapshot',message:{...ref,messageId:'message',turnId:'run',sender:{actor:{kind:'agent',runtimeId:'runtime',agentId:'agent'},memberId:'member'},blocks:[],state:'streaming',position:'1',createdAt:'1',revision:'1'},answer:{state:'unknown',itemIds:[],blocks:[],coverage:{state:'partial'}},process:{items,nextCursor:null,coverage:{state:'complete'}},...more});
const canonical=(payload:M.ProcessPayload,state:M.PresentationItem['state']='completed'):M.PresentationItem=>({itemId:payload.kind==='tool'?'tool_call':'msg_thought',messageId:'message',turnId:'run',memberId:'member',order:'2',revision:'4',kind:payload.kind,payload,state,...(payload.kind==='tool'?{toolCallId:'call'}:{})});
function setup(){const p=new LiveProcessProjection(testScope,ref);return {p,send:(...rows:ReplicaRow[])=>p.consume({conversationId:'root',source:'stream',rows}),items:()=>p.snapshot().items};}
afterEach(()=>vi.useRealTimers());
describe('APP-equivalent live process',()=>{
 it('exposes empty START immediately, accumulates reasoning and retains the longer END',()=>{
  const {send,items}=setup();send(frame(1,'REASONING_MESSAGE_START',{}, {message_id:'thought'}));
  expect(items()).toMatchObject([{kind:'reasoning',state:'running',payload:{text:''}}]);
  send(frame(2,'REASONING_MESSAGE_CONTENT',{delta:'long thought'}, {message_id:'thought'}),frame(3,'REASONING_MESSAGE_END',{content:'tail'}, {message_id:'thought'}));
  expect(items()).toMatchObject([{state:'completed',payload:{text:'long thought'}}]);
 });
 it('retains live reasoning beyond twenty minutes rather than expiring from START',()=>{
  vi.useFakeTimers();const {send,items}=setup();send(frame(1,'REASONING_MESSAGE_START',{}, {message_id:'thought'}));
  vi.advanceTimersByTime(21*60_000);send(frame(2,'REASONING_MESSAGE_CONTENT',{delta:'still running'}, {message_id:'thought'}));
  expect(items()[0].payload).toEqual({kind:'reasoning',text:'still running'});
 });
 it('does not mark TOOL_CALL_END as success and joins an independent RESULT',()=>{
  const {send,items}=setup();send(frame(1,'TOOL_CALL_START',{toolCallId:'call',toolCallName:'PowerShell'}));
  send(frame(2,'TOOL_CALL_ARGS',{toolCallId:'call',delta:'{"command":'}),frame(3,'TOOL_CALL_ARGS',{toolCallId:'call',delta:'"read"}'}),frame(4,'TOOL_CALL_END',{toolCallId:'call'}));
  expect(items()).toMatchObject([{state:'running',payload:{name:'PowerShell',input:{command:'read'}}}]);
  send(frame(5,'TOOL_CALL_RESULT',{toolCallId:'call',content:'failed result',isError:true}),frame(6,'TOOL_CALL_END',{toolCallId:'call'}));
  expect(items()).toHaveLength(1);expect(items()[0]).toMatchObject({state:'failed',payload:{output:'failed result'}});
 });
 it('uses explicit tool snapshots, real timing and cancellation, ignoring unrelated snapshots',()=>{
  const {send,items}=setup();send(frame(1,'ACTIVITY_SNAPSHOT',{activityType:'other',content:{toolCallId:'ignored',status:'complete'}}));
  send(frame(2,'ACTIVITY_SNAPSHOT',{activityType:'agent-gateway.tool.v1',content:{toolCallId:'call',toolName:'shell',status:'cancelled',part:{state:{input:0,output:false,time:{start:100,end:125}}}}}));
  expect(items()).toMatchObject([{kind:'tool',state:'cancelled',payload:{input:0,output:false},timing:{durationMs:'25'}}]);
 });
 it('preserves narration boundaries and separate repeated tools/owners',()=>{
  const {send,items}=setup();send(frame(1,'TEXT_MESSAGE_START',{role:'assistant'},{message_id:'text'}),frame(2,'TEXT_MESSAGE_CONTENT',{delta:'Step one'},{message_id:'text'}),frame(3,'TOOL_CALL_START',{toolCallId:'one',toolCallName:'shell'}),frame(4,'TOOL_CALL_START',{toolCallId:'two',toolCallName:'shell'}),frame(5,'TOOL_CALL_START',{toolCallId:'one',toolCallName:'shell'},{run_id:'another'}));
  expect(items().map(i=>i.kind)).toEqual(['progress_text','tool','tool','tool']);expect(new Set(items().map(i=>i.processId)).size).toBe(4);
 });
 it('deduplicates the same raw/durable Hub event without double-appending args or text',()=>{
  const {p,send,items}=setup();const row=frame(1,'REASONING_MESSAGE_CONTENT',{delta:'once'}, {message_id:'thought'});send(row);p.consume({conversationId:'root',source:'durable',rows:[row]});
  expect(items()[0].payload).toEqual({kind:'reasoning',text:'once'});expect(p.snapshot().diagnostics.duplicates).toBe(1);
 });
 it('reports conflicting identity as a gap and stops concatenating unverified suffixes',()=>{
  const {p,send,items}=setup();send(frame(1,'REASONING_MESSAGE_CONTENT',{delta:'first'}, {message_id:'thought'}));send(frame(1,'REASONING_MESSAGE_CONTENT',{delta:'conflict'}, {message_id:'thought'}));send(frame(2,'REASONING_MESSAGE_CONTENT',{delta:'unverified'}, {message_id:'thought'}));
  expect(items()[0].payload).toEqual({kind:'reasoning',text:'first'});expect(p.snapshot().coverage.reasonCode).toBe('CONFLICTING_EVENT');
 });
 it('rejects private/user/foreign and conflicting Run identities without guessing members',()=>{
  const {send,items}=setup();send(frame(1,'REASONING_MESSAGE_CONTENT',{delta:'secret'},{message_id:'x',visibility:'private'}),frame(2,'TEXT_MESSAGE_CONTENT',{role:'user',delta:'input'},{message_id:'u'}),frame(3,'REASONING_MESSAGE_CONTENT',{delta:'foreign'},{message_id:'f',presentation_conversation_id:'foreign'}),frame(4,'TOOL_CALL_START',{toolCallId:'call',runId:'wrong'}));
  expect(items()).toEqual([]);
  send(frame(5,'TOOL_CALL_START',{toolCallId:'call'}));expect(items()[0]).toMatchObject({scope:'unknown',runId:'run'});expect(items()[0].messageId).toBeUndefined();expect(items()[0].turnId).toBeUndefined();
 });
 it('binds Turn and member only through exact canonical facts, not the last bubble',()=>{
  const {p,send,items}=setup();send(frame(1,'REASONING_MESSAGE_CONTENT',{delta:'live'},{message_id:'thought'}));p.store([message()]);p.recovered(presentation([canonical({kind:'reasoning',text:'authoritative'})]),'child');
  expect(items()).toMatchObject([{turnId:'run',messageId:'message',memberId:'member',canonicalItemId:'msg_thought',orderDomain:'canonical',payload:{text:'authoritative'}}]);
 });
 it('does not overwrite newer raw content with an in-flight older detail response',()=>{
  const {p,send,items}=setup();p.reconcile([turn],[]);send(frame(1,'REASONING_MESSAGE_CONTENT',{delta:'first'},{message_id:'thought'}));const started=Number(p.snapshot().revision);send(frame(2,'REASONING_MESSAGE_CONTENT',{delta:' newer'},{message_id:'thought'}));
  p.recovered(presentation([canonical({kind:'reasoning',text:'first'})]),'child',started);
  expect(items()[0]).toMatchObject({messageId:'message',payload:{text:'first newer'},coverage:{state:'partial'}});
 });
 it('does not attach a similarly named tool from a different source conversation',()=>{
  const {p,send,items}=setup();send(frame(1,'TOOL_CALL_START',{toolCallId:'call'}));p.store([message({source_conversation_id:'different'})]);p.reconcile([turn],[presentation([canonical({kind:'tool',name:'shell'})])]);expect(items()[0].messageId).toBeUndefined();
 });
 it('removes a proved final answer from process only at sealing, preserving earlier narration',()=>{
  const {p,send,items}=setup();send(frame(1,'TEXT_MESSAGE_START',{role:'assistant'},{message_id:'earlier'}),frame(2,'TEXT_MESSAGE_CONTENT',{delta:'earlier'},{message_id:'earlier'}),frame(3,'TEXT_MESSAGE_START',{role:'assistant'},{message_id:'answer'}),frame(4,'TEXT_MESSAGE_CONTENT',{delta:'answer'},{message_id:'answer'}));p.store([message()]);
  const v=presentation([]);v.message.state='completed';v.answer={state:'final',itemIds:['child:msg_answer'],blocks:[],coverage:{state:'complete'}};p.recovered(v,'child');expect(items()).toHaveLength(1);expect(items()[0].payload).toMatchObject({blocks:[{text:'earlier'}]});
 });
 it('binds source-prefixed process IDs in both arrival orders and supports exact Run collision suffix',()=>{
  for(const first of ['live','history'])for(const suffix of ['', '~run']){
   const {p,send,items}=setup(),v=presentation([{...canonical({kind:'reasoning',text:'canonical'}),itemId:'child:msg_thought'+suffix}]);
   if(first==='live')send(frame(1,'REASONING_MESSAGE_CONTENT',{delta:'live'},{message_id:'thought'}));
   p.recovered(v,'child');
   if(first==='history')send(frame(1,'REASONING_MESSAGE_START',{}, {message_id:'thought'}));
   expect(items()).toHaveLength(1);expect(items()[0]).toMatchObject({scope:'message',canonicalItemId:'child:msg_thought'+suffix});
  }
 });
 it('suppresses only the observed exact sealed answer on late replay, preserving other narration and Runs',()=>{
  const {p,send,items}=setup(),v=presentation([]);v.message.state='completed';v.answer={state:'final',itemIds:['child:msg_answer~run'],blocks:[],coverage:{state:'complete'}};
  send(frame(1,'TEXT_MESSAGE_START',{role:'assistant'},{message_id:'answer'}),frame(2,'TEXT_MESSAGE_CONTENT',{delta:'answer'},{message_id:'answer'}));p.recovered(v,'child');
  send(frame(3,'TEXT_MESSAGE_START',{role:'assistant'},{message_id:'earlier'}),frame(4,'TEXT_MESSAGE_CONTENT',{delta:'answer'},{message_id:'earlier'}),frame(5,'TEXT_MESSAGE_START',{role:'assistant'},{message_id:'answer',run_id:'other'}),frame(6,'TEXT_MESSAGE_CONTENT',{delta:'answer'},{message_id:'answer',run_id:'other'}),frame(7,'TEXT_MESSAGE_END',{content:'answer'},{message_id:'answer'}));
  expect(items()).toHaveLength(2);expect(items().map(i=>i.runId)).toEqual(['run','other']);
 });
 it('keeps both live entries when different wire IDs normalize to the same answer',()=>{
  const {p,send,items}=setup(),v=presentation([]);v.message.state='completed';v.answer={state:'final',itemIds:['child:msg_answer'],blocks:[],coverage:{state:'complete'}};
  send(frame(1,'TEXT_MESSAGE_START',{role:'assistant'},{message_id:'answer'}),frame(2,'TEXT_MESSAGE_CONTENT',{delta:'one'},{message_id:'answer'}),frame(3,'TEXT_MESSAGE_START',{role:'assistant'},{message_id:'msg_answer'}),frame(4,'TEXT_MESSAGE_CONTENT',{delta:'two'},{message_id:'msg_answer'}));
  p.recovered(v,'child');expect(items()).toHaveLength(2);
 });
 it('keeps a live entry when two answer IDs match its wire identity',()=>{
  const {p,send,items}=setup(),v=presentation([]);v.message.state='completed';v.answer={state:'final',itemIds:['msg_answer','child:msg_answer'],blocks:[],coverage:{state:'complete'}};
  send(frame(1,'TEXT_MESSAGE_START',{role:'assistant'},{message_id:'answer'}),frame(2,'TEXT_MESSAGE_CONTENT',{delta:'one'},{message_id:'answer'}));p.recovered(v,'child');expect(items()).toHaveLength(1);
 });
 it('never lets an undated cached answer retire newer live content',()=>{
  const {p,send,items}=setup(),v=presentation([]);v.message.state='completed';v.answer={state:'final',itemIds:['child:msg_answer'],blocks:[],coverage:{state:'complete'}};
  p.store([message()]);send(frame(1,'TEXT_MESSAGE_START',{role:'assistant'},{message_id:'answer'}),frame(2,'TEXT_MESSAGE_CONTENT',{delta:'new'},{message_id:'answer'}));p.reconcile([turn],[v]);expect(items()).toHaveLength(1);
 });
 it('clears a final fence when authoritative detail becomes unavailable or partial',()=>{
  for(const mode of ['missing','partial']){
   const {p,send,items}=setup(),v=presentation([]);v.message.state='completed';v.answer={state:'final',itemIds:['child:msg_answer'],blocks:[],coverage:{state:'complete'}};
   send(frame(1,'TEXT_MESSAGE_START',{role:'assistant'},{message_id:'answer'}),frame(2,'TEXT_MESSAGE_CONTENT',{delta:'first'},{message_id:'answer'}));p.recovered(v,'child');expect(items()).toHaveLength(0);
   if(mode==='missing')p.messageUnavailable('message');else {v.answer.coverage={state:'partial'};p.recovered(v,'child');}
   send(frame(3,'TEXT_MESSAGE_END',{content:'later'},{message_id:'answer'}));expect(items()).toHaveLength(1);
  }
 });
 it('does not consume a partial answer, a foreign source, an incorrect suffix or a newer live update',()=>{
  const {p,send,items}=setup();send(frame(1,'TEXT_MESSAGE_START',{role:'assistant'},{message_id:'answer'}),frame(2,'TEXT_MESSAGE_CONTENT',{delta:'first'},{message_id:'answer'}));
  const started=Number(p.snapshot().revision);send(frame(3,'TEXT_MESSAGE_CONTENT',{delta:' newer'},{message_id:'answer'}));
  const v=presentation([]);v.message.state='completed';v.answer={state:'final',itemIds:['child:msg_answer'],blocks:[],coverage:{state:'complete'}};
  p.recovered(v,'child',started);expect(items()).toHaveLength(1);
  v.answer.coverage={state:'partial'};p.reconcile([turn],[v]);expect(items()).toHaveLength(1);
  v.answer.coverage={state:'complete'};v.answer.itemIds=['other:msg_answer','child:msg_answer~other'];p.reconcile([turn],[v]);expect(items()).toHaveLength(1);
 });
 it('clears redacted/deleted content and rejects late raw/recovery results',()=>{
  const {p,send,items}=setup();send(frame(1,'REASONING_MESSAGE_CONTENT',{delta:'visible'},{message_id:'thought'}));p.store([message({summary_output_json:{contentRedacted:true}})]);send(frame(2,'REASONING_MESSAGE_CONTENT',{delta:'late'},{message_id:'thought'}));p.recovered(presentation([canonical({kind:'reasoning',text:'old'})]),'child');expect(items()).toEqual([]);
  p.consume({conversationId:'root',source:'stream',access:'revoked',rows:[]});expect(p.snapshot().coverage.reasonCode).toBe('CONTENT_UNAVAILABLE');
 });
 it('handles more than 32 completed streams and 100 tools without dropping later work',()=>{
  const {p,items}=setup();for(let n=1;n<=120;n++){
   p.consume({conversationId:'root',source:'stream',stream:{id:'s'+n,sequence:'1'},rows:[frame(n*3,'TOOL_CALL_START',{toolCallId:'call'+n})]});
   p.consume({conversationId:'root',source:'stream',stream:{id:'s'+n,sequence:'2',closed:true},rows:[frame(n*3+1,'TOOL_CALL_RESULT',{toolCallId:'call'+n,content:'ok'})]});
  }expect(items()).toHaveLength(120);expect(p.snapshot().diagnostics.limited).toBe(false);
 });
 it('makes item/stream pressure explicit and bounds growing argument buffers',()=>{
  const {p,send}=setup();for(let n=1;n<=65;n++)p.consume({conversationId:'root',source:'stream',stream:{id:'s'+n,sequence:'1'},rows:[frame(n,'TOOL_CALL_START',{toolCallId:'c'+n})]});
  expect(p.snapshot().diagnostics.limited).toBe(true);expect(p.snapshot().items.length).toBeLessThanOrEqual(64);
  const x=setup();for(let n=1;n<=12;n++)x.send(frame(n,'TOOL_CALL_ARGS',{toolCallId:'large',delta:'x'.repeat(30000)}));expect(x.p.snapshot().diagnostics.limited).toBe(true);expect(JSON.stringify(x.items()).length).toBeLessThan(270000);
 });
 it('shares one scope/root, frees the last subscriber and isolates replacement authorization',()=>{
  const r=new LiveProcessRegistry(),a=r.acquire(testScope,ref),b=r.acquire(testScope,ref);expect(a.projection).toBe(b.projection);a.release();expect(r.get(testScope,ref)).toBe(b.projection);b.release();expect(r.get(testScope,ref)).toBeUndefined();
  const c=r.acquire({...testScope,authGeneration:'new'},ref);expect(c.projection.snapshot().items).toEqual([]);r.revoke(testScope);expect(r.get({...testScope,authGeneration:'new'},ref)).toBe(c.projection);r.close();
 });
});

it('does not expose user deltas without role or text without an assistant START',()=>{
 const {send,items}=setup();send(frame(1,'TEXT_MESSAGE_START',{role:'user'},{message_id:'user'}),frame(2,'TEXT_MESSAGE_CONTENT',{delta:'private input'},{message_id:'user'}),frame(3,'TEXT_MESSAGE_CONTENT',{delta:'unbound'},{message_id:'unknown'}));expect(items()).toEqual([]);
});

it('merges canonical-first process with subsequent raw identity without duplicate rows',()=>{
 const {p,send,items}=setup();const v=presentation([canonical({kind:'reasoning',text:'first'},'running')]);p.recovered(v,'child');send(frame(1,'REASONING_MESSAGE_START',{}, {message_id:'thought'}),frame(2,'REASONING_MESSAGE_CONTENT',{delta:'first newer'},{message_id:'thought'}));p.reconcile([turn],[v]);expect(items()).toHaveLength(1);expect(items()[0].payload).toMatchObject({text:'first newer'});
});
it('does not let the same complete cache revision replace a newer live update',()=>{
 const {p,send,items}=setup();send(frame(1,'REASONING_MESSAGE_CONTENT',{delta:'first'},{message_id:'thought'}));const v=presentation([canonical({kind:'reasoning',text:'first'},'running')]);p.recovered(v,'child');send(frame(2,'REASONING_MESSAGE_CONTENT',{delta:' newer'},{message_id:'thought'}));p.reconcile([turn],[v]);expect(items()[0]).toMatchObject({payload:{text:'first newer'},coverage:{state:'partial'}});
});
it('purges live bodies on redacted authorized detail and rejects later replay',()=>{
 const {p,send,items}=setup();send(frame(1,'REASONING_MESSAGE_CONTENT',{delta:'visible'},{message_id:'thought'}));const v=presentation([]);v.process.coverage={state:'partial',reasonCode:'CONTENT_REDACTED'};p.recovered(v,'child');send(frame(2,'REASONING_MESSAGE_CONTENT',{delta:'late'},{message_id:'thought'}));expect(items()).toEqual([]);
});
it.each(['minimal','change-delete'])('purges anchored message for %s tombstones',kind=>{
 const {p,send,items}=setup();p.store([message()]);send(frame(1,'REASONING_MESSAGE_CONTENT',{delta:'visible'},{message_id:'thought'}));p.store([kind==='minimal'?message({source_conversation_id:undefined,turn_id:undefined,op:'delete'}):{table:'native_outbox',key:'anchor',version:'2',data:{},deleted:true}]);send(frame(2,'REASONING_MESSAGE_CONTENT',{delta:'late'},{message_id:'thought'}));expect(items()).toEqual([]);
});
it('does not charge completed Turns with unknown item outcomes against eight live Runs',()=>{
 const {p,send,items}=setup(),turns:M.Turn[]=[];
 for(let n=0;n<9;n++){const run='run'+n;send(frame(n+1,'TOOL_CALL_START',{toolCallId:'call'+n},{run_id:run}));turns.push({...turn,turnId:run,state:'completed'});p.reconcile(turns,[]);}expect(items()).toHaveLength(9);expect(p.snapshot().diagnostics.limited).toBe(false);
});
it.each(['cancel','abort'])('uses APP tool_status alias %s',status=>{
 const {send,items}=setup();send(frame(1,'ACTIVITY_SNAPSHOT',{activity_type:'agent-gateway.tool.v1',content:{tool_call_id:'call',tool_status:status}}));expect(items()[0].state).toBe('cancelled');
});
it('binds provider Run/client Turn alias without regressing an authoritative completed tool on replay',()=>{
 const {p,send,items}=setup();p.recovered(presentation([canonical({kind:'tool',name:'Shell',output:'done'})]),'child');
 send(frame(1,'TOOL_CALL_START',{toolCallId:'call',clientRunId:'run'},{run_id:'provider'}),frame(2,'TOOL_CALL_END',{toolCallId:'call',clientRunId:'run'},{run_id:'provider'}));
 expect(items()).toHaveLength(1);expect(items()[0]).toMatchObject({runId:'provider',turnId:'run',state:'completed',payload:{output:'done'},legacyActivityId:JSON.stringify(['root','child','provider','tool','call'])});
});
it('keeps canonical-only Run unknown rather than inventing it from a client Turn',()=>{
 const {p,items}=setup();p.recovered(presentation([canonical({kind:'tool',name:'Shell'})]),'child');expect(items()[0].turnId).toBe('run');expect(items()[0].runId).toBeUndefined();
});
it('does not let an old unsubscribe remove a replacement registry entry for the same key',()=>{
 const r=new LiveProcessRegistry(),a=r.acquire(testScope,ref);r.revoke(testScope);const b=r.acquire(testScope,ref);a.release();expect(r.get(testScope,ref)).toBe(b.projection);b.release();
});
it('uses APP nested snake-case client Run alias for Turn ownership',()=>{
 const {p,send,items}=setup();p.reconcile([turn],[]);send(frame(1,'TOOL_CALL_START',{toolCallId:'call',value:{client_run_id:'run'}},{run_id:'provider'}));expect(items()[0]).toMatchObject({turnId:'run',runId:'provider',scope:'turn'});
});
it('retains security ownership as long as the corresponding body, beyond the recent anchor budget',()=>{
 const {p,send,items}=setup();send(frame(1,'REASONING_MESSAGE_CONTENT',{delta:'visible'},{message_id:'thought'}));p.recovered(presentation([canonical({kind:'reasoning',text:'visible'})]),'child');for(let n=0;n<160;n++)p.store([message({id:'other'+n,turn_id:'other'+n})]);p.store([message({source_conversation_id:undefined,turn_id:undefined,op:'delete'})]);expect(items()).toEqual([]);
});
it('does not replay unowned cached Hub bodies past a minimal deletion with no owner mapping',()=>{
 const {p,send,items}=setup();p.store([message({source_conversation_id:undefined,turn_id:undefined,op:'delete'})]);send(frame(1,'REASONING_MESSAGE_CONTENT',{delta:'old cached body'},{message_id:'thought'}));expect(items()).toEqual([]);expect(p.snapshot().coverage.reasonCode).toBe('CONTENT_UNAVAILABLE');
});
it('does not let first or replacement group admission remove a previously observed deletion fence',()=>{
 const {p,items}=setup();p.store([message({source_conversation_id:undefined,turn_id:undefined,op:'delete'})]);for(const generation of [1,2])p.consume({conversationId:'root',source:'stream',membershipGeneration:generation,rows:[frame(generation,'REASONING_MESSAGE_CONTENT',{delta:'deleted body'},{message_id:'thought'})]});expect(items()).toEqual([]);expect(p.snapshot().coverage.reasonCode).toBe('CONTENT_UNAVAILABLE');
});
it('preserves exact canonical message ownership on a newer raw event while the real Turn remains active',()=>{
 const {p,send,items}=setup();p.reconcile([turn],[]);send(frame(1,'REASONING_MESSAGE_CONTENT',{delta:'first'},{message_id:'thought'}));p.recovered(presentation([canonical({kind:'reasoning',text:'first'},'running')]),'child');send(frame(2,'REASONING_MESSAGE_CONTENT',{delta:' newer'},{message_id:'thought'}));expect(items()[0]).toMatchObject({scope:'message',messageId:'message',memberId:'member',turnId:'run',payload:{text:'first newer'},coverage:{state:'partial'}});
});
it('does not commit a conflicting alias and resumes normal deltas after an authorized same-revision baseline',()=>{
 const {p,send,items}=setup();p.reconcile([turn,{...turn,turnId:'other'}],[]);send(frame(1,'REASONING_MESSAGE_CONTENT',{delta:'first'},{message_id:'thought'}));const v=presentation([canonical({kind:'reasoning',text:'first'},'running')]);p.recovered(v,'child');send(frame(2,'REASONING_MESSAGE_CONTENT',{delta:'wrong',clientRunId:'other'},{message_id:'thought'}));expect(p.snapshot().coverage.reasonCode).toBe('CONFLICTING_IDENTITY');p.recovered(v,'child');send(frame(3,'REASONING_MESSAGE_CONTENT',{delta:' newer'},{message_id:'thought'}));expect(items()[0]).toMatchObject({scope:'message',turnId:'run',payload:{text:'first newer'}});
});
it('retains a committed archive row key across detail recovery for a later Change.delete',()=>{
 const {p,send,items}=setup();p.store([message()]);send(frame(1,'REASONING_MESSAGE_CONTENT',{delta:'visible'},{message_id:'thought'}));p.recovered(presentation([canonical({kind:'reasoning',text:'visible'},'running')]),'child');p.store([{table:'native_outbox',key:'anchor',version:'2',data:{},deleted:true}]);expect(items()).toEqual([]);
});
it('isolates a missing message read from other roots while allowing later admitted process',()=>{
 const registry=new LiveProcessRegistry(),a=registry.acquire(testScope,ref),other={...ref,conversationId:'other'},b=registry.acquire(testScope,other),row=frame(1,'TOOL_CALL_START',{toolCallId:'call'}),otherRow=structuredClone(row);otherRow.data.RootConversationID='other';const f=JSON.parse(String(otherRow.data.Payload));f.presentation_conversation_id='other';otherRow.data.Payload=JSON.stringify(f);
 registry.consume(testScope,{conversationId:'root',source:'stream',rows:[row]});registry.consume(testScope,{conversationId:'other',source:'stream',rows:[otherRow]});a.projection.messageUnavailable('missing');expect(b.projection.snapshot().items).toHaveLength(1);expect(registry.get(testScope,ref)).toBe(a.projection);registry.consume(testScope,{conversationId:'root',source:'stream',rows:[frame(2,'TOOL_CALL_RESULT',{toolCallId:'call',content:'done'})]});expect(a.projection.snapshot().items[0].state).toBe('completed');registry.close();
});
it('retains an explicit client alias on a redaction-first frame and rejects an in-flight older canonical detail',()=>{
 const {p,send,items}=setup();send(frame(1,'REASONING_MESSAGE_CONTENT',{contentRedacted:true,clientRunId:'run'},{run_id:'provider',message_id:'thought'}));p.recovered(presentation([canonical({kind:'reasoning',text:'old'})]),'child',0);expect(items()).toEqual([]);
});
