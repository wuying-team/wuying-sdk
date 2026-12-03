import type { ExecutionActivity } from '../../../model/business';
import type { ReplicaRow, Scope } from './ports';
import { canonical, int64 } from './common';

/** Read-only public execution view; never materializes Hub frames as Store facts. */
export function hubActivities(rows: readonly ReplicaRow[], scope: Scope, deleted: Set<string>): ExecutionActivity[] {
  const blocked = new Set<string>(), users = new Set<string>();
  const runKey=(root:string,child:string,run:string)=>JSON.stringify([root,child,run]);
  for (const row of rows) {
    const w=row.data;if(w.Source!=='store'||w.DataType!=='conversation_message'||typeof w.Payload!=='string')continue;
    try { const p=JSON.parse(w.Payload);const summary=typeof p.summary_output_json==='string'?JSON.parse(p.summary_output_json):p.summary_output_json;
      if(p.turn_id && p.conversation_id && (row.deleted || p.op==='delete' || String(p.deleted_at ?? 0)!=='0' || summary?.contentRedacted===true))
        blocked.add(runKey(p.conversation_id,p.source_conversation_id || p.conversation_id,p.turn_id));
    } catch { /* malformed archive is not displayable */ }
  }
  const events = new Map<string, any>(), conflicts = new Set<string>();
  for (const row of rows) {
    const w = row.data;
    if (typeof w.Payload !== 'string' || row.deleted || row.table !== 'native_outbox' || w.Source !== 'hub' || w.DataType !== 'hub_frame') continue;
    let p; try { p = JSON.parse(w.Payload); } catch { continue; }
    // Some source frames carry the Turn only in the body or durable Outbox
    // envelope. Never guess an owner when all three identities are absent.
    const runId = p.run_id || p.body?.runId || w.TurnID;
    if (typeof runId === 'string' && runId && !p.run_id) p = { ...p, run_id: runId };
    const root = p.presentation_conversation_id || (w.RootConversationID === p.conversation_id ? p.conversation_id : '');
    if (!root || (w.RootConversationID && w.RootConversationID !== root) ||
        (p.body?.runId && p.body.runId !== p.run_id) || (w.TurnID && w.TurnID !== p.run_id) ||
        (p.message_id && p.body?.messageId && p.body.messageId !== p.message_id) ||
        deleted.has(root) || deleted.has(p.conversation_id) || p.visibility !== 'public' ||
        typeof p.run_id !== 'string' || !p.run_id || typeof p.conversation_id !== 'string' || !p.conversation_id || typeof p.frame_type !== 'string' || !p.body || typeof p.body !== 'object' || Array.isArray(p.body) || p.body.type !== p.frame_type) continue;
    let seq: string; try { seq = int64(String(p.sequence)); } catch { continue; }
    const run=runKey(root,p.conversation_id,p.run_id);
    if(p.body.contentRedacted===true)blocked.add(run);
    if(p.user_input===true || p.body.role==='user')users.add(JSON.stringify([run,p.message_id || p.body.messageId]));
    const key = JSON.stringify([root,p.conversation_id,p.run_id,seq]);
    if (events.has(key) && canonical(events.get(key).p) !== canonical(p)) conflicts.add(key);
    else events.set(key,{p,root,seq});
  }
  const ordered = [...events].filter(([key]) => !conflicts.has(key)).map(([,v]) => v)
    .sort((a,b) => BigInt(a.seq) < BigInt(b.seq) ? -1 : BigInt(a.seq) > BigInt(b.seq) ? 1 : 0);
  const groups = new Map<string, ExecutionActivity>();
  const unprovenToolState = new Set<string>();
  const toolArgs = new Map<string, string>();
  const completed = new Map<string, ExecutionActivity['state']>();
  const json = (v: unknown) => typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v,null,2);
  for (const {p,root,seq} of ordered) {
    const b=p.body, type=p.frame_type as string;
    const snapshot=type==='ACTIVITY_SNAPSHOT'&&(b.activityType==='agent-gateway.tool-activity.v1'||b.activity_type==='agent-gateway.tool-activity.v1'||[b,b.metadata,b.content,b.activity,b.activity?.metadata].some(v=>v?.activityType==='agent-gateway.tool.v1'||v?.activity_type==='agent-gateway.tool.v1'));
    const custom=type==='CUSTOM'&&b.name==='agent-gateway.tool.v1';
    const object=(v:any)=>v&&typeof v==='object'&&!Array.isArray(v)?v:undefined;
    const data=snapshot?(object(b.content)||object(b.snapshot)||object(b.activity?.content)||object(b.activity?.snapshot)||object(b.activity)||b):custom?object(b.value)||{}:b;
    const toolId=type.startsWith('TOOL_CALL_')?b.toolCallId:b.toolCallId??data.toolCallId??data.tool_call_id;
    const validId=(v:any)=>typeof v==='string'&&v.length>0&&v.length<=256&&!/[\x00-\x1f\x7f]/.test(v);
    const ids=[b.toolCallId,data.toolCallId,data.tool_call_id].filter(v=>v!==undefined);
    if((snapshot||custom)&&(!validId(toolId)||ids.some(v=>!validId(v)||v!==toolId)))continue;
    const toolState=data.part?.state&&typeof data.part.state==='object'?data.part.state:data.state&&typeof data.state==='object'?data.state:{};
    const statusKey=['status','toolStatus','tool_status'].find(key=>Object.hasOwn(data,key));
    const rawStatus=statusKey===undefined?toolState.status:data[statusKey];
    const knownStatuses={running:'running',streaming:'running',complete:'completed',completed:'completed',done:'completed',success:'completed',succeeded:'completed',ok:'completed',error:'failed',failed:'failed',failure:'failed',errored:'failed',cancelled:'failed',canceled:'failed',aborted:'failed',cancel:'failed',abort:'failed',interrupted:'failed'} as Record<string,ExecutionActivity['state']>;
    const stateKey=typeof rawStatus==='string'?rawStatus.toLowerCase():'';
    const status=Object.hasOwn(knownStatuses,stateKey)?knownStatuses[stateKey]:undefined;
    const run=runKey(root,p.conversation_id,p.run_id);
    if(blocked.has(run) || users.has(JSON.stringify([run,p.message_id || b.messageId])))continue;
    const kind: ExecutionActivity['kind'] = type.startsWith('REASONING_') ? 'reasoning' : type.startsWith('TEXT_MESSAGE_') ? 'text' : type.startsWith('TOOL_CALL_') || snapshot || custom ? 'tool' : type === 'RUN_ERROR' ? 'error' : 'status';
    const id = kind === 'tool' ? toolId : kind === 'text' || kind === 'reasoning' ? p.message_id || b.messageId : seq;
    if (typeof id !== 'string' || !id) continue;
    const key=JSON.stringify([root,p.conversation_id,p.run_id,kind,id]);
    let a=groups.get(key);
    if(snapshot||custom){if(status===undefined)unprovenToolState.add(key);else if(status!==undefined)unprovenToolState.delete(key);if(!a&&status===undefined)continue;}
    if(!a){a={runtimeId:scope.runtimeId,conversationId:root,activityId:key,turnId:p.run_id,kind,scope:'turn',...(kind==='tool'?{toolCallId:id}:{}),name:kind==='tool' ? String(b.toolCallName || (snapshot||custom?'':'工具调用')) : type,text:'',state:'running',sequence:seq,revision:seq,frameCount:0};groups.set(key,a);}
    a.frameCount++; a.revision=seq;
    if(kind==='text'||kind==='reasoning') {
      if (b.role === 'user' || p.user_input === true) { groups.delete(key); continue; }
      if(typeof b.delta==='string') a.text=b.replace===true ? b.delta : a.text+b.delta;
      if(type==='REASONING_MESSAGE_END' && typeof b.content==='string')a.text=b.content;
      if(type.endsWith('_END'))a.state='completed';
    } else if(kind==='tool') {
      if(b.toolCallName)a.name=String(b.toolCallName);
      if(snapshot||custom){
        const name=data.toolCallName??data.toolName??data.tool_name??data.name;if(typeof name==='string'&&name)a.name=name;
        const input=data.input??data.args??toolState.input;if(input!==undefined)a.text=json(input);
        const output=data.output??toolState.output;if(output!==undefined)a.result=json(output);
        const error=data.error??toolState.error;
        if(error!==undefined){a.result=json(error);a.state='failed';}
        else if(status!==undefined&&(a.state==='running'||status!=='running'))a.state=status;
      }
      if(type==='TOOL_CALL_START' && b.part?.state?.input!==undefined && !toolArgs.has(key))a.text=json(b.part.state.input);
      if(type==='TOOL_CALL_ARGS' && typeof b.delta==='string'){
        // START can already contain the full input. ARGS is a separate delta
        // stream, so its first chunk replaces that snapshot instead of appending it.
        const args=(toolArgs.get(key) || '') + b.delta;
        toolArgs.set(key,args);
        a.text=args;
      }
      if(type==='TOOL_CALL_RESULT'){a.result=json(b.content ?? b.result);a.state=b.isError===true?'failed':'completed';}
      if(type==='TOOL_CALL_END')a.state='completed';
    } else {
      // Status messages expose only their public message/name, never arbitrary control payloads.
      a.name=String(b.name || type);a.text=typeof b.message==='string'?b.message:'';
      a.state=kind==='error'?'failed':'completed';
    }
    if(type==='RUN_FINISHED'||type==='RUN_ERROR')completed.set(JSON.stringify([root,p.conversation_id,p.run_id]),type==='RUN_ERROR'?'failed':'completed');
  }
  for(const a of groups.values()){
    const [root,child,run]=JSON.parse(a.activityId);const state=completed.get(JSON.stringify([root,child,run]));
    if(state && a.state==='running')a.state=state;
  }
  return [...groups.values()].filter(a=>!unprovenToolState.has(a.activityId));
}
