import {afterEach,describe,expect,it} from 'vitest';
import {RelayClient} from './client';
import {FakeRelayServer} from './testing/fake-relay-server';
const clients:RelayClient[]=[];
afterEach(async()=>{await Promise.all(clients.splice(0).map(c=>c.close()));});
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
describe('接收执行槽与回包确认分离',()=>{
 it('已结束的业务回调不占执行槽，response_ack 未到仍保留64个总在途上限',async()=>{
  const server=new FakeRelayServer({serverOnce:true,requestFence:true,serverTime:Date.now()});server.dropResponseAcks=true;
  const make=(id:string)=>{const c=new RelayClient({url:'wss://relay.test/relay/v1/ws',peerKind:id==='source'?'human':'desktop',credentials:async()=>({userId:id,token:'test',platformId:5}),advanced:{webSocketFactory:server.factory}});clients.push(c);return c;};
  const source=make('source'),target=make('target');let handled=0;target.onRequest(req=>{handled++;return req.data;});
  await source.connect();await target.connect();
  const calls=[];
  for(let i=0;i<16;i++){const p=source.request({requestId:`ack-held-${i}`,targetUserId:'target',data:i});void p.catch(()=>undefined);calls.push(p);}
  await sleep(100);
  expect(handled).toBe(16);
  await Promise.all(calls);
  const registry=(target as unknown as {inbound:{runningCount:number;queuedCount:number;size:number}}).inbound;
  expect(registry.runningCount).toBe(0);expect(registry.queuedCount).toBe(0);expect(registry.size).toBe(16);
  const more=[];
  for(let i=16;i<64;i++){const p=source.request({requestId:`ack-held-${i}`,targetUserId:'target',data:i});void p.catch(()=>undefined);more.push(p);}
  await Promise.all(more);expect(handled).toBe(64);expect(registry.size).toBe(64);
  await expect(source.request({requestId:'ack-full',targetUserId:'target',data:null})).rejects.toMatchObject({code:'BUSY'});
  expect(handled).toBe(64);expect(registry.size).toBe(64);
 });
});
