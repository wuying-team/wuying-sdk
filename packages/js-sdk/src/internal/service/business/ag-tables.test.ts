import { afterEach, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { Database } from '../../storage/business-database';
import { nativeEntityKey } from './native-projection';
import { agTables } from './ag-tables';
import { type Change, type Scope } from './ports';
const scope:Scope={tenantId:'t',userId:'u',runtimeId:'r',installationId:'i',authGeneration:'g'};
const open:Database[]=[];
afterEach(async()=>{await Promise.all(open.splice(0).map(d=>d.close()));});
function db(factory=new IDBFactory(),name=crypto.randomUUID()) {const d=new Database(factory,name);open.push(d);return d;}
function change(id:number,type='conversation',p:Record<string,unknown>={conversation_id:'c',name:'hello'},source='store'):Change {
 return {op:'upsert',row:{table:'native_outbox',key:JSON.stringify([source,type,'c']),version:String(id),data:{ID:id,Source:source,DataType:type,EntityKey:'c',Payload:JSON.stringify({op:'upsert',...p})}}};
}
function apply(d:Database,checkpoint:string,predecessor:string|null,changes:Change[],s=scope) {
 return d.apply({scope:s,streamId:'s',checkpoint,predecessor,phase:{kind:'incremental'},changes},()=>{});
}
it('creates nine AG stores and indexed columns while keeping Hub outside them',async()=>{
 const factory=new IDBFactory(),name=crypto.randomUUID(),d=db(factory,name);
 await apply(d,'1',null,[change(1),change(2,'hub_frame',{body:{delta:'Hub'}},'hub')]);
 const rows=await d.readTable(scope,'conversations',{field:'name',value:'hello'});
 expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({id:'c',conversation_id:'c',name:'hello'});
 expect((await d.read(scope)).rows).toHaveLength(2);
 const handle=await new Promise<IDBDatabase>((resolve,reject)=>{const r=factory.open(name);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
 expect(handle.version).toBe(2);for(const table of agTables)expect(handle.objectStoreNames.contains(table)).toBe(true);
 handle.close();
});
it('updates rows and checkpoint atomically, rejects conflicts and ignores older entity versions',async()=>{
 const d=db();await apply(d,'1',null,[change(2)]);
 await apply(d,'2','1',[change(1,'conversation',{conversation_id:'c',name:'old'})]);
 expect((await d.readTable(scope,'conversations'))[0].name).toBe('hello');
 await expect(apply(d,'3','2',[change(2,'conversation',{conversation_id:'c',name:'conflict'})])).rejects.toMatchObject({
  code:'PROTOCOL_ERROR', diagnostics:{table:'native_outbox',version:'2',source:'store',dataType:'conversation',changedFields:['Payload']},
 });
 expect(await d.checkpoint(scope,'s')).toBe('2');
 await expect(apply(d,'3','2',[change(3,'conversation',{conversation_id:'c',name:'new'}),change(4,'turn', {_sync:'invalid'})])).rejects.toThrow();
 expect(await d.checkpoint(scope,'s')).toBe('2');expect((await d.readTable(scope,'conversations'))[0].name).toBe('hello');
});
it('stores Hub frames with reused numeric IDs from different conversations independently',async()=>{
 const d=db();
 const frame=(root:string)=>({ID:7,Source:'hub',DataType:'hub_frame',RootConversationID:root,EntityKey:'frame',Payload:JSON.stringify({frame_type:'TEXT_MESSAGE_CONTENT',conversation_id:root,body:{delta:root}})});
 const write=(root:string):Change=>({op:'upsert',row:{table:'native_outbox',key:nativeEntityKey(frame(root)),version:'7',data:frame(root)}});
 await apply(d,'1',null,[write('root-a')]);
 await apply(d,'2','1',[write('root-b')]);
 expect((await d.read(scope)).rows.filter(row=>row.table==='native_outbox')).toHaveLength(2);
});
it('isolates the same primary key by user account; stores deletion tombstones for replay',async()=>{
 const d=db(),other={...scope,userId:'other'};await apply(d,'1',null,[change(1)]);
 await apply(d,'1',null,[change(1,'conversation',{conversation_id:'c',name:'other'})],other);
 await apply(d,'2','1',[change(2,'conversation',{conversation_id:'c',op:'delete'})]);
 expect(await d.readTable(scope,'conversations')).toEqual([]);
 expect((await d.readTable(other,'conversations'))[0].name).toBe('other');
 expect(JSON.parse(String((await d.read(scope)).rows[0].data.Payload)).op).toBe('delete');
});
it('does not expose snapshot staging rows and removes previous generation tables at cutover',async()=>{
 const d=db();await apply(d,'1',null,[change(1)]);
 const batch={scope,streamId:'s',checkpoint:'snap1',predecessor:null,phase:{kind:'snapshot' as const,id:'snapshot',stage:'begin' as const},changes:[change(2,'conversation',{conversation_id:'c',name:'snapshot'})]};
 await d.apply(batch,()=>{});expect((await d.readTable(scope,'conversations'))[0].name).toBe('hello');
 await d.apply({...batch,checkpoint:'snap2',predecessor:'snap1',phase:{kind:'snapshot',id:'snapshot',stage:'end',cutoverCheckpoint:'1'},changes:[]},()=>{});
 expect((await d.readTable(scope,'conversations'))[0].name).toBe('snapshot');
});
it('rebuilds the user view at cutover without dropping another source',async()=>{
 const d=db(),other={...scope,installationId:'another'};
 await apply(d,'1',null,[change(1,'conversation',{conversation_id:'c',name:'first'})]);
 await apply(d,'1',null,[change(1,'conversation',{conversation_id:'d',name:'second'})],other);
 await d.apply({scope,streamId:'s',checkpoint:'snap1',predecessor:null,phase:{kind:'snapshot',id:'snap',stage:'begin'},changes:[change(2,'conversation',{conversation_id:'c',name:'updated'})]},()=>{});
 expect((await d.readTable(scope,'conversations')).map(r=>r.name).sort()).toEqual(['first','second']);
 await d.apply({scope,streamId:'s',checkpoint:'snap2',predecessor:'snap1',phase:{kind:'snapshot',id:'snap',stage:'end',cutoverCheckpoint:'1'},changes:[]},()=>{});
 expect((await d.readTable(scope,'conversations')).map(r=>r.name).sort()).toEqual(['second','updated']);
 expect(await d.checkpoint(other,'s')).toBe('1');
});
it('materializes all supported export types without changing the original payload',async()=>{
 const d=db();const specs:[string,string,Record<string,unknown>][]=[
 ['agent_session','agent_session',{conversation_id:'c',session_id:'s'}],['turn','turns',{turn_id:'t',conversation_id:'c'}],
 ['text_final','turn_items',{msg_id:'m',conversation_id:'c',data_json:'{"text":"hi"}'}],
 ['permission','permissions',{permission_id:'p',lifecycle_status:'pending'}],['file','conversation_artifacts',{artifact_id:'a'}],
 ['attachment','attachments',{attachment_id:'a',created_at:'2026-09-24'}],['conversation_member','conversation_member',{member_id:'u',agent_identity_id:'agent'}],
 ['conversation_message','conversation_messages',{id:'m',summary_output_json:{text:'hi'}}],
 ];
 await apply(d,'1',null,specs.map(([type,,payload],i)=>change(i+1,type,payload)));
 for(const [,table] of specs)expect(await d.readTable(scope,table as typeof agTables[number])).toHaveLength(1);
 const original=specs.map(([type,,p],i)=>(change(i+1,type,p) as Extract<Change,{op:'upsert'}>).row.data.Payload).sort();
 expect((await d.read(scope)).rows.map(r=>r.data.Payload).sort()).toEqual(original);
});
it('reopens the first-version user database with its checkpoints and materialized data',async()=>{
 const factory=new IDBFactory(),name=crypto.randomUUID(),d=db(factory,name);
 await apply(d,'1',null,[change(1)]);
 await d.close();const reopened=db(factory,name);
 expect((await reopened.readTable(scope,'conversations'))[0].name).toBe('hello');
 expect(await reopened.checkpoint(scope,'s')).toBe('1');
});
it('rolls back invalid Store payload and leaves the checkpoint unchanged',async()=>{
 const d=db();await apply(d,'1',null,[change(1)]);
 await expect(apply(d,'2','1',[change(2,'conversation',{conversation_id:'c',name:'new'}),{op:'upsert',row:{table:'native_outbox',key:'invalid',version:'3',data:{Source:'store',DataType:'conversation',Payload:'invalid-json'}}}])).rejects.toThrow();
 expect(await d.checkpoint(scope,'s')).toBe('1');
 expect((await d.readTable(scope,'conversations'))[0].name).toBe('hello');
});
it('keeps unknown and prototype-named Store types in the archive without blocking progress',async()=>{
 const d=db();const types=['future_table','constructor','toString','__proto__'];
 await apply(d,'1',null,types.map((type,i)=>change(i+1,type,{value:'unknown'})));
 expect(await d.checkpoint(scope,'s')).toBe('1');expect((await d.read(scope)).rows).toHaveLength(4);
 for(const table of agTables)expect(await d.readTable(scope,table)).toEqual([]);
});
it('reads the sidebar through indexes without scanning message or Hub history, preserving account/source semantics',async()=>{
 const factory=new IDBFactory(),name=crypto.randomUUID(),d=db(factory,name);
 const generic=(table:string,key:string):Change=>({op:'upsert',row:{table,key,version:'1',data:{id:key}}});
 await apply(d,'1',null,[change(1),change(2,'conversation_member',{member_id:'member',conversation_id:'c'}),
  change(3,'conversation_message',{id:'message',conversation_id:'c'}),change(4,'hub_frame',{body:{delta:'large history'}},'hub'),
  ...['conversations','members','agent_catalog','runtime_agent_catalog','models'].map(t=>generic(t,t))]);
 await apply(d,'1',null,[change(1,'conversation',{conversation_id:'second',name:'second source'})],{...scope,installationId:'second'});
 await apply(d,'1',null,[change(1,'conversation',{conversation_id:'other-runtime',name:'other runtime'})],{...scope,runtimeId:'other'});
 await apply(d,'1',null,[change(1,'conversation',{conversation_id:'private',name:'other user'})],{...scope,userId:'private'});
 await apply(d,'2','1',[change(5,'conversation',{conversation_id:'c',op:'delete'})]);
 const full=await d.readAccount(scope);
 const expected=full.map(s=>({...s,rows:s.rows.filter(r=>['conversations','members','agent_catalog','runtime_agent_catalog'].includes(r.table)||r.table==='native_outbox'&&['conversation','conversation_member'].includes(String(r.data.DataType)))}));
 await d.close();const reopened=db(factory,name);
 // Intercept only this factory's database connection; reject the costly read itself,
 // so the regression fails even with a tiny fixture and fast fake IndexedDB.
 const nativeOpen=factory.open.bind(factory);
 factory.open=(...args:Parameters<IDBFactory['open']>)=>{
  const request=nativeOpen(...args);
  request.addEventListener('success',()=>{
   const connection=request.result,transaction=connection.transaction.bind(connection);
   connection.transaction=((...txArgs:Parameters<IDBDatabase['transaction']>)=>{
    const tx=transaction(...txArgs),objectStore=tx.objectStore.bind(tx);
    tx.objectStore=(storeName:string)=>{
     expect(['meta','rows','conversations','conversation_member']).toContain(storeName);
     const store=objectStore(storeName),index=store.index.bind(store);
     store.index=(indexName:string)=>{if(storeName==='rows')expect(indexName).toBe('accountTable');return index(indexName);};
     return store;
    };return tx;
   }) as IDBDatabase['transaction'];
  });return request;
 };
 expect(await reopened.readAccount(scope,undefined,undefined,'conversation-list')).toEqual(expected);
 expect(await reopened.readAccount(scope,'r',undefined,'conversation-list')).toEqual(expected.filter(s=>s.scope.runtimeId==='r'));
 expect(expected.flatMap(s=>s.rows).some(r=>String(r.data.Payload).includes('delete'))).toBe(true);
});
