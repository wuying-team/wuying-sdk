import {expect,it} from 'vitest';
import {LiveProcessProjection} from './live-process';
import {testScope} from './test-fixture';
import type {ReplicaRow} from './ports';
const frame=(sequence:number,type:string,body:object={}):ReplicaRow=>({table:'native_outbox',key:String(sequence),version:String(sequence),data:{Source:'hub',DataType:'hub_frame',RootConversationID:'root',Payload:JSON.stringify({conversation_id:'child',presentation_conversation_id:'root',run_id:'turn',visibility:'public',sequence,frame_type:type,body:{type,toolCallId:'call',...body}})}});
it('advances continuation evidence only for accepted live tool/text frames, never history or duplicate replay',()=>{
 const p=new LiveProcessProjection(testScope,{runtimeId:testScope.runtimeId,conversationId:'root'});
 const initial=p.snapshot().liveProgress!;
 p.consume({conversationId:'root',source:'durable',rows:[frame(1,'TOOL_CALL_START')]});
 expect(p.snapshot().liveProgress).toEqual(initial);expect(p.snapshot().items[0].liveProgress).toBeUndefined();
 const update=frame(2,'TOOL_CALL_ARGS',{delta:'{}'});p.consume({conversationId:'root',source:'stream',rows:[update]});
 const accepted=p.snapshot().liveProgress!;expect(accepted).toEqual({generation:initial.generation,revision:'1'});expect(p.snapshot().items[0].liveProgress).toEqual(accepted);
 p.consume({conversationId:'root',source:'stream',rows:[update]});p.consume({conversationId:'root',source:'durable',rows:[frame(3,'TOOL_CALL_RESULT',{content:'old result'})]});
 expect(p.snapshot().liveProgress).toEqual(accepted);expect(p.snapshot().items[0].liveProgress).toEqual(accepted);
 p.gap();expect(p.snapshot().liveProgress?.generation).not.toBe(initial.generation);expect(p.snapshot().liveProgress?.revision).toBe('0');
});
it('does not mark rejected/private or reasoning-only frames as question continuation evidence',()=>{
 const p=new LiveProcessProjection(testScope,{runtimeId:testScope.runtimeId,conversationId:'root'});const before=p.snapshot().liveProgress;
 const row=frame(1,'TOOL_CALL_START');row.data.Payload=String(row.data.Payload).replace('"public"','"private"');
 p.consume({conversationId:'root',source:'stream',rows:[row,frame(2,'REASONING_MESSAGE_CONTENT',{delta:'thinking'})]});expect(p.snapshot().liveProgress).toEqual(before);
});
