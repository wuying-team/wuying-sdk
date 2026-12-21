import { afterEach, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { Database } from '../../storage/business-database';
import { AGRecovery, recoveryType } from './agmessage-recovery';
import { nativeEntityKey } from './native-projection';
import type { PushSink, Scope, ReplicaRow } from './ports';
import { sha256Hex } from '../../integrate/agentim/message/canonical';

const scope:Scope={tenantId:'tenant',userId:'user',runtimeId:'runtime',installationId:'installation',authGeneration:'auth'};
const opened:Database[]=[];
afterEach(async()=>{await Promise.all(opened.splice(0).map(d=>d.close()));});
function fixture(factory=new IDBFactory(),name=crypto.randomUUID()) {
  const database=new Database(factory,name);opened.push(database);
  const sink={rows:async(s:Scope,t:string)=>(await database.read(s)).rows.filter(r=>r.table===t&&!r.deleted),
    checkpoint:(s:Scope,t:string)=>database.checkpoint(s,t),store:async(batch:any)=>{await database.apply(batch,()=>{});},invalidate:()=>{},status:()=>{},
  } as unknown as PushSink;
  return {database,recovery:new AGRecovery(()=>sink),factory,name,sink};
}
const envelope=(phase:string,extra:Record<string,unknown>={})=>({type:recoveryType,phase,machineId:'machine',rootConversationId:'root',recoveryId:'round',recoverySequence:1,sourceGeneration:'source-generation',h:10,...extra});
const fact=(v=10,id='root',type='conversation')=>({version:v,dataType:type,entityKey:id,conversationId:'root',payload:JSON.stringify(type==='conversation'?{op:'upsert',conversation_id:'root',name:'baseline'}:{op:'upsert',conversation_id:'root',member_id:id})});
const wire=(version:number,root='root',name='delta')=>({ID:version,Source:'store',DataType:'conversation',EntityKey:root,RootConversationID:root,GroupID:root==='root'?'group':'other-group',Payload:JSON.stringify({op:'upsert',conversation_id:root,name})});
async function deliver(f:ReturnType<typeof fixture>,seq:string,phase:string,extra:Record<string,unknown>={}){await f.recovery.receive(scope,'group','root','machine',seq,envelope(phase,extra));}
async function seed(f:ReturnType<typeof fixture>,rows:Record<string,any>[]){await f.database.apply({scope,streamId:'seed',predecessor:null,checkpoint:'1',phase:{kind:'incremental'},changes:rows.map(r=>({op:'upsert',row:{table:'native_outbox',key:nativeEntityKey(r),version:String(r.ID),data:r}}))},()=>{});}
async function native(f:ReturnType<typeof fixture>){return (await f.database.read(scope)).rows.filter(r=>r.table==='native_outbox'&&!r.deleted);}

it('replays begin/page, survives restart, and atomically installs a covered root with later deltas',async()=>{
  const f=fixture();await seed(f,[wire(1,'root','old'),wire(2,'other','unrelated')]);
  await deliver(f,'1','begin');await deliver(f,'2','page',{page:1,rows:[fact()]});
  expect((await native(f)).find(r=>r.data.RootConversationID==='root')?.data.Payload).toContain('old');
  await deliver(f,'2','page',{page:1,rows:[fact()]});
  const again=new AGRecovery(()=>f.sink);await again.restore(scope);expect(again.recovering('group')).toBe(true);
  expect(await again.delta(scope,'group','3',[wire(12)])).toBe(true);
  await again.receive(scope,'group','root','machine','4',envelope('baseline_end',{totalPages:1}));
  await again.receive(scope,'group','root','machine','5',envelope('covered',{totalPages:1,k:12}));
  expect(again.recovering('group')).toBe(false);
  const rows=await native(f);expect(rows).toHaveLength(2);expect(rows.find(r=>r.data.RootConversationID==='root')?.data.Payload).toContain('delta');
  expect(rows.find(r=>r.data.RootConversationID==='other')?.data.Payload).toContain('unrelated');
  expect(await f.database.checkpoint(scope,'agmsg:group:store')).toBe('12');
  await again.receive(scope,'group','root','machine','5',envelope('covered',{totalPages:1,k:12}));
  expect(await native(f)).toEqual(rows);
  await expect(again.receive(scope,'group','root','machine','6',envelope('covered',{totalPages:1,k:13}))).rejects.toMatchObject({code:'PROTOCOL_ERROR'});
});
it('rejects wrong sender, wrong root, missing pages, changed repeated pages and invalid coverage',async()=>{
  const f=fixture();await expect(deliver(f,'1','begin',{machineId:'other'})).rejects.toMatchObject({code:'PROTOCOL_ERROR'});
  await expect(deliver(f,'1','begin',{rootConversationId:'other'})).rejects.toMatchObject({code:'PROTOCOL_ERROR'});
  await deliver(f,'1','begin');await expect(deliver(f,'2','page',{page:2,rows:[fact()]})).rejects.toMatchObject({code:'PROTOCOL_ERROR'});
  await deliver(f,'2','page',{page:1,rows:[fact()]});
  await expect(deliver(f,'3','page',{page:1,rows:[{...fact(),payload:'{}'}]})).rejects.toMatchObject({code:'PROTOCOL_ERROR'});
  await expect(deliver(f,'3','covered',{totalPages:1,k:12})).rejects.toMatchObject({code:'PROTOCOL_ERROR'});
  await expect(deliver(f,'3','baseline_end',{totalPages:2})).rejects.toMatchObject({code:'PROTOCOL_ERROR'});
  expect(await f.database.checkpoint(scope,'agmsg:group:store')).toBeNull();expect(f.recovery.recovering('group')).toBe(true);
});
it('handles Go omitempty empty baselines without changing another root or Hub facts',async()=>{
  const f=fixture();const hub={ID:3,Source:'hub',DataType:'hub_frame',EntityKey:'event',RootConversationID:'root',Payload:'{}'};
  await seed(f,[wire(1),wire(2,'other'),hub]);
  await deliver(f,'1','begin',{h:0});await deliver(f,'2','baseline_end',{h:0});await deliver(f,'3','covered',{h:0});
  const rows=await native(f);expect(rows).toHaveLength(2);expect(rows.some(r=>r.data.Source==='hub')).toBe(true);expect(rows.some(r=>r.data.RootConversationID==='other')).toBe(true);
});
it('validates chunk digests and preserves an unapplied failed final fragment',async()=>{
  const f=fixture();await deliver(f,'1','begin');const bytes=new TextEncoder().encode(JSON.stringify(envelope('page',{page:1,rows:[fact()]})));
  const digest=sha256Hex(bytes),cut=Math.floor(bytes.length/2);const encoded=(b:Uint8Array)=>btoa(String.fromCharCode(...b));
  await deliver(f,'2','chunk',{page:1,chunkIndex:0,chunkCount:2,chunkDigest:digest,chunkData:encoded(bytes.slice(0,cut))});
  await expect(deliver(f,'3','chunk',{page:1,chunkIndex:1,chunkCount:2,chunkDigest:'0'.repeat(64),chunkData:encoded(bytes.slice(cut))})).rejects.toMatchObject({code:'PROTOCOL_ERROR'});
  expect(await f.database.checkpoint(scope,'agmsg:recovery:group')).toBe('2');
  await deliver(f,'3','chunk',{page:1,chunkIndex:1,chunkCount:2,chunkDigest:digest,chunkData:encoded(bytes.slice(cut))});
  await deliver(f,'4','baseline_end',{totalPages:1});await deliver(f,'5','covered',{totalPages:1,k:10});expect(await native(f)).toHaveLength(1);
});
// 600 条基线在 fake-indexeddb 上执行完整 Database 事务；受限 CI 并发时可能超过默认 5 秒。
// 保留跨越 500 条批次边界的数据量与完整断言，仅为该重型用例设置有界时限。
it('keeps stale generations from overwriting a new round and supports baselines beyond one commit batch',async()=>{
  const f=fixture();await deliver(f,'1','begin',{h:1000,recoverySequence:2,recoveryId:'new-round'});
  await deliver(f,'2','begin',{recoverySequence:1});
  for(let page=1;page<=3;page++)await deliver(f,String(page+2),'page',{h:1000,recoverySequence:2,recoveryId:'new-round',page,rows:Array.from({length:200},(_,i)=>fact((page-1)*200+i+1,'member-'+page+'-'+i,'conversation_member'))});
  await deliver(f,'6','baseline_end',{h:1000,recoverySequence:2,recoveryId:'new-round',totalPages:3});
  await deliver(f,'7','covered',{h:1000,recoverySequence:2,recoveryId:'new-round',totalPages:3,k:1000});
  expect(await native(f)).toHaveLength(600);
},30000);

it('starts a new round after an abandoned large baseline without clearing visible facts or another group',async()=>{
  const f=fixture();await seed(f,[wire(1,'root','old-visible'),wire(2,'other','other-visible')]);
  await deliver(f,'1','begin',{h:1000});
  for(let page=1;page<=3;page++)await deliver(f,String(page+1),'page',{h:1000,page,rows:Array.from({length:200},(_,i)=>fact((page-1)*200+i+1,'member-'+page+'-'+i,'conversation_member'))});
  expect(await f.sink.rows(scope,'ag_recovery_fact')).toHaveLength(600);
  const rows=await native(f);
  await deliver(f,'5','begin',{h:1000,recoverySequence:2,recoveryId:'replacement'});
  expect(await f.sink.rows(scope,'ag_recovery_fact')).toHaveLength(0);
  expect(await native(f)).toEqual(rows);
  expect(f.recovery.recovering('group')).toBe(true);
  await deliver(f,'6','baseline_end',{h:1000,recoverySequence:2,recoveryId:'replacement'});
  await deliver(f,'7','covered',{h:1000,recoverySequence:2,recoveryId:'replacement',k:1000});
  expect((await native(f)).map(r=>r.data.RootConversationID)).toEqual(['other']);
});
