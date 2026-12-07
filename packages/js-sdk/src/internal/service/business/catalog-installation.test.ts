import { expect, it, vi } from 'vitest';
import { IDBFactory, IDBDatabase, IDBIndex } from 'fake-indexeddb';
import { AgentManager } from '../../../manager/agent-manager';
import { Database } from '../../storage/business-database';
import { ProductionIntegration } from '../../integrate/gateway/production-integration';
import { NativeProjection } from './native-projection';
import type { ReplicaRow, Scope } from './ports';
import { Replica } from './replica';
import { Service } from './service';
import { FixtureIntegration, testScope } from './test-fixture';

const catalog = (available: boolean, version = '1'): ReplicaRow[] => [
  { table: 'agent_catalog', key: 'runtime', version, data: { agents: [{
    id: 'codex', name: 'Codex', type: 'acp', enabled: true, available,
    probeStatus: available ? 'available' : 'not_installed',
  }] } },
  { table: 'runtime_agent_catalog', key: 'runtime', version, data: { agents: [{
    agentInstanceId: 'codex', adapterType: 'acp', bizType: 'standard', enabled: true,
    probeStatus: available ? 'available' : 'not_installed',
  }] } },
  { table: 'runtime_model_catalog', key: 'runtime', version, data: { models: [{
    agentId: 'codex', modelId: available ? 'current-model' : 'old-model', enabled: true,
  }] } },
];
const put = (db: Database, scope: Scope, rows: ReplicaRow[], checkpoint = '1', predecessor: string | null = null) => db.apply({
  scope, streamId: 'catalog-test', checkpoint, predecessor, phase: { kind: 'incremental' },
  changes: rows.map(row => ({ op: 'upsert' as const, row })),
}, () => {});
const conversation = (id: string): ReplicaRow => ({ table: 'native_outbox', key: id, version: '1', data: {
  Source: 'store', DataType: 'conversation', Payload: JSON.stringify({ op: 'upsert',
    conversation_id: id, conversation_role: 'primary', agent_id: 'codex', name: id }),
} });

it.each([
  ['a-current', 'z-old', true], ['z-current', 'a-old', true], ['a-current', 'z-old', false],
])('uses %s catalog rather than %s across full, summary and cached reads', async (currentId, oldId, available) => {
  const db = new Database(new IDBFactory());
  const current = { ...testScope, installationId: currentId }, old = { ...testScope, installationId: oldId };
  const replica = new Replica(db, new NativeProjection());
  try {
    await put(db, current, [...catalog(available), conversation('current-conversation')]);
    // Higher source-local revisions and later arrival cannot transfer directory ownership.
    await put(db, old, [...catalog(!available, '9999'), conversation('historical-conversation')]);
    replica.authorize([current]);
    for (const purpose of ['all', 'summary'] as const) {
      const { view } = await replica.read('runtime', undefined, purpose);
      expect(view.agents).toMatchObject([{ agentId: 'codex', availability: available ? 'available' : 'unavailable' }]);
      expect(view.models[0].modelId).toBe(available ? 'current-model' : 'old-model');
      expect(view.conversations.map(c => c.conversationId).sort()).toEqual(['current-conversation', 'historical-conversation']);
    }
    await replica.read('runtime', 'current-conversation');
    expect(replica.readPreview('runtime', 'current-conversation')?.view.agents[0].availability).toBe(available ? 'available' : 'unavailable');
    // Reopening the same persisted cache must not revive the historical directory.
    replica.close();
    const reopened = new Replica(db, new NativeProjection());
    reopened.authorize([current]);
    expect((await reopened.read('runtime')).view.agents[0].availability).toBe(available ? 'available' : 'unavailable');
    reopened.authorize([old]);
    expect((await reopened.read('runtime')).view.agents[0].availability).toBe(available ? 'unavailable' : 'available');
    reopened.close();
  } finally { replica.close(); await db.close(); }
});

it('does not borrow an old installation directory when the current catalog is missing', async () => {
  const db = new Database(new IDBFactory()), replica = new Replica(db, new NativeProjection());
  try {
    await put(db, { ...testScope, installationId: 'z-old' }, catalog(true));
    await put(db, testScope, [conversation('retained')]);
    replica.authorize([testScope]);
    const { view } = await replica.read('runtime', undefined, 'summary');
    expect(view.agents).toEqual([]);
    expect(view.models).toEqual([]);
    expect(view.modelCatalogReady).toBe(false);
    expect(view.conversations).toHaveLength(1);
  } finally { replica.close(); await db.close(); }
});

it('publishes current installation changes through the public Agent observer', async () => {
  const integration = new FixtureIntegration(); integration.recipe = new NativeProjection();
  const service = new Service(integration, new IDBFactory()), manager = new AgentManager(service);
  try {
    await manager.listAgents({}, { runtimeId: 'runtime' });
    await put(service.replica.database, testScope, catalog(false));
    await put(service.replica.database, { ...testScope, installationId: 'z-old' }, catalog(false, '9999'));
    const states: string[] = [];
    const subscription = await manager.subscribeAgents({}, { runtimeId: 'runtime' }, {
      onSnapshot: s => states.push(s.data[0].availability), onError: error => { throw error; },
    });
    await service.replica.store({ scope: testScope, streamId: 'catalog-test', checkpoint: '2', predecessor: '1',
      phase: { kind: 'incremental' }, changes: catalog(true, '2').map(row => ({ op: 'upsert', row })) });
    await vi.waitFor(() => expect(states).toEqual(['unavailable', 'available']));
    expect((await manager.listAgentModels({}, { runtimeId: 'runtime', agentId: 'codex' })).items[0].modelId).toBe('current-model');
    subscription.unsubscribe();
  } finally { await service.close(); }
});

it('scoped Agent/model reads use catalog indexes without loading conversation/member or body stores',async()=>{
 const integration=Object.assign(new FixtureIntegration(),{scopedReadiness:true,read:vi.fn(async()=>({models:[{id:'fresh-model'}]}))});integration.recipe=new NativeProjection();
 const service=new Service(integration,new IDBFactory()),manager=new AgentManager(service);
 try{
 await manager.listAgents({},{runtimeId:'runtime'});
 await put(service.replica.database,testScope,[...catalog(true),conversation('current')]);
 await put(service.replica.database,{...testScope,installationId:'z-old'},[...catalog(false,'9999'),conversation('old')]);
 const tx=vi.spyOn(IDBDatabase.prototype,'transaction'),reads=vi.spyOn(IDBIndex.prototype,'getAll');
 try{
 expect((await manager.listAgents({},{runtimeId:'runtime'})).items).toMatchObject([{agentId:'codex',availability:'available'}]);
 expect((await manager.listAgentModels({},{runtimeId:'runtime',agentId:'codex'})).items[0].modelId).toBe('current-model');
 expect((await manager.getAgentModelCatalog({},{runtimeId:'runtime',agentId:'codex',consistency:'refresh'})).data.models[0].modelId).toBe('fresh-model');
 expect(tx.mock.calls.every(([stores])=>Array.isArray(stores)&&stores.every(store=>['meta','rows'].includes(store)))).toBe(true);
 expect(reads.mock.calls.filter((_,i)=>(reads.mock.contexts[i] as IDBIndex).objectStore.name==='rows').map(([query])=>(query as string[])[1])).not.toEqual(expect.arrayContaining(['conversations','members','native_outbox']));
 }finally{tx.mockRestore();reads.mockRestore();}
 // Catalog-only omission is not absence of history, and old catalogs never supply missing current facts.
 expect((await service.replica.read('runtime',undefined,'catalog')).view.conversations).toEqual([]);
 service.replica.authorize([{...testScope,installationId:'new-empty'}]);
 const empty=await service.replica.read('runtime',undefined,'catalog');expect(empty.view.agents).toEqual([]);expect(empty.view.models).toEqual([]);expect(empty.view.modelCatalogReady).toBe(false);
 }finally{await service.close();}
});

it('unchanged catalog refresh validates the active installation via indexed rows without loading cached bodies',async()=>{
 const integration=Object.assign(new FixtureIntegration(),{scopedReadiness:true});integration.recipe=new NativeProjection();
 const service=new Service(integration,new IDBFactory()),manager=new AgentManager(service),p=new ProductionIntegration({authCode:'synthetic'},{clientId:'test',readinessMode:'scoped'});
 try{
 await manager.listAgents({},{runtimeId:'runtime'});
 const rows=catalog(true);await put(service.replica.database,testScope,[rows[0],conversation('cached')]);
 const payloads={'agent.list':{schemaVersion:'1',dataType:'agent.list',agents:rows[1].data.agents},'agent.models':{schemaVersion:'1',dataType:'agent.models',models:rows[2].data.models}};
 for(const [dataType,payload] of Object.entries(payloads))await service.replica.database.apply({scope:testScope,streamId:'runtime_data:'+dataType,checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:[{op:'upsert',row:{table:dataType==='agent.list'?'runtime_agent_catalog':'runtime_model_catalog',key:'runtime',version:'1',data:payload}}]},()=>{});
 await put(service.replica.database,{...testScope,installationId:'z-old'},catalog(false,'9999'));
 const target={scope:testScope,target:'m',session:'s',agents:rows[0].data.agents};
 Object.assign(p,{targets:new Map([['runtime',target]]),controlReady:true,sink:integration.sink,rpc:async()=>target.agents,authentication:{runtimeData:async(_runtime:string,type:keyof typeof payloads)=>({payload:payloads[type],dataVersion:'1'})}});
 const tx=vi.spyOn(IDBDatabase.prototype,'transaction'),sinkRows=vi.spyOn(integration.sink!,'rows');
 try{
 await (p as unknown as {refreshCatalog(target:unknown):Promise<void>}).refreshCatalog(target);
 expect(sinkRows.mock.calls.map(call=>call[1]).sort()).toEqual(['runtime_agent_catalog','runtime_model_catalog']);
 expect(tx.mock.calls.every(([stores])=>Array.isArray(stores)&&stores.every(store=>['meta','rows'].includes(store)))).toBe(true);
 expect(p.scopedProjection(testScope,{phase:'initializing',coverage:'partial',generation:'test',viewVersion:'1',statusVersion:'1'},'models').phase).toBe('ready');
 }finally{tx.mockRestore();sinkRows.mockRestore();}
 }finally{await service.close();}
});
