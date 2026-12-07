import {describe, expect, it, vi} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';
import {NativeProjection} from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/native-projection';
import {NativeProjection as OriginalProjection} from '../../.cache/sdk/wuying-sdk-nodejs/src/internal/service/business/native-projection';
import {Service} from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/service';
import {FixtureIntegration, testScope} from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/test-fixture';
import {AgentManager} from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/manager/agent-manager';
import type {ReplicaRow} from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/ports';
const entry = {id:'owner-agent',name:'MindCenter',type:'generic-ws',enabled:true,available:true,routing:{role:'primary'},features:{approval:true,thinking:true,steer:false,privateGrant:'discard'}};
const row = (features:unknown=entry.features, version='1', table='agent_catalog', key='runtime'):ReplicaRow => ({table,key,version,data:{agents:[{...entry,features,
  ...(table==='runtime_agent_catalog'?{agentInstanceId:entry.id,type:'acp',adapterType:'acp',bizType:'standard',probeStatus:'available'}:{})}]}});
const decode = (r=row()) => new NativeProjection().decode([r],testScope).agents[0];
describe('owner-advertised session controls in the public SDK Agent directory',()=>{
  it('preserves the canonical boolean features discarded by the pinned SDK without copying unrelated fields',()=>{
    expect(new OriginalProjection().decode([row()],testScope).agents[0]).not.toHaveProperty('features');
    expect(decode().features).toEqual({approval:true,thinking:true,steer:false});
  });
  it('retains explicit false without granting capability from a known name or primary role',()=>{
    expect(decode(row({approval:false,thinking:false})).features).toEqual({approval:false,thinking:false});
    expect(decode(row({}))).not.toHaveProperty('features');
  });
  it.each([undefined,null,[],true,'true',{approval:'true'},{approval:1},{approval:{supported:true}}])('does not turn missing/malformed feature data into approval power: %j',value=>{
    const r=row(null);(r.data.agents as any[])[0].features=value;
    expect(decode(r)).not.toHaveProperty('features');
  });
  it('does not borrow product authority from the management inventory or another Runtime',()=>{
    expect(decode(row(entry.features,'1','runtime_agent_catalog'))).not.toHaveProperty('features');
    expect(decode(row(entry.features,'1','agent_catalog','foreign-runtime'))).toBeUndefined();
  });
  it('passes a real owner feature withdrawal through the existing public SDK observer',async()=>{
    const integration=new FixtureIntegration();integration.recipe=new NativeProjection();
    const service=new Service(integration,new IDBFactory(),crypto.randomUUID()), manager=new AgentManager(service),seen:unknown[]=[];
    let sub:{unsubscribe():void}|undefined;
    try{
      await manager.listAgents({}, {runtimeId:'runtime'});
      await integration.sink!.store({scope:testScope,streamId:'features',checkpoint:'1',predecessor:null,phase:{kind:'incremental'},changes:[{op:'upsert',row:row()}]});
      sub=await manager.observeAgents({}, {runtimeId:'runtime'}, {onSnapshot:s=>seen.push(s.data[0]?.features),onError:e=>{throw e;}});
      await vi.waitFor(()=>expect(seen.at(-1)).toMatchObject({approval:true}));
      await integration.sink!.store({scope:testScope,streamId:'features',checkpoint:'2',predecessor:'1',phase:{kind:'incremental'},changes:[{op:'upsert',row:row({approval:false},'2')}]});
      await vi.waitFor(()=>expect(seen.at(-1)).toEqual({approval:false}));
    }finally{sub?.unsubscribe();await service.close();}
  });
});
