import {afterEach,it,expect} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';
import {Client} from './client';

const clients:Client[]=[];
afterEach(async()=>{for(const c of clients.splice(0))await c.close();Client.resetInstance();});

it('public root Client passes an immutable directory policy into the production integration',async()=>{
 const original=globalThis.indexedDB;globalThis.indexedDB=new IDBFactory();
 const policy={reconcileIntervalMs:123456};const client=new Client({authCode:'LOCAL_NOT_SENT'},{directory:policy});clients.push(client);
 policy.reconcileIntervalMs=1;
 try{
  const manager=await client.buildConversationManager({});
  const integration=(manager as unknown as {service:{integration:{directoryConfig:{reconcileIntervalMs:number}}}}).service.integration;
  expect(integration.directoryConfig.reconcileIntervalMs).toBe(123456);
 }finally{globalThis.indexedDB=original;}
});

it('rejects invalid directory intervals without opening a network connection',()=>{
 for(const n of [0,-1,NaN,Infinity,1.5])expect(()=>new Client({authCode:'LOCAL_NOT_SENT'},{directory:{reconcileIntervalMs:n}})).toThrow();
 const client=Client.create({authCode:'LOCAL_NOT_SENT'},{directory:{reconcileIntervalMs:1000}});clients.push(client);
 expect(()=>Client.create({authCode:'LOCAL_NOT_SENT'},{directory:{reconcileIntervalMs:2000}})).toThrow();
});
