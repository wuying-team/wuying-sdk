import type * as M from '../../../model/business';
import type { VisibleGroup, HistoryPage, HistoryRecord } from '../../integrate/agentim/message/types';
import type { ReplicaRow, Scope } from './ports';
import { BusinessError, Bus, canonical, clone, int64, text } from './common';
import { NativeProjection, decimal, nativeEntityKey, nativePayload, object } from './native-projection';
import { agOutboxType, assembleOutboxChunks, chunkPrefix, parseOutboxChunk, type OutboxChunk } from './agmessage-envelope';
import { messageKey, page } from './service';

export interface HistoryPorts {
  principal: { tenantId: string; userId: string };
  resolve(conversationId: string, controllerUserId?: string): Promise<VisibleGroup>;
  batch(groupId: string): Promise<VisibleGroup | undefined>;
  history(groupId: string, afterSeq: string): Promise<HistoryPage>;
  controller(runtimeId: string): string | undefined;
  runtime(controllerUserId: string): string | undefined;
  valid(group?: M.ConversationReadBinding): boolean | Promise<boolean>;
}
interface HistorySnapshot { after:string;rows:Map<string,ReplicaRow>;bytes:number }
interface Cached {
  binding: M.ConversationReadBinding;
  after: string; target?: string; complete: boolean; dirty: boolean;
  rows: Map<string, ReplicaRow>; chunks: Map<string, Map<number, OutboxChunk>>;
  bytes: number; records: number; task?: Promise<void>; draft?: Cached; snapshots:Map<string,HistorySnapshot>;
}
const retry=(message:string)=>new BusinessError('SYNC_NOT_READY',message,'not_started',true);
const MAX_CACHES=4, MAX_BYTES=64*1024*1024, MAX_RECORDS=200000, MAX_ROWS=100000;
/** Separate read model: it never authorizes a Runtime, runs an AG handler, or advances inbox/applied cursors. */
export class ConversationHistoryReader {
  readonly bus=new Bus<string>();
  private caches=new Map<string,Cached>();
  private bindings=new Map<string,M.ConversationReadBinding>();
  private pending=new Map<string,Promise<M.ConversationReadBinding>>();
  private denied=new Map<string,number>();
  private closed=false;
  private readonly recipe=new NativeProjection();
  constructor(private readonly ports:HistoryPorts){}
  close(){this.closed=true;this.caches.clear();this.bindings.clear();this.denied.clear();this.bus.clear();}
  invalidate(groupId:string,generation?:number){
    const cached=this.caches.get(groupId);let changed=!!cached;
    generation??=cached?.binding.membershipGeneration;
    this.caches.delete(groupId);
    for(const [key,binding]of this.bindings)if(binding.groupId===groupId){generation=Math.max(generation??0,binding.membershipGeneration);this.bindings.delete(key);changed=true;}
    if(generation!==undefined){if(this.denied.size>=256&&!this.denied.has(groupId))this.denied.delete(this.denied.keys().next().value!);this.denied.set(groupId,Math.max(generation,this.denied.get(groupId)??0));}
    if(changed)this.bus.emit(groupId);
  }
  notify(groupId:string){const cache=this.caches.get(groupId);if(cache)cache.dirty=true;this.bus.emit(groupId);}
  private async check(binding?:M.ConversationReadBinding){
    if(this.closed)throw new BusinessError('CLIENT_CLOSED','History reader closed');
    if(binding&&(this.denied.get(binding.groupId)??0)>=binding.membershipGeneration)throw new BusinessError('FORBIDDEN','History membership was revoked');
    if(!await this.ports.valid(binding)){if(binding)this.invalidate(binding.groupId,binding.membershipGeneration);throw new BusinessError('FORBIDDEN','History read authorization changed');}
    if(this.closed)throw new BusinessError('CLIENT_CLOSED','History reader closed');
  }
  private key(req:M.ConversationReadQuery){return canonical([req.conversationId,req.runtimeId]);}
  private metadata(group:VisibleGroup,cid:string):M.ConversationReadBinding{
    if(!group||group.conversationId!==cid||group.status!=='ready'||!group.controllerUserId||!Number.isSafeInteger(group.membershipGeneration)||group.membershipGeneration<1)
      throw new BusinessError('FORBIDDEN','Conversation read binding is unavailable');
    return {conversationId:cid,groupId:group.groupId,controllerUserId:group.controllerUserId,membershipGeneration:group.membershipGeneration,
      ...(this.ports.runtime(group.controllerUserId)?{runtimeId:this.ports.runtime(group.controllerUserId)}:{}),
      ...(group.groupName?{name:group.groupName}:{}),joinedAfterSeq:group.joinedAfterSeq};
  }
  private same(a:M.ConversationReadBinding,b:M.ConversationReadBinding){return a.groupId===b.groupId&&a.conversationId===b.conversationId&&a.controllerUserId===b.controllerUserId&&a.membershipGeneration===b.membershipGeneration&&a.joinedAfterSeq===b.joinedAfterSeq;}
  async resolve(req:M.ConversationReadQuery):Promise<M.ConversationReadBinding>{
    await this.check();text(req.conversationId,'conversationId');
    if(req.conversationId.length>256)throw new BusinessError('INVALID_ARGUMENT','Conversation ID is too long');
    const hint=req.runtimeId===undefined?undefined:this.ports.controller(text(req.runtimeId,'runtimeId'));
    if(req.runtimeId!==undefined&&!hint)throw new BusinessError('FORBIDDEN','Runtime is outside the authorized directory');
    const key=this.key(req),existing=this.pending.get(key);if(existing)return existing;
    if(this.pending.size>=64)throw retry('Conversation read lookup capacity exhausted');
    const task=(async()=>{
      const prior=this.bindings.get(key);
      if(prior){await this.verify(prior);const runtimeId=this.ports.runtime(prior.controllerUserId);return clone({...prior,runtimeId});}
      const group=await this.ports.resolve(req.conversationId,hint);await this.check();
      const binding=this.metadata(group,req.conversationId);await this.check(binding);
      if(this.bindings.size>=256)this.bindings.delete(this.bindings.keys().next().value!);
      this.bindings.set(key,binding);return clone(binding);
    })().finally(()=>{if(this.pending.get(key)===task)this.pending.delete(key);});
    this.pending.set(key,task);return task;
  }
  private async verify(binding:M.ConversationReadBinding){
    await this.check(binding);
    const group=await this.ports.batch(binding.groupId);
    await this.check(binding);
    if(!group||!this.same(binding,this.metadata(group,binding.conversationId))){this.invalidate(binding.groupId);throw new BusinessError('FORBIDDEN','Conversation membership changed');}
  }
  async list(req:M.ConversationHistoryQuery):Promise<M.Snapshot<M.ConversationHistory>>{
    const binding=await this.resolve(req);
    if(req.groupId!==undefined&&req.groupId!==binding.groupId)throw new BusinessError('CONFLICT','History group does not match resolved conversation');
    await this.verify(binding);
    let cached=this.caches.get(binding.groupId);
    if(cached&&!this.same(cached.binding,binding)){this.invalidate(binding.groupId);cached=undefined;}
    if(req.cursor&&!cached?.complete)throw new BusinessError('CURSOR_EXPIRED','History snapshot is no longer retained');
    if(!cached){
      while(this.caches.size>=MAX_CACHES){const idle=[...this.caches.entries()].find(([,value])=>!value.task);if(!idle)throw retry('History read cache capacity exhausted');this.caches.delete(idle[0]);}
      cached={binding,after:binding.joinedAfterSeq??'0',complete:false,dirty:true,rows:new Map(),chunks:new Map(),bytes:0,records:0,snapshots:new Map()};
      this.caches.set(binding.groupId,cached);
    }
    // Once a display cursor exists, use its same full-history materialization; a new explicit root read refreshes it.
    if(!req.cursor||!cached.complete){
      if(!cached.task){const current=cached;const task=this.load(current).finally(()=>{if(current.task===task)current.task=undefined;});current.task=task;}
      try{await cached.task;}catch(error){if(error instanceof BusinessError&&error.code==='FORBIDDEN')this.invalidate(binding.groupId,binding.membershipGeneration);throw error;}
    }
    await this.verify(binding);
    if(this.caches.get(binding.groupId)!==cached||!cached.complete)throw retry('History read snapshot retired');
    const snapshot=this.displaySnapshot(cached,req.cursor);
    const runtimeId=this.ports.runtime(binding.controllerUserId)??'im-read:'+binding.groupId;
    const scope:Scope={...this.ports.principal,runtimeId,installationId:binding.groupId,authGeneration:String(binding.membershipGeneration)};
    const view=this.recipe.decode([...snapshot.rows.values()],scope);
    const generation=canonical([this.ports.principal,binding.groupId,binding.membershipGeneration,snapshot.after]);
    const messages=page(view.messages.filter(m=>m.conversationId===binding.conversationId),req,{kind:'im-read-history',groupId:binding.groupId,conversationId:binding.conversationId},generation,messageKey,true);
    const conversation=view.conversations.find(c=>c.conversationId===binding.conversationId);
    if(conversation)conversation.capabilities={send:{supported:false,reasonCode:'READ_ONLY_HISTORY'},configure:{supported:false,reasonCode:'READ_ONLY_HISTORY'},members:{supported:false,reasonCode:'READ_ONLY_HISTORY'}};
    return clone({data:{...messages,...(conversation?{conversation}:{}),members:view.members.filter(m=>m.conversationId===binding.conversationId),
      turnItems:view.items.filter(m=>m.conversationId===binding.conversationId),turns:view.turns.filter(m=>m.conversationId===binding.conversationId),
      activities:view.activities.filter(m=>m.conversationId===binding.conversationId),presentations:view.presentations.filter(m=>m.message.conversationId===binding.conversationId)},
      projection:{phase:'ready',coverage:'complete',controlReady:false,readinessDomain:'conversation',generation,viewVersion:snapshot.after,statusVersion:String(binding.membershipGeneration)}});
  }
  private displaySnapshot(cache:Cached,cursor?:string):HistorySnapshot{
    if(!cursor)return {after:cache.after,rows:cache.rows,bytes:cache.bytes};
    let after:string;
    try{
      if(cursor.length>32768)throw Error();
      const raw=JSON.parse(decodeURIComponent(cursor)),generation=JSON.parse(raw.generation);
      if(!Array.isArray(generation)||generation.length!==4||canonical(generation.slice(0,3))!==canonical([this.ports.principal,cache.binding.groupId,cache.binding.membershipGeneration]))throw Error();
      after=int64(generation[3]);
    }catch{throw new BusinessError('INVALID_ARGUMENT','Invalid history snapshot cursor');}
    if(after===cache.after)return {after,rows:cache.rows,bytes:cache.bytes};
    const snapshot=cache.snapshots.get(after);
    if(!snapshot)throw new BusinessError('CURSOR_EXPIRED','History snapshot is no longer retained');
    return snapshot;
  }
  private memoryBytes(replacement?:Cached):number{
    return [...this.caches.values()].reduce((total,cache)=>total+cache.bytes+[...cache.snapshots.values()].reduce((n,snapshot)=>n+snapshot.bytes,0)
      +(replacement&&cache.binding.groupId===replacement.binding.groupId?replacement.bytes:cache.draft?.bytes??0),0);
  }
  private evictSnapshot():boolean{
    for(const cache of this.caches.values())if(cache.snapshots.size){cache.snapshots.delete(cache.snapshots.keys().next().value!);return true;}
    return false;
  }
  private async load(owner:Cached){
    const cache=owner.draft??{...owner,rows:new Map(owner.rows),chunks:new Map([...owner.chunks].map(([key,parts])=>[key,new Map(parts)])),task:undefined,draft:undefined,complete:false};
    owner.draft=cache;
    await this.fill(cache,owner);
    if(this.caches.get(owner.binding.groupId)!==owner)throw retry('History read snapshot retired');
    if(owner.complete&&owner.after!==cache.after){
      owner.snapshots.set(owner.after,{after:owner.after,rows:owner.rows,bytes:owner.bytes});
      while(owner.snapshots.size>2)owner.snapshots.delete(owner.snapshots.keys().next().value!);
    }
    Object.assign(owner,{after:cache.after,target:cache.target,complete:cache.complete,dirty:cache.dirty,rows:cache.rows,chunks:cache.chunks,bytes:cache.bytes,records:cache.records,draft:undefined});
    while(this.memoryBytes()>MAX_BYTES&&this.evictSnapshot()){/* Old display cursors explicitly expire under the shared memory budget. */}
  }
  private async fill(cache:Cached,owner:Cached){
    const deadline=Date.now()+10000;
    for(let pages=0;pages<256;pages++){
      await this.check(cache.binding);
      if(this.caches.get(cache.binding.groupId)!==owner)throw retry('History read snapshot retired');
      if(Date.now()>=deadline)throw retry('History read time budget exhausted');
      const reply=await this.ports.history(cache.binding.groupId,cache.after);
      await this.check(cache.binding);
      if(this.caches.get(cache.binding.groupId)!==owner)throw retry('History read snapshot retired');
      const upper=int64(reply.snapshotMaxSeq),next=int64(reply.nextAfterSeq),lower=BigInt(cache.after);
      if(reply.groupId!==cache.binding.groupId||!Array.isArray(reply.records)||reply.records.length>500||typeof reply.more!=='boolean'||BigInt(next)<lower||BigInt(next)>BigInt(upper))
        throw new BusinessError('PROTOCOL_ERROR','Invalid history page boundary');
      const target=BigInt(cache.target??upper);
      let prior=lower;
      for(const record of reply.records){
        const seq=BigInt(int64(record.seq));
        if(seq!==prior+1n||seq>BigInt(next))throw new BusinessError('PROTOCOL_ERROR','History page is not a continuous ordered range');
        prior=seq;
      }
      if(prior!==BigInt(next))throw new BusinessError('PROTOCOL_ERROR','History page skipped records');
      // Commit one validated page atomically. A malformed row/chunk or capacity error cannot poison resumable progress.
      const staged:Cached={...cache,rows:new Map(cache.rows),chunks:new Map([...cache.chunks].map(([key,parts])=>[key,new Map(parts)])),task:undefined,draft:undefined};
      for(const record of reply.records){
        if(BigInt(record.seq)>target)continue;
        if(++staged.records>MAX_RECORDS)throw retry('History record capacity exhausted');
        this.consume(staged,record);
      }
      Object.assign(cache,{rows:staged.rows,chunks:staged.chunks,bytes:staged.bytes,records:staged.records});
      cache.target??=upper;
      cache.after=BigInt(next)>target?cache.target:next;
      if(BigInt(cache.after)>=target){
        if(cache.chunks.size){cache.target=undefined;throw retry('History contains an incomplete outbox chunk; retry may acquire a newer complete watermark');}
        cache.complete=true;cache.dirty=false;cache.target=undefined;return;
      }
      if(!reply.more||BigInt(next)<=lower)throw new BusinessError('PROTOCOL_ERROR','History page ended before snapshot boundary');
    }
    throw retry('History read page budget exhausted');
  }
  private consume(cache:Cached,record:HistoryRecord){
    // Every JSON value is legal IM data. Only recognized business objects enter the strict outbox decoder.
    if(!record.data||typeof record.data!=='object'||Array.isArray(record.data)||![agOutboxType,agOutboxType+'.batch',agOutboxType+'.chunk'].includes(String(record.data.type)))return;
    let envelope=object(record.data);
    if(record.senderUserId!==cache.binding.controllerUserId||envelope.machineId!==record.senderUserId||envelope.rootConversationId!==cache.binding.conversationId)
      throw new BusinessError('FORBIDDEN','Historical outbox scope mismatch');
    if(envelope.type===agOutboxType+'.chunk'){
      const chunk=parseOutboxChunk(envelope),key=chunkPrefix(cache.binding.groupId,chunk);
      let parts=cache.chunks.get(key);if(!parts){if(cache.chunks.size>=16)throw retry('History chunk capacity exhausted');parts=new Map();cache.chunks.set(key,parts);}
      const old=parts.get(chunk.index);if(old&&canonical(old)!==canonical(chunk))throw new BusinessError('PROTOCOL_ERROR','Conflicting historical chunk');
      parts.set(chunk.index,chunk);
      let bytes=0;for(const set of cache.chunks.values())for(const part of set.values())bytes+=part.data.length;
      if(bytes>4*1024*1024)throw retry('History chunk byte capacity exhausted');
      if(parts.size<chunk.count)return;
      envelope=assembleOutboxChunks([...parts.values()]);cache.chunks.delete(key);
    }
    const rows=envelope.type===agOutboxType+'.batch'?envelope.rows:[envelope.row];
    if(!Array.isArray(rows)||!rows.length||rows.length>50)throw new BusinessError('PROTOCOL_ERROR','Invalid historical outbox batch');
    let prior=0n,source='';
    for(const value of rows){
      const row=object(value),id=decimal(row.ID);
      if(!['store','hub','agent'].includes(row.Source)||typeof row.Payload!=='string'||typeof row.EntityKey!=='string'||typeof row.DataType!=='string'||
        row.RootConversationID!==cache.binding.conversationId||row.GroupID&&row.GroupID!==cache.binding.groupId||BigInt(id)<=prior||source&&row.Source!==source)
        throw new BusinessError('PROTOCOL_ERROR','Invalid historical outbox row');
      nativePayload(row);prior=BigInt(id);source=row.Source;
      const key=nativeEntityKey(row),entry:ReplicaRow={table:'native_outbox',key,version:id,data:row};
      const old=cache.rows.get(key);
      if(old&&BigInt(old.version)>BigInt(id))continue;
      if(old&&old.version===id){if(canonical(old)!==canonical(entry))throw new BusinessError('CONFLICT','Same historical entity version differs');continue;}
      const size=new TextEncoder().encode(canonical(entry)).length*4+256;
      const oldSize=old?new TextEncoder().encode(canonical(old)).length*4+256:0;
      let total=this.memoryBytes(cache)+size-oldSize;
      while(total>MAX_BYTES&&this.evictSnapshot())total=this.memoryBytes(cache)+size-oldSize;
      if(total>MAX_BYTES||!old&&cache.rows.size>=MAX_ROWS)throw retry('History materialization capacity exhausted');
      cache.rows.set(key,entry);cache.bytes+=size-oldSize;
    }
  }
}
