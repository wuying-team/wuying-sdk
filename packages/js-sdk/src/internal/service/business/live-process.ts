import type * as M from '../../../model/business';
import { BusinessError, Bus, int64 } from './common';
import type { ReplicaRow, Scope } from './ports';
import {ToolInputBoundary} from './tool-input-boundary';

type ObjectValue = Record<string, any>;
const object = (v: unknown): ObjectValue | undefined => v !== null && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
const id = (v: unknown): string | undefined => typeof v === 'string' && v.length > 0 && v.length <= 256 && !/[\x00-\x1f\x7f]/.test(v) ? v : undefined;
const bytes = (v: string) => new TextEncoder().encode(v).byteLength;
const count = (n: number) => Math.min(n + 1, 1_000_000);
const partial = (reasonCode = 'LIVE_OBSERVATION') => ({state:'partial' as const, reasonCode});
const toolStatus = (v: unknown): M.LiveProcessItem['state'] => ({
  complete:'completed',completed:'completed',done:'completed',success:'completed',succeeded:'completed',ok:'completed',
  error:'failed',failed:'failed',failure:'failed',errored:'failed',cancelled:'cancelled',canceled:'cancelled',aborted:'cancelled',cancel:'cancelled',abort:'cancelled',
  pending:'pending',running:'running',streaming:'running',interrupted:'interrupted',
} as const)[String(v).toLowerCase() as 'complete'] ?? 'unknown';
const terminal = (s: M.LiveProcessItem['state']) => ['completed','failed','cancelled','interrupted'].includes(s);
function freeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    for (const x of Object.values(v)) freeze(x);
    Object.freeze(v);
  }
  return v;
}
/** Same public item-ID normalization as Gateway persist.normalizeMsgID. Binding still
 * requires an exact authorized canonical item; this never establishes message ownership. */
function messageItemId(value: string): string {
  return /^(msg|tool|perm|ques)_/.test(value) ? value : 'msg_' + value;
}
/** Compare only the complete IDs Gateway can produce for this exact source and Run.
 * The bare form remains supported for older authorized presentations. */
function matchesItemId(itemId:string, source:string, wireId:string, run?:string):boolean {
  const normalized=messageItemId(wireId), scoped=source+':'+normalized;
  return itemId===normalized || itemId===scoped || (!!run && itemId===scoped+'~'+run);
}
interface Entry {
  item: M.LiveProcessItem;
  wireId: string;
  alias?: string;
  args?: string;
  lastSequence: bigint;
  canonicalRevision?: bigint;
  size: number;
  changedAt: number;
  needsBaseline?: boolean;
  inputBoundary?:ToolInputBoundary;
  canonicalOnly?:boolean;
}
interface Anchor {source: string;turn: string;member?:string;revision:string;blocked:boolean;rowKey?:string}
export interface ProcessInput {
  conversationId: string;
  source: 'stream' | 'durable';
  rows: readonly ReplicaRow[];
  /** Already checked against the current SDK-visible group/controller by Integration. */
  membershipGeneration?: number;
  access?: 'revoked';
  stream?: {id:string;sequence:string;closed?:boolean;gap?:boolean};
}

/** One authorized root, shared by its observers. No raw persistence, execution writes,
 * provider decisions, synthetic messages or Turn terminal facts. */
export class LiveProcessProjection {
  readonly bus = new Bus();
  readonly diagnostics: M.LiveProcessSnapshot['diagnostics'] = {received:0,accepted:0,duplicates:0,rejected:0,gaps:0,reasoning:0,tools:0,recoveries:0,limited:false};
  private entries = new Map<string, Entry>();
  private seen = new Map<string, string>();
  private floors = new Map<string,bigint>();
  private seenBytes = 0;
  private contentBytes = 0;
  private streamSeq = new Map<string,bigint>();
  private anchors = new Map<string,Anchor>();
  private finalAnswers = new Map<string,{source:string;turn:string;ids:string[];wires:Set<string>;verifiedAt:number}>();
  private turns = new Map<string,M.Turn>();
  private blockedRuns = new Set<string>();
  private userMessages = new Set<string>();
  private assistantMessages = new Set<string>();
  private generation?: number;
  private rootRowKey?:string;
  private revision = 0;
  private liveGeneration = crypto.randomUUID();
  private liveRevision = 0;
  // 补查依据只由真实帧/成员/缺口推进；RPC回填和诊断变化不能自我触发补查。
  private recoveryClock=0;
  private recoveryGap=0;
  private recoveryRuns=new Map<string,number>();
  recoveryIdentity(messageId:string,turnId?:string):string {
    const anchor=this.anchors.get(messageId);let progress=anchor?this.recoveryRuns.get(this.runKey(anchor.source,anchor.turn))??0:0;
    for(const entry of this.entries.values())if(!entry.canonicalOnly&&(entry.item.turnId===turnId||entry.item.runId===turnId||entry.alias===turnId)){
      progress=Math.max(progress,this.recoveryRuns.get(this.runKey(entry.item.sourceConversationId,entry.item.runId??turnId??''))??0);
    }
    return JSON.stringify([this.generation??null,this.recoveryGap,progress]);
  }
  withdrawalVersion=0;
  private closed = false;
  private unavailable = false;
  private contentDenied=false;
  private reason = 'LIVE_OBSERVATION';
  constructor(readonly scope: Scope, readonly ref: M.ConversationRef) {}
  private runKey(source: string, run: string) {return JSON.stringify([source,run]);}
  private changed() {this.revision++; this.bus.emit();}
  gap(reason = 'STREAM_GAP') {if(['STREAM_GAP','MISSING_STREAM_START','MEMBERSHIP_CHANGED','CONFLICTING_EVENT','CONFLICTING_IDENTITY'].includes(reason))this.recoveryGap++;this.liveGeneration=crypto.randomUUID();this.liveRevision=0;this.diagnostics.gaps=count(this.diagnostics.gaps);this.reason=reason;for(const e of this.entries.values())if(!terminal(e.item.state))e.needsBaseline=true;this.changed();}
  private reject() {this.diagnostics.rejected=count(this.diagnostics.rejected);}
  private limited() {this.diagnostics.limited=true;this.reason='DISPLAY_BUDGET';}
  recoveryLimited(){if(this.diagnostics.limited&&this.reason==='DISPLAY_BUDGET')return;this.limited();this.changed();}
  messageUnavailable(messageId:string){this.finalAnswers.delete(messageId);for(const [key,e]of this.entries)if(e.item.messageId===messageId){this.contentBytes-=e.size;this.entries.delete(key);}this.reason='DETAIL_UNAVAILABLE';this.changed();}
  snapshot(): M.LiveProcessSnapshot {
    return {schemaVersion:'1',...this.ref,liveProgress:{generation:this.liveGeneration,revision:String(this.liveRevision)},revision:String(this.revision),items:[...this.entries.values()].map(e=>e.item),coverage:partial(this.reason),diagnostics:{...this.diagnostics}};
  }
  dispose() {this.withdrawalVersion++;this.closed=true;this.unavailable=true;this.reason='CONTENT_UNAVAILABLE';this.recoveryRuns.clear();this.entries.clear();this.seen.clear();this.streamSeq.clear();this.anchors.clear();this.finalAnswers.clear();this.turns.clear();this.floors.clear();this.blockedRuns.clear();this.userMessages.clear();this.assistantMessages.clear();this.contentBytes=0;this.seenBytes=0;this.changed();this.bus.clear();}
  /** Security/lifecycle facts are applied before replay, so redaction cannot leak old frames. */
  store(rows: readonly ReplicaRow[],replace=false) {
    if (this.closed||this.unavailable) return;
    if(replace){
      const present=new Set<string>();let rootPresent=false;
      for(const r of rows)try{const p=JSON.parse(String(r.data.Payload));if(r.data.Source==='store'&&p.conversation_id===this.ref.conversationId){if(r.data.DataType==='conversation_message'&&!r.deleted)present.add(p.id);if(r.data.DataType==='conversation'&&!r.deleted)rootPresent=true;}}catch{}
      if(this.rootRowKey&&!rootPresent){this.dispose();return;}
      for(const [key,a]of this.anchors)if(!present.has(key))this.block(a.source,a.turn);
    }
    for (const row of rows) {
      const w=row.data;
      if(row.deleted&&Object.keys(w).length===0){
        if(row.key===this.rootRowKey){this.dispose();return;}
        for(const a of this.anchors.values())if(a.rowKey===row.key)this.block(a.source,a.turn);
        continue;
      }
      if (w.Source!=='store'||!['conversation','conversation_message'].includes(String(w.DataType))||typeof w.Payload!=='string') continue;
      let p:ObjectValue;try{p=JSON.parse(w.Payload);}catch{continue;}
      if (!object(p)) continue;
      if(w.DataType==='conversation'&&(p.conversation_id===this.ref.conversationId||p.id===this.ref.conversationId))this.rootRowKey=row.key;
      if (w.DataType==='conversation' && p.conversation_id===this.ref.conversationId && (row.deleted||p.op==='delete'||String(p.deleted_at??0)!=='0')) {
        this.entries.clear();this.contentBytes=0;this.unavailable=true;this.contentDenied=true;this.reason='CONTENT_UNAVAILABLE';this.withdrawalVersion++;this.changed();return;
      }
      if(w.DataType!=='conversation_message'||p.conversation_id!==this.ref.conversationId||!id(p.id))continue;
      const prior=this.anchors.get(p.id),bound=[...this.entries.values()].find(e=>e.item.messageId===p.id);
      const source=id(p.source_conversation_id)??prior?.source??bound?.item.sourceConversationId,turn=id(p.turn_id)??prior?.turn??bound?.item.turnId;
      let summary:ObjectValue|undefined;try{summary=typeof p.summary_output_json==='string'?JSON.parse(p.summary_output_json):object(p.summary_output_json);}catch{}
      const blocked=!!row.deleted||p.op==='delete'||String(p.deleted_at??0)!=='0'||summary?.contentRedacted===true;
      if(!source||!turn){if(blocked){this.entries.clear();this.contentBytes=0;this.unavailable=true;this.contentDenied=true;this.reason='CONTENT_UNAVAILABLE';this.withdrawalVersion++;this.changed();return;}continue;}
      this.anchors.set(p.id,{source,turn,member:id(p.member_id)??prior?.member,revision:String(p.revision??row.version),blocked,rowKey:row.key});
      if(blocked)this.block(source,turn);
      this.pruneAnchors();
    }
  }
  private pruneAnchors(){
    const retained=new Set([...this.entries.values()].flatMap(e=>e.item.messageId?[e.item.messageId]:[]));
    let extra=this.anchors.size-retained.size;for(const key of this.anchors.keys())if(extra>128&&!retained.has(key)){this.anchors.delete(key);extra--;}
  }
  private block(source:string,run:string) {
    for(const [key,a] of this.finalAnswers)if(a.source===source&&a.turn===run)this.finalAnswers.delete(key);
    if(this.blockedRuns.size>=1024){this.unavailable=true;this.contentDenied=true;this.entries.clear();this.contentBytes=0;this.reason='CONTENT_UNAVAILABLE';this.withdrawalVersion++;this.changed();return;}
    this.blockedRuns.add(this.runKey(source,run));
    for(const [key,e] of this.entries)if(e.item.sourceConversationId===source&&(e.item.runId===run||e.item.turnId===run||e.alias===run)){if(e.item.runId)this.blockedRuns.add(this.runKey(source,e.item.runId));this.contentBytes-=e.size;this.entries.delete(key);}
    this.reason='CONTENT_UNAVAILABLE';this.withdrawalVersion++;this.changed();
  }
  consume(input: ProcessInput) {
    if (this.closed||input.conversationId!==this.ref.conversationId) return;
    if(input.access==='revoked'){this.entries.clear();this.finalAnswers.clear();this.seen.clear();this.streamSeq.clear();this.contentBytes=0;this.seenBytes=0;this.unavailable=true;this.reason='CONTENT_UNAVAILABLE';this.withdrawalVersion++;this.changed();return;}
    if (input.membershipGeneration!==undefined) {
      if(this.generation!==input.membershipGeneration&&(this.generation!==undefined||this.unavailable)){this.entries.clear();this.seen.clear();this.floors.clear();this.streamSeq.clear();this.anchors.clear();this.finalAnswers.clear();this.turns.clear();this.userMessages.clear();this.assistantMessages.clear();this.unavailable=this.contentDenied;this.seenBytes=0;this.contentBytes=0;if(!this.contentDenied)this.gap('MEMBERSHIP_CHANGED');}
      this.generation=input.membershipGeneration;if(this.reason==='ACCESS_UNCONFIRMED')this.reason='LIVE_OBSERVATION';
    }
    if(this.unavailable)return;
    if(input.stream){
      const s=input.stream;
      if(s.gap){this.gap();return;}
      let seq:bigint;try{seq=BigInt(int64(s.sequence));}catch{this.reject();return;}
      const prior=this.streamSeq.get(s.id);
      if(prior!==undefined&&seq<=prior)return;
      if(prior!==undefined&&seq!==prior+1n){this.streamSeq.delete(s.id);this.gap();return;}
      if(prior===undefined&&seq!==1n)this.gap('MISSING_STREAM_START');
      if(s.closed)this.streamSeq.delete(s.id);
      else {if(prior===undefined&&this.streamSeq.size>=64){this.limited();this.changed();return;}this.streamSeq.set(s.id,seq);}
    }
    for(const row of input.rows)this.frame(row,input.source==='stream');
  }
  private frame(row: ReplicaRow, live: boolean) {
    const w=row.data;
    this.diagnostics.received=count(this.diagnostics.received);
    if(row.deleted||row.table!=='native_outbox'||w.Source!=='hub'||w.DataType!=='hub_frame'||w.RootConversationID!==this.ref.conversationId||typeof w.Payload!=='string'||bytes(w.Payload)>1_000_000){this.reject();return;}
    let f:ObjectValue;try{f=JSON.parse(w.Payload);}catch{this.reject();return;}
    const b=object(f?.body), source=id(f?.conversation_id), run=id(f?.run_id)||id(b?.runId)||id(w.TurnID);
    const root=f?.presentation_conversation_id||(source===this.ref.conversationId?source:undefined);
    if(!b||!source||!run||f.visibility!=='public'||root!==this.ref.conversationId||typeof f.frame_type!=='string'||b.type!==f.frame_type||b.runId&&b.runId!==run||w.TurnID&&w.TurnID!==run){this.reject();return;}
    const clientRun=id(b.clientRunId)||id(b.client_run_id)||id(b.value?.clientRunId)||id(b.value?.client_run_id);
    if(b.contentRedacted===true){this.block(source,run);if(clientRun&&clientRun!==run)this.block(source,clientRun);return;}
    const wireMessage=id(f.message_id)||id(b.messageId),messageKey=JSON.stringify([source,run,wireMessage]);
    if(f.user_input===true||b.role==='user'){
      if(this.userMessages.size>=4096){this.limited();return;}
      this.userMessages.add(messageKey);return;
    }
    if(this.blockedRuns.has(this.runKey(source,run))||clientRun&&this.blockedRuns.has(this.runKey(source,clientRun))||this.userMessages.has(messageKey))return;
    if(f.frame_type==='TEXT_MESSAGE_START'&&b.role==='assistant'){
      if(this.assistantMessages.size>=4096){this.limited();return;}
      this.assistantMessages.add(messageKey);
    }
    if(String(f.frame_type).startsWith('TEXT_MESSAGE_')&&!this.assistantMessages.has(messageKey)){this.reject();return;}
    let sequence:string;try{sequence=int64(String(f.sequence));}catch{this.reject();return;}
    const owner=this.runKey(source,run), seq=BigInt(sequence), eventKey=JSON.stringify([source,run,sequence]);
    if(seq<=(this.floors.get(owner)??-1n)){this.diagnostics.duplicates=count(this.diagnostics.duplicates);return;}
    const old=this.seen.get(eventKey);
    if(old!==undefined){if(old!==w.Payload)this.gap('CONFLICTING_EVENT');else this.diagnostics.duplicates=count(this.diagnostics.duplicates);return;}
    this.seen.set(eventKey,w.Payload);this.seenBytes+=bytes(w.Payload);
    while(this.seen.size>4096||this.seenBytes>1_048_576){
      const [key,value]=this.seen.entries().next().value!;this.seen.delete(key);this.seenBytes-=bytes(value);
      const [s,r,n]=JSON.parse(key),k=this.runKey(s,r);this.floors.set(k,BigInt(n)>(this.floors.get(k)??-1n)?BigInt(n):this.floors.get(k)!);
      while(this.floors.size>64)this.floors.delete(this.floors.keys().next().value!);
    }
    const type=f.frame_type as string;
    const snapshot=type==='ACTIVITY_SNAPSHOT'&&(b.activityType==='agent-gateway.tool-activity.v1'||b.activity_type==='agent-gateway.tool-activity.v1'||[b,b.metadata,b.content,b.activity,b.activity?.metadata].some(v=>v?.activityType==='agent-gateway.tool.v1'||v?.activity_type==='agent-gateway.tool.v1'));
    const data= snapshot ? object(b.content)||object(b.snapshot)||object(b.activity?.content)||object(b.activity?.snapshot)||object(b.activity)||b : b;
    const toolId=id(b.toolCallId)||id(data.toolCallId)||id(data.tool_call_id)||id(data.entityId)||id(data.entity_id)||id(b.entityId);
    const wireId=id(f.message_id)||id(b.messageId);
    if(f.message_id&&b.messageId&&f.message_id!==b.messageId){this.gap('CONFLICTING_IDENTITY');return;}
    const kind:M.LiveProcessItem['kind']|undefined=type.startsWith('REASONING_MESSAGE_')?'reasoning':type.startsWith('TEXT_MESSAGE_')?'progress_text':type.startsWith('TOOL_CALL_')||snapshot?'tool':type==='RUN_ERROR'?'error':undefined;
    if(!kind)return;
    if(kind==='tool'?!toolId:kind!=='error'&&!wireId){this.reject();return;}
    const identity=kind==='tool'?toolId!:kind==='error'?sequence:wireId!;
    if(kind==='progress_text'){
      const finals=[...this.finalAnswers.values()].filter(a=>a.source===source&&(a.turn===run||a.turn===clientRun)&&a.wires.has(JSON.stringify([run,identity])));
      if(finals.length===1)return;
    }
    let key=JSON.stringify([source,run,kind,identity]);
    let e=this.entries.get(key);
    if(!e){
      const canonical=[...this.entries].filter(([,x])=>x.item.canonicalItemId&&x.item.sourceConversationId===source&&x.item.kind===kind&&(x.item.turnId===run||x.item.turnId===clientRun)&&(matchesItemId(x.item.canonicalItemId,source,identity,run)||kind==='tool'&&x.item.toolCallId===toolId));
      if(canonical.length===1){[key,e]=canonical[0];if(e.canonicalOnly){e.needsBaseline=true;e.canonicalOnly=false;if(type.endsWith('_CONTENT')||type==='TOOL_CALL_ARGS'||type==='TOOL_CALL_CHUNK')this.gap('MISSING_STREAM_START');}e.wireId=identity;}
    }
    if(e?.needsBaseline&&type.endsWith('_START')&&!terminal(e.item.state)){e.needsBaseline=false;e.args=undefined;e.inputBoundary=undefined;e.item={...e.item,state:'running',coverage:partial(),...(kind==='reasoning'?{payload:{kind:'reasoning' as const,text:''}}:kind==='progress_text'?{payload:{kind:'progress_text' as const,blocks:[]}}:{})};}
    if(e?.needsBaseline&&(type.endsWith('_CONTENT')||type==='TOOL_CALL_ARGS'||type==='TOOL_CALL_CHUNK')&&b.replace!==true){this.reject();return;}
    if(e&&seq<=e.lastSequence){this.diagnostics.duplicates=count(this.diagnostics.duplicates);return;}
    if(!e){
      const runs=new Set([...this.entries.values()].filter(x=>!terminal(x.item.state)&&!terminal(this.turns.get(x.item.turnId??x.alias??x.item.runId??'')?.state as M.LiveProcessItem['state'])).map(x=>this.runKey(x.item.sourceConversationId,x.item.runId??x.item.turnId??'')));
      if(this.entries.size>=1024||runs.size>=8&&!runs.has(owner)){this.limited();this.changed();return;}
      const payload:M.LiveProcessItem['payload']=kind==='tool'?{kind:'tool'}:kind==='progress_text'?{kind:'progress_text',blocks:[]}:kind==='reasoning'?{kind:'reasoning',text:''}:{kind:'error'};
      e={wireId:identity,lastSequence:seq,size:0,changedAt:this.revision+1,item:{processId:key,legacyActivityId:JSON.stringify([this.ref.conversationId,source,run,kind==='progress_text'?'text':kind,identity]),sourceConversationId:source,runId:run,scope:'unknown',...(kind==='tool'?{toolCallId:toolId}:{}),kind,payload,state:'running',order:sequence,orderDomain:'hub',revision:'0',coverage:partial()}};
      if(kind==='reasoning')this.diagnostics.reasoning=count(this.diagnostics.reasoning);
      if(kind==='tool')this.diagnostics.tools=count(this.diagnostics.tools);
    }
    const item={...e.item,sourceConversationId:source,runId:run,legacyActivityId:JSON.stringify([this.ref.conversationId,source,run,kind==='progress_text'?'text':kind,identity]),payload:{...e.item.payload},revision:String(this.revision+1),coverage:partial()};
    const alias=id(b.clientRunId)||id(b.client_run_id)||id(b.value?.clientRunId)||id(b.value?.client_run_id);
    const nextAlias=alias||e.alias,turn=this.turns.get(nextAlias??run)||this.turns.get(run);
    if(item.scope==='message'&&(alias&&alias!==item.turnId||turn&&item.turnId!==turn.turnId)){this.gap('CONFLICTING_IDENTITY');return;}
    e.alias=nextAlias;
    if(turn&&item.scope!=='message'){item.turnId=turn.turnId;item.scope='turn';}
    const isEnd=type.endsWith('_END');
    if(kind==='reasoning'||kind==='progress_text'){
      const previous=item.payload.kind==='reasoning'?item.payload.text??'':item.payload.kind==='progress_text'?item.payload.blocks.filter(x=>x.kind==='text').map(x=>x.text).join(''):'';
      let text=previous;
      if(typeof b.delta==='string')text=b.replace===true?b.delta:previous+b.delta;
      if(isEnd&&typeof b.content==='string'&&bytes(b.content)>=bytes(text))text=b.content;
      if(terminal(item.state)&&!isEnd)return;
      item.payload=kind==='reasoning'?{kind:'reasoning',text}:{kind:'progress_text',blocks:text?[{kind:'text',text}]:[]};
      if(isEnd)item.state='completed';
    }else if(kind==='tool'){
      const p=item.payload.kind==='tool'?{...item.payload}:{kind:'tool' as const};
      const state=object(data.part?.state)||object(data.state)||{};
      const name=id(data.toolCallName)||id(data.toolName)||id(data.tool)||id(data.name);
      if(name)p.name=name;
      const input=data.input??data.args??state.input;
      if(input!==undefined)p.input=input;
      if(type==='TOOL_CALL_ARGS'||type==='TOOL_CALL_CHUNK'){
        if(typeof b.delta==='string'){
          if(b.replace===true)e.inputBoundary=undefined;
          e.args=b.replace===true?b.delta:(e.args??'')+b.delta;
          if(bytes(e.args)>262144){e.args=undefined;this.limited();this.changed();return;}
          e.inputBoundary??=new ToolInputBoundary();p.input=e.args;
          if(e.inputBoundary.push(b.delta))try{p.input=JSON.parse(e.args);}catch{/* Keep a visible, bounded incomplete preview. */}
        }
      }
      const status=toolStatus(data.status??data.toolStatus??data.tool_status??state.status);
      if(snapshot&&status!=='unknown')item.state=status;
      // APP TOOL_CALL_END closes argument transport, never marks execution success.
      if(type==='TOOL_CALL_START'&&!terminal(item.state))item.state='running';
      if(type==='TOOL_CALL_RESULT'){
        const result=b.result??b.content??state.output;
        if(result!==undefined)p.output=result;
        if(!['failed','cancelled'].includes(item.state))item.state=b.isError===true||state.error!==undefined||data.error!==undefined?'failed':status==='unknown'?'completed':status;
      }else if(state.output!==undefined||data.output!==undefined)p.output=state.output!==undefined?state.output:data.output;
      if(state.error!==undefined||data.error!==undefined){p.error=state.error??data.error;item.state='failed';}
      if(data.isOutputTruncated===true||data.is_output_truncated===true)p.truncated=true;
      const t=object(data.part?.state?.time)||object(data.timing)||object(data.time)||{};
      const start=t.start??t.startedAt,end=t.end??t.finishedAt;
      const timing={...item.timing};
      try{if(start!==undefined)timing.startedAt=int64(String(start));if(end!==undefined)timing.finishedAt=int64(String(end));}catch{}
      if(timing.startedAt!==undefined&&timing.finishedAt!==undefined&&BigInt(timing.finishedAt)>=BigInt(timing.startedAt))timing.durationMs=String(BigInt(timing.finishedAt)-BigInt(timing.startedAt));
      if(Object.keys(timing).length)item.timing=timing;
      item.payload=p;
    }else{
      item.state='failed';item.payload={kind:'error',...(typeof b.message==='string'?{text:b.message}:{})};
    }
    if(turn&&['completed','failed','cancelled','interrupted'].includes(turn.state)&&['pending','running'].includes(item.state))item.state='unknown';
    if(kind==='tool'&&(snapshot||type==='TOOL_CALL_RESULT')){e.args=undefined;e.inputBoundary=undefined;}
    const payloadSize=bytes(JSON.stringify(item.payload)),size=payloadSize+bytes(e.args??'');
    if(payloadSize>262144||size>524288||this.contentBytes-e.size+size>7_340_032){e.args=undefined;e.inputBoundary=undefined;this.limited();this.changed();return;}
    if(live&&['tool','progress_text'].includes(kind))item.liveProgress={generation:this.liveGeneration,revision:String(++this.liveRevision)};
    this.contentBytes+=size-e.size;e.size=size;e.lastSequence=seq;e.changedAt=this.revision+1;e.item=freeze(item);
    const progress=++this.recoveryClock;
    this.recoveryRuns.set(this.runKey(source,run),progress);
    if(clientRun)this.recoveryRuns.set(this.runKey(source,clientRun),progress);
    while(this.recoveryRuns.size>256)this.recoveryRuns.delete(this.recoveryRuns.keys().next().value!);
    this.entries.set(key,e);this.diagnostics.accepted=count(this.diagnostics.accepted);this.changed();
  }
  reconcile(turns: readonly M.Turn[], presentations: readonly M.MessagePresentation[], freshThrough?:number) {
    if(this.closed||this.unavailable)return;
    this.turns=new Map(turns.filter(t=>t.conversationId===this.ref.conversationId).map(t=>[t.turnId,t]));
    let changed=false;
    for(const e of this.entries.values()){
      const turn=this.turns.get(e.alias??e.item.runId??e.item.turnId??'')||this.turns.get(e.item.runId??'');
      if(turn&&e.item.scope==='message'&&e.item.turnId!==turn.turnId){this.gap('CONFLICTING_IDENTITY');continue;}
      if(turn&&e.item.turnId!==turn.turnId){e.item=freeze({...e.item,turnId:turn.turnId,scope:'turn'});changed=true;}
      if(turn&&['completed','failed','cancelled','interrupted'].includes(turn.state)&&['pending','running'].includes(e.item.state)){
        e.item=freeze({...e.item,state:'unknown',coverage:partial('ITEM_OUTCOME_UNREPORTED')});changed=true;
      }
    }
    for(const value of presentations){
      if(value.message.runtimeId!==this.ref.runtimeId||value.message.conversationId!==this.ref.conversationId)continue;
      const anchor=this.anchors.get(value.message.messageId);
      if(!anchor||anchor.blocked||anchor.turn!==value.message.turnId)continue;
      if(value.answer.coverage.reasonCode==='CONTENT_REDACTED'){this.block(anchor.source,anchor.turn);continue;}
      const match=(e:Entry,i:M.PresentationItem)=>e.item.kind===i.kind&&e.item.sourceConversationId===anchor.source&&(e.item.turnId===anchor.turn||e.item.runId===anchor.turn||e.alias===anchor.turn)&&
        (matchesItemId(i.itemId,anchor.source,e.wireId,e.item.runId)||e.item.toolCallId!==undefined&&i.toolCallId===e.item.toolCallId);
      for(const i of value.process.items){
        if(!['reasoning','tool','progress_text','error'].includes(i.kind))continue;
        const matches=[...this.entries.values()].filter(e=>match(e,i));
        if(matches.length!==1)continue;
        const e=matches[0];
        if(e.canonicalRevision!==undefined&&BigInt(i.revision)<e.canonicalRevision)continue;
        if(freshThrough===undefined&&e.canonicalRevision===BigInt(i.revision)&&e.item.messageId===value.message.messageId&&e.item.canonicalItemId===i.itemId&&e.item.orderDomain==='canonical'&&(value.process.coverage.state!=='complete'||e.item.coverage.state==='complete'))continue;
        e.canonicalRevision=BigInt(i.revision);
        // A cache span establishes identity, not coverage or a more recent live payload.
        const authoritative=value.process.coverage.state==='complete'&&freshThrough!==undefined&&e.changedAt<=freshThrough;
        if(authoritative){e.needsBaseline=false;e.args=undefined;e.inputBoundary=undefined;}
        const next={...e.item,turnId:anchor.turn,scope:'message' as const,messageId:value.message.messageId,memberId:anchor.member,canonicalItemId:i.itemId,canonicalRevision:i.revision,order:i.order,orderDomain:'canonical' as const,...(authoritative?{state:i.state,payload:i.payload as M.LiveProcessItem['payload'],timing:i.timing,coverage:{state:'complete' as const}}:{})};
        const size=bytes(JSON.stringify(next.payload))+bytes(e.args??'');
        if(size>524288||this.contentBytes-e.size+size>7_340_032){this.limited();continue;}
        this.contentBytes+=size-e.size;e.size=size;e.item=freeze(next);changed=true;
      }
      // A cached span has no observation time and cannot retire a newer live item.
      if(freshThrough!==undefined){
        const prior=this.finalAnswers.get(value.message.messageId);
        if(prior&&freshThrough<prior.verifiedAt)continue;
        if(['folded','completed','failed','cancelled','interrupted'].includes(value.message.state)&&value.answer.state==='final'&&value.answer.coverage.state==='complete'){
          const candidates=[...this.entries].filter(([,e])=>e.item.kind==='progress_text'&&e.item.sourceConversationId===anchor.source&&(e.item.turnId===anchor.turn||e.item.runId===anchor.turn||e.alias===anchor.turn));
          const same=prior&&prior.source===anchor.source&&prior.turn===anchor.turn&&JSON.stringify(prior.ids)===JSON.stringify(value.answer.itemIds);
          const wires=new Set<string>(same?prior.wires:[]);
          for(const answerId of value.answer.itemIds){
            const matches=candidates.filter(([,e])=>matchesItemId(answerId,anchor.source,e.wireId,e.item.runId));
            if(matches.length!==1)continue;
            const [key,e]=matches[0];
            if(value.answer.itemIds.filter(i=>matchesItemId(i,anchor.source,e.wireId,e.item.runId)).length!==1)continue;
            if(e.changedAt>freshThrough||!e.item.runId)continue;
            wires.add(JSON.stringify([e.item.runId,e.wireId]));this.contentBytes-=e.size;this.entries.delete(key);changed=true;
          }
          if(wires.size)this.finalAnswers.set(value.message.messageId,{source:anchor.source,turn:anchor.turn,ids:[...value.answer.itemIds],wires,verifiedAt:freshThrough});
          else this.finalAnswers.delete(value.message.messageId);
          while(this.finalAnswers.size>128)this.finalAnswers.delete(this.finalAnswers.keys().next().value!);
        }else this.finalAnswers.delete(value.message.messageId);
      }
    }
    if(changed)this.changed();
  }
  recovered(value: M.MessagePresentation, sourceConversationId:string, freshThrough?:number) {
    if(this.closed||this.unavailable)return;
    const m=value.message;
    if(m.runtimeId!==this.ref.runtimeId||m.conversationId!==this.ref.conversationId||!m.turnId)return;
    this.diagnostics.recoveries=count(this.diagnostics.recoveries);
    if(value.answer.coverage.reasonCode==='CONTENT_REDACTED'||value.process.coverage.reasonCode==='CONTENT_REDACTED'){this.block(sourceConversationId,m.turnId);return;}
    this.anchors.set(m.messageId,{source:sourceConversationId,turn:m.turnId,member:m.sender.memberId,revision:m.revision,rowKey:this.anchors.get(m.messageId)?.rowKey,blocked:value.process.coverage.reasonCode==='CONTENT_REDACTED'});
    this.reconcile(this.turns.size?[...this.turns.values()]:[],[value],freshThrough??this.revision);
    // Canonical-only recovery is allowed solely inside the authorized message span.
    for(const i of value.process.items){
      if(!['reasoning','tool','progress_text','error'].includes(i.kind)||this.blockedRuns.has(this.runKey(sourceConversationId,m.turnId)))continue;
      if([...this.entries.values()].some(e=>e.item.messageId===m.messageId&&e.item.canonicalItemId===i.itemId))continue;
      const key=JSON.stringify(['canonical',m.messageId,i.itemId]);
      const size=bytes(JSON.stringify(i.payload));
      if(this.entries.size>=1024||size>262144||this.contentBytes+size>7_340_032){this.limited();continue;}
      const item:M.LiveProcessItem={processId:key,sourceConversationId,turnId:m.turnId,scope:'message',messageId:m.messageId,memberId:m.sender.memberId,canonicalItemId:i.itemId,canonicalRevision:i.revision,toolCallId:i.toolCallId,kind:i.kind as M.LiveProcessItem['kind'],payload:i.payload as M.LiveProcessItem['payload'],order:i.order,orderDomain:'canonical',revision:i.revision,state:i.state,timing:i.timing,coverage:value.process.coverage};
      this.entries.set(key,{item:freeze(item),wireId:i.itemId,lastSequence:0n,canonicalRevision:BigInt(i.revision),size,changedAt:this.revision+1,canonicalOnly:true});this.contentBytes+=size;
    }
    this.pruneAnchors();
    if(!this.diagnostics.limited&&[...this.entries.values()].every(e=>!e.needsBaseline))this.reason='LIVE_OBSERVATION';
    this.changed();
  }
}

/** Shared root snapshots: at most four roots/client (32 MiB payload + bounded metadata).
 * Last unsubscribe immediately frees its content; one observer leaving never revokes another. */
export class LiveProcessRegistry {
  private roots=new Map<string,{projection:LiveProcessProjection;refs:number}>();
  private key(scope:Scope,ref:M.ConversationRef){return JSON.stringify([scope.tenantId,scope.userId,scope.runtimeId,scope.installationId,scope.authGeneration,ref.conversationId]);}
  get(scope:Scope,ref:M.ConversationRef){return this.roots.get(this.key(scope,ref))?.projection;}
  acquire(scope:Scope,ref:M.ConversationRef){
    const key=this.key(scope,ref);let entry=this.roots.get(key);
    if(!entry){if(this.roots.size>=4)throw new BusinessError('UNSUPPORTED','Live process observation budget exceeded');entry={projection:new LiveProcessProjection(scope,ref),refs:0};this.roots.set(key,entry);}
    entry.refs++;let released=false;
    return {projection:entry.projection,release:()=>{if(released)return;released=true;if(--entry!.refs===0){entry!.projection.dispose();if(this.roots.get(key)===entry)this.roots.delete(key);}}};
  }
  consume(scope:Scope,input:ProcessInput){this.get(scope,{runtimeId:scope.runtimeId,conversationId:input.conversationId})?.consume(input);}
  store(scope:Scope,rows:readonly ReplicaRow[],replace=false){for(const e of this.roots.values())if(e.projection.scope===scope||JSON.stringify(e.projection.scope)===JSON.stringify(scope)){e.projection.store(rows,replace);const hub=rows.filter(r=>r.data.Source==='hub'&&r.data.RootConversationID===e.projection.ref.conversationId);if(hub.length)e.projection.consume({conversationId:e.projection.ref.conversationId,source:'durable',rows:hub});}}
  revoke(scope:Scope){for(const [key,e]of this.roots)if(JSON.stringify(e.projection.scope)===JSON.stringify(scope)){e.projection.dispose();this.roots.delete(key);}}
  close(){for(const e of this.roots.values())e.projection.dispose();this.roots.clear();}
}
