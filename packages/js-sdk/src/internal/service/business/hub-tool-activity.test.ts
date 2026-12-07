import {readFileSync} from 'node:fs';
import {it,expect} from 'vitest';
import {hubActivities} from './hub-activity';
import {testScope} from './test-fixture';
const fixture=JSON.parse(readFileSync(new URL('../../../../../../testdata/live-process/execution-activity-tool-snapshots.json',import.meta.url),'utf8'));
for(const test of fixture.cases)it('ExecutionActivity exact Tool snapshot: '+test.name,()=>{
 const before=JSON.stringify(test.frames);
 const rows=test.frames.map((f:any)=>({table:'native_outbox',key:f.sequence,version:f.sequence,data:{Source:'hub',DataType:'hub_frame',RootConversationID:'root',TurnID:'run',Payload:JSON.stringify(f)}}));
 const tools=hubActivities(rows,testScope,new Set()).filter(a=>a.kind==='tool'),e=test.expected;expect(tools).toHaveLength(e.toolCount);
 if(tools.length){const a=tools[0];expect(a).toMatchObject({conversationId:'root',turnId:'run',toolCallId:'functions.exec_command:0',name:e.expectedName??'exec_command',state:e.state});expect(a.text.trim().length>0).toBe(e.textPresent);expect(typeof a.result==='string'&&a.result.trim().length>0).toBe(e.resultPresent);if(e.frameCount)expect(a.frameCount).toBe(e.frameCount);if(e.textJSON)expect(JSON.parse(a.text)).toEqual(e.textJSON);}
 expect(JSON.stringify(test.frames)).toBe(before);
});
