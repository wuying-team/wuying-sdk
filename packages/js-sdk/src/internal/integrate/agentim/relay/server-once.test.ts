/** 新中继一次投递协商与完成记录回收；不涉及消息同步链路。 */
import { describe, expect, it } from 'vitest';
import { RelayClient } from './client';
import { InboundRegistry, type InboundDeliveryInput } from './inbound';
import { encodeClientFrame, responseFrame, type DeliveryFrame } from './protocol';
import { FakeRelayServer } from './testing/fake-relay-server';

function frame(id: string, mode: 'sync' | 'async' = 'sync'): DeliveryFrame {
  return {version:1,type:'delivery',requestId:id,senderUserId:'human-1',targetUserId:'agi-1',
    groupId:'rlg_once',deliveryId:`delivery-${id}`,acceptedAt:1790000000000,mode,
    requestFence:{sessionId:'source-session',sequence:Number(id.match(/\d+$/)?.[0]??0)+1},
    issuedAt:1790000000000,dedupEpoch:'epoch-test-1',persist:false,allowHistoryPull:false,
    ...(mode === 'sync' ? {timeoutMs:30000,timeoutPolicy:'continue' as const,deadlineAt:1790000030000} : {}),data:{ok:true}};
}
function input(id: string): InboundDeliveryInput {
  const f = frame(id);
  return {deliveryId:f.deliveryId,requestId:id,requesterUserId:f.senderUserId,groupId:f.groupId,
    mode:f.mode,timeoutPolicy:null,deadlineAt:null,persist:false,allowHistoryPull:false,
    payloadHash:id,acceptedAt:f.acceptedAt,receivedAtMono:1,sourceFrame:f};
}
function registry() { return new InboundRegistry({concurrency:8,capacity:64,dedupMax:1024,dedupTtlMs:86400000,monotonicNow:()=>1}); }
async function flush() { for (let i=0;i<20;i++) await Promise.resolve(); }
async function waitFor(check:()=>boolean, ms=2000) {
  const end=Date.now()+ms; while (!check()) { if(Date.now()>end) throw Error('condition timed out'); await new Promise(r=>setTimeout(r,1)); }
}
function client(server:FakeRelayServer, userId='agi-1') {
  return new RelayClient({url:'wss://relay.test/relay/v1/ws',peerKind:userId==='agi-1'?'desktop':'human',
    credentials:async()=>({token:`token-for-${userId}`,userId}),
    advanced:{webSocketFactory:server.factory,random:()=>0,timing:{responseAckTimeoutMs:15,responseRetryBackoffMs:1}}});
}

describe('server_once_v1 receiver retention',()=>{
  it('accepts 100000 completed deliveries without cumulative refusal or retained body',()=>{
    const r=registry();r.setServerOnce(true);let executed=0;
    for(let i=0;i<100000;i++){
      const item=input(`request-${i}`),d=r.begin(item);
      if(d.kind!=='start') throw Error(`delivery ${i}: ${d.kind}`);
      if(i%1000===0) expect(r.begin(item).kind).toBe('duplicate-running');
      executed++;r.complete(d.record,null);
      if(r.size!==0||r.runningCount!==0) throw Error('completed body remains in hot registry');
    }
    expect(executed).toBe(100000);
  });
  it('preserves legacy 1024 protection when once mode was not negotiated',()=>{
    const r=registry();for(let i=0;i<1024;i++){const d=r.begin(input(String(i)));if(d.kind!=='start')throw Error(d.kind);r.complete(d.record,null);}
    expect(r.begin(input('1025')).kind).toBe('overloaded');
    r.setServerOnce(true);const next=r.begin(input('new-mode'));expect(next.kind).toBe('start');
    if(next.kind==='start')r.complete(next.record,null);
    expect(r.size).toBe(1024); // 原legacy记录不因新会话协商被冒然清除。
  });
  it('keeps actual in-flight capacity and immutable-content conflict checks',()=>{
    const r=new InboundRegistry({concurrency:1,capacity:2,dedupMax:1,dedupTtlMs:86400000,monotonicNow:()=>1});r.setServerOnce(true);
    expect(r.begin(input('a')).kind).toBe('start');expect(r.begin(input('b')).kind).toBe('queued');
    expect(r.begin({...input('a'),payloadHash:'changed'}).kind).toBe('conflict');
    expect(r.begin(input('c')).kind).toBe('overloaded');
  });
  it('negotiates mode and recycles 100000 completed responses after real client ACK processing',async()=>{
    const s=new FakeRelayServer({serverOnce:true,requestFence:true}),c=client(s);let calls=0;c.onRequest(()=>++calls);
    try{await c.connect();expect(s.framesOfType('hello')[0].deliveryDedupMode).toBe('server_once_v1');
      const con=s.connectionFor('agi-1')!;
      for(let i=0;i<100000;i++){s.push(con,{...frame(String(i))});await flush();}
      await waitFor(()=>s.releases.length===100000);expect(calls).toBe(100000);
      expect((c as unknown as {inbound:InboundRegistry}).inbound.size).toBe(0);
    }finally{await c.close();}
  },30_000);
  it('retries the handshake once without the field only when an old server explicitly rejects it',async()=>{
    const s=new FakeRelayServer({rejectServerOnceHello:true}),c=client(s);
    try{await c.connect();const hello=s.framesOfType('hello');expect(hello).toHaveLength(2);
      expect(hello[0].deliveryDedupMode).toBe('server_once_v1');expect(hello[1]).not.toHaveProperty('deliveryDedupMode');
      expect(hello[1]).not.toHaveProperty('requestFenceMode');
      const r=(c as unknown as {inbound:InboundRegistry}).inbound;
      for(let i=0;i<1024;i++){const d=r.begin(input(String(i)));if(d.kind!=='start')throw Error(d.kind);r.complete(d.record,null);}
      expect(r.begin(input('1025')).kind).toBe('overloaded');
    }finally{await c.close();}
  });
  it.each([
    ['envelope-unknown-field: deliveryDedupMode','omit'],
    ['frame-field-unknown: deliveryDedupMode','match'],
    ['unknown field deliveryDedupMode','omit'],
    ['envelope-unknown-field: requestFenceMode','omit'],
  ] as const)('accepts only explicit old-server unknown-field rejection: %s (%s)',async(message,frameId)=>{
    const s=new FakeRelayServer({serverOnceHelloRejection:{message,frameId}}),c=client(s);
    try{await c.connect();const hello=s.framesOfType('hello');expect(hello).toHaveLength(2);
      expect(hello[0].deliveryDedupMode).toBe('server_once_v1');expect(hello[1]).not.toHaveProperty('deliveryDedupMode');
      expect(hello[1]).not.toHaveProperty('requestFenceMode');
    }finally{await c.close();}
  });
  it.each([
    ['frame-field-type: deliveryDedupMode','match','PROTOCOL_ERROR'],
    ['unsupported deliveryDedupMode','match','PROTOCOL_ERROR'],
    ['frame-field-type: requestFenceMode','match','PROTOCOL_ERROR'],
    ['unsupported requestFenceMode','match','PROTOCOL_ERROR'],
    ['envelope-unknown-field: deliveryDedupMode','wrong','PROTOCOL_ERROR'],
    ['envelope-unknown-field: anotherField','match','PROTOCOL_ERROR'],
    ['envelope-unknown-field: deliveryDedupMode','match','CONNECTION_LOST'],
    ['frame-unknown-field: deliveryDedupMode','match','PROTOCOL_ERROR'],
  ] as const)('does not downgrade for non-evidence error: %s (%s/%s)',async(message,frameId,code)=>{
    const s=new FakeRelayServer({serverOnceHelloRejection:{message,frameId,code}}),c=client(s);
    const connect=c.connect().catch(()=>undefined);
    try{await new Promise(r=>setTimeout(r,20));const hello=s.framesOfType('hello');expect(hello).toHaveLength(1);
      expect(hello[0].deliveryDedupMode).toBe('server_once_v1');
    }finally{await c.close();await connect;}
  });
  it('does not downgrade when the welcome mode is malformed',async()=>{
    const s=new FakeRelayServer({invalidWelcomeDeliveryDedupMode:null}),c=client(s);
    const connect=c.connect().catch(()=>undefined);
    try{await new Promise(r=>setTimeout(r,20));expect(s.framesOfType('hello')).toHaveLength(1);
      expect(s.framesOfType('hello')[0].deliveryDedupMode).toBe('server_once_v1');
    }finally{await c.close();await connect;}
  });
  it('keeps one execution while ACK is lost and reclaims only after bounded retries',async()=>{
    const s=new FakeRelayServer({serverOnce:true,requestFence:true}),c=client(s);s.dropResponseAcks=true;let calls=0;c.onRequest(()=>++calls);
    try{await c.connect();const con=s.connectionFor('agi-1')!,f=frame('lost');s.push(con,{...f});await flush();s.push(con,{...f});await flush();
      expect(calls).toBe(1);expect((c as unknown as {inbound:InboundRegistry}).inbound.size).toBe(1);
      await waitFor(()=>s.releases.length===1);expect(s.targetResponses.length).toBe(3);expect(calls).toBe(1);
      expect((c as unknown as {inbound:InboundRegistry}).inbound.size).toBe(0);
    }finally{await c.close();}
  });
  it('releases a sync record only for an ACK matching its request and current generation',async()=>{
    const s=new FakeRelayServer({serverOnce:true,requestFence:true}),c=client(s);s.dropResponseAcks=true;c.onRequest(()=>1);
    try{await c.connect();const con=s.connectionFor('agi-1')!,f=frame('ack-match');s.push(con,{...f});await flush();
      s.push(con,{version:1,type:'response_ack',deliveryId:f.deliveryId,requestId:'another-request',status:'recorded',data:null});await flush();
      expect((c as unknown as {inbound:InboundRegistry}).inbound.size).toBe(1);expect(s.releases).toHaveLength(0);
      s.push(con,{version:1,type:'response_ack',deliveryId:f.deliveryId,requestId:f.requestId,status:'recorded',data:null});await flush();
      expect((c as unknown as {inbound:InboundRegistry}).inbound.size).toBe(0);expect(s.releases).toHaveLength(1);
    }finally{await c.close();}
  });
  it('does not move an old handler response or credit into a reconnected session',async()=>{
    const s=new FakeRelayServer({serverOnce:true,requestFence:true}),c=client(s);let finish:(value:number)=>void=()=>{};
    c.onRequest(()=>new Promise<number>(resolve=>{finish=resolve;}));
    try{await c.connect();const old=s.connectionFor('agi-1')!;s.push(old,{...frame('old')});await flush();old.drop();
      await waitFor(()=>c.isConnected&&c.connectionInfo?.sessionId!==old.sessionId);const fresh=s.connectionFor('agi-1')!;
      finish(1);await flush();expect(fresh.framesOfType('response')).toHaveLength(0);expect(fresh.framesOfType('delivery_release')).toHaveLength(0);
      expect((c as unknown as {inbound:InboundRegistry}).inbound.size).toBe(0);
    }finally{await c.close();}
  });
  it('omits absent optional error strings without changing the cached response object',()=>{
    const f=responseFrame({requestId:'r',deliveryId:'d',groupId:'g',senderUserId:'agi-1',status:'failed',persisted:false,data:null,
      error:{code:'BUSY',message:'busy',remoteCode:null,acceptance:'accepted',execution:'unknown',data:null}});
    const wire=JSON.parse(encodeClientFrame(f));expect(wire.error).not.toHaveProperty('remoteCode');expect(f.error?.remoteCode).toBeNull();
  });
});
