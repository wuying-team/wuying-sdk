/** A01 源会话凭据只影响新中继，不进入业务 data 或原语义指纹。 */
import { describe, expect, it } from 'vitest';
import { RelayClient } from './client';
import { InboundRegistry, type InboundDeliveryInput } from './inbound';
import { FakeRelayServer } from './testing/fake-relay-server';
import type { RetryEnvelope, RelayRequestFence } from './types';
import { requestFingerprint } from './canonical';
import { decodeFrame, type DeliveryFrame } from './protocol';

function client(s:FakeRelayServer,userId='human-1') {return new RelayClient({url:'wss://relay.test/relay/v1/ws',peerKind:userId==='human-1'?'human':'desktop',
  credentials:async()=>({token:`token-for-${userId}`,userId}),acceptTimeoutMs:20,
  advanced:{webSocketFactory:s.factory,random:()=>0,timing:{responseAckTimeoutMs:10,responseRetryBackoffMs:1}}});}
async function flush(){for(let i=0;i<20;i++)await Promise.resolve();}
async function waitFor(f:()=>boolean){const end=Date.now()+2000;while(!f()){if(Date.now()>end)throw Error('condition timed out');await new Promise(r=>setTimeout(r,1));}}
function oldEnvelope(id='old'):RetryEnvelope{return {requestId:id,targetUserId:'agi-1',mode:'async',timeoutMs:null,timeoutPolicy:null,persist:false,allowHistoryPull:false,
  issuedAt:1790000000000,dedupEpoch:'epoch-test-1',data:{ok:true}};}
function input(id:string,fence:RelayRequestFence|undefined):InboundDeliveryInput{
 const frame:DeliveryFrame={version:1,type:'delivery',requestId:id,deliveryId:`d-${id}`,senderUserId:'human-1',targetUserId:'agi-1',groupId:'g',acceptedAt:1,
 mode:'async',issuedAt:1,dedupEpoch:'e',data:null,...(fence?{requestFence:fence}:{})};
 return {deliveryId:frame.deliveryId,requestId:id,requesterUserId:'human-1',groupId:'g',mode:'async',timeoutPolicy:null,deadlineAt:null,persist:false,allowHistoryPull:false,
 payloadHash:id,acceptedAt:1,receivedAtMono:1,sourceFrame:frame};
}
function registry(){return new InboundRegistry({concurrency:8,capacity:64,dedupMax:1024,dedupTtlMs:86400000,monotonicNow:()=>1});}

describe('session_seq_v1 source fence',()=>{
 it('assigns monotonic credentials in the same outbound queue and resets only on a new session',async()=>{
  const s=new FakeRelayServer({serverOnce:true,requestFence:true,routeDeliveries:false}),human=client(s),ag=client(s,'agi-1');
  try{await human.connect();await ag.connect();const sid=human.connectionInfo!.sessionId;
   await Promise.all(Array.from({length:40},(_,i)=>human.send({requestId:`send-${i}`,targetUserId:'agi-1',data:{i}})));
   const sent=s.framesOfType('request');expect(sent.map(f=>(f.requestFence as RelayRequestFence).sequence)).toEqual(Array.from({length:40},(_,i)=>i+1));
   expect(sent.every(f=>(f.requestFence as RelayRequestFence).sessionId===sid)).toBe(true);
   expect(sent.every(f=>!Object.hasOwn(f.data as object,'requestFence'))).toBe(true);
   s.connectionFor('human-1')!.drop();await waitFor(()=>human.isConnected&&human.connectionInfo!.sessionId!==sid);
   await human.send({requestId:'new-session',targetUserId:'agi-1',data:null});
   expect(s.framesOfType('request').at(-1)!.requestFence).toEqual({sessionId:human.connectionInfo!.sessionId,sequence:1});
  }finally{await human.close();await ag.close();}
 });
 it('preserves the original credential when an unknown envelope is retried through a new connection',async()=>{
  const s=new FakeRelayServer({serverOnce:true,requestFence:true,routeDeliveries:false,ackOrder:'never'}),first=client(s),next=client(s),ag=client(s,'agi-1');
  try{await first.connect();await ag.connect();const failure=await first.send({requestId:'unknown',targetUserId:'agi-1',data:{ok:true}}).catch(e=>e);
   expect(failure.code).toBe('ACCEPT_TIMEOUT');const envelope=JSON.parse(JSON.stringify(failure.retryEnvelope)) as RetryEnvelope;
   expect(envelope.requestFence).toEqual({sessionId:first.connectionInfo!.sessionId,sequence:1});const frozen=JSON.stringify(envelope);
   await first.close();await next.connect();const retried=next.retry(envelope).catch(()=>undefined);await flush();
   const frames=s.framesOfType('request');expect(frames).toHaveLength(2);expect(frames[1]).toEqual(frames[0]);expect(JSON.stringify(envelope)).toBe(frozen);
   expect((frames[1].requestFence as RelayRequestFence).sessionId).not.toBe(next.connectionInfo!.sessionId);await next.close();await retried;
  }finally{await first.close();await next.close();await ag.close();}
 });
 it('never strips a frozen fence when the current server does not confirm the new protocol',async()=>{
  const s=new FakeRelayServer({serverOnce:true}),c=client(s);
  try{await c.connect();await expect(c.retry({...oldEnvelope(),requestFence:{sessionId:'old-session',sequence:7}})).rejects.toMatchObject({code:'UNSUPPORTED_VERSION'});
   expect(s.framesOfType('request')).toHaveLength(0);
  }finally{await c.close();}
 });
 it('keeps an old envelope unfenced for lookup instead of forging a fresh admission credential',async()=>{
  const s=new FakeRelayServer({serverOnce:true,requestFence:true,routeDeliveries:false}),c=client(s),ag=client(s,'agi-1');
  try{await c.connect();await ag.connect();await c.retry(oldEnvelope());expect(s.framesOfType('request')[0]).not.toHaveProperty('requestFence');
   await c.send({requestId:'fresh',targetUserId:'agi-1',data:null});expect(s.framesOfType('request')[1].requestFence).toEqual({sessionId:c.connectionInfo!.sessionId,sequence:1});
  }finally{await c.close();await ag.close();}
 });
 it.each([{serverOnce:true},{requestFence:true},{}])('requires both confirmed modes before stamping a new request: %j',async options=>{
  const s=new FakeRelayServer({...options,routeDeliveries:false}),c=client(s),ag=client(s,'agi-1');
  try{await c.connect();await ag.connect();await c.send({targetUserId:'agi-1',data:null});expect(s.framesOfType('request')[0]).not.toHaveProperty('requestFence');
  }finally{await c.close();await ag.close();}
 });
 it('retains unfenced legacy deliveries and does not let a full legacy cache block protected sources',()=>{
  const r=registry();r.setServerOnce(true);
  for(let i=0;i<1024;i++){const d=r.begin(input(`legacy-${i}`,undefined));if(d.kind!=='start')throw Error(d.kind);expect(d.record.serverOnce).toBe(false);r.complete(d.record,null);}
  expect(r.size).toBe(1024);expect(r.begin(input('legacy-overflow',undefined)).kind).toBe('overloaded');
  for(let i=0;i<3000;i++){const d=r.begin(input(`guarded-${i}`,{sessionId:'source',sequence:i+1}));if(d.kind!=='start')throw Error(d.kind);expect(d.record.serverOnce).toBe(true);r.complete(d.record,null);}
  expect(r.size).toBe(1024);expect(r.begin(input('legacy-0',undefined)).kind).toBe('duplicate-completed');
 });
 it('does not recycle a fenced delivery on an old once-only receiver session',()=>{
  const r=registry();const d=r.begin(input('old-receiver',{sessionId:'source',sequence:1}));if(d.kind!=='start')throw Error(d.kind);r.complete(d.record,null);expect(r.size).toBe(1);
 });
 it('keeps source metadata outside the semantic fingerprint but detects a changed fence on the same delivery',()=>{
  const f={senderUserId:'human-1',requestId:'r',targetUserId:'agi-1',mode:'async' as const,timeoutMs:null,timeoutPolicy:null,persist:false,allowHistoryPull:false,issuedAt:1,dedupEpoch:'e',data:null};
  const expected=requestFingerprint(f);expect(requestFingerprint({...f,requestFence:{sessionId:'a',sequence:1}} as typeof f)).toBe(expected);
  const r=registry();r.setServerOnce(true);expect(r.begin(input('r',{sessionId:'a',sequence:1})).kind).toBe('start');
  expect(r.begin(input('r',{sessionId:'a',sequence:2})).kind).toBe('conflict');
 });
 it.each([null,{sessionId:'s',sequence:0},{sessionId:'s',sequence:Number.MAX_SAFE_INTEGER+1},{sessionId:'',sequence:1},{sessionId:'s',sequence:1,extra:true}])('rejects malformed wire credentials: %j',requestFence=>{
  expect(()=>decodeFrame(JSON.stringify({version:1,type:'request',requestId:'r',targetUserId:'agi-1',mode:'async',issuedAt:1,dedupEpoch:'e',data:null,requestFence}),{direction:'sdk_to_im'})).toThrow();
 });
});
