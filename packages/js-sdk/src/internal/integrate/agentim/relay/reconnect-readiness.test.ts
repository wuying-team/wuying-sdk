import {afterEach,expect,it,vi} from 'vitest';
import {RelayClient} from './client';
import {FakeRelayServer} from './testing/fake-relay-server';

const clients:RelayClient[]=[];
afterEach(async()=>{for(const client of clients.splice(0))await client.close();vi.useRealTimers();});
function make(server:FakeRelayServer,userId='human-1'){
 const client=new RelayClient({url:'wss://relay.test/relay/v1/ws',peerKind:userId==='human-1'?'human':'desktop',clientInstanceId:'client-'+userId,
  credentials:async()=>({userId,platformId:5,token:'token-for-'+userId}),
  advanced:{webSocketFactory:server.factory,random:()=>0,timing:{initialBackoffMs:20,maxBackoffMs:20,heartbeatMs:60000,helloWaitMs:5000}}});
 clients.push(client);return client;
}
async function flush(){for(let i=0;i<12;i++)await Promise.resolve();}
async function connected(server:FakeRelayServer,userId='human-1'){
 const client=make(server,userId),ready=client.connect();await vi.advanceTimersByTimeAsync(1);await ready;return client;
}

it('connect during a real socket drop waits for the new validated welcome on the existing transport',async()=>{
 vi.useFakeTimers();const server=new FakeRelayServer(),client=await connected(server),old=client.connectionInfo!;
 server.options.frameDelayMs=1000;server.connectionFor('human-1')!.drop();await flush();expect(client.connectionInfo).toBeNull();
 let settled=false;const next=client.connect().then(()=>{settled=true;});await flush();expect(settled).toBe(false);
 await vi.advanceTimersByTimeAsync(10);expect(server.connections).toHaveLength(2);expect(settled).toBe(false);
 await vi.advanceTimersByTimeAsync(1000);await next;expect(client.isConnected).toBe(true);expect(client.connectionInfo?.userId).toBe(old.userId);expect(client.connectionInfo?.sessionId).not.toBe(old.sessionId);expect(server.connections).toHaveLength(2);
});
it('concurrent reconnect callers share readiness; abort ends only its caller and creates no second transport',async()=>{
 vi.useFakeTimers();const server=new FakeRelayServer(),client=await connected(server);server.options.frameDelayMs=1000;server.latest.drop();await flush();
 const controller=new AbortController(),one=client.connect({signal:controller.signal}),two=client.connect(),three=client.connect();void one.catch(()=>{});
 expect(two).toBe(three);let ready=false;void two.then(()=>{ready=true;});controller.abort();await expect(one).rejects.toMatchObject({code:'CANCELLED'});await flush();expect(ready).toBe(false);
 await vi.advanceTimersByTimeAsync(1010);await two;expect(ready).toBe(true);expect(server.connections).toHaveLength(2);
});
it('close rejects reconnect waiters and permanently stops reconnect',async()=>{
 vi.useFakeTimers();const server=new FakeRelayServer(),client=await connected(server);server.options.frameDelayMs=1000;server.latest.drop();await flush();
 const pending=client.connect();void pending.catch(()=>{});await vi.advanceTimersByTimeAsync(10);const count=server.connections.length;
 await client.close();await expect(pending).rejects.toMatchObject({code:'CLIENT_CLOSED'});
 // This fake endpoint does not update its server-side closed flag on a client close.
 server.latest.close();await vi.advanceTimersByTimeAsync(10000);expect(client.connectionInfo).toBeNull();expect(client.isConnected).toBe(false);expect(server.connections).toHaveLength(count);await expect(client.connect()).rejects.toMatchObject({code:'CLIENT_CLOSED'});
});
it('each later disconnection gets a fresh readiness wait rather than an earlier successful generation',async()=>{
 vi.useFakeTimers();const server=new FakeRelayServer(),client=await connected(server);server.options.frameDelayMs=100;
 for(let round=0;round<2;round++){
  const old=client.connectionInfo!.sessionId;server.connectionFor('human-1')!.drop();await flush();let resolved=false;
  const pending=client.connect().then(()=>{resolved=true;});await flush();expect(resolved).toBe(false);await vi.advanceTimersByTimeAsync(110);await pending;expect(client.connectionInfo?.sessionId).not.toBe(old);
 }
 expect(server.connections).toHaveLength(3);
});
it('a different identity welcome never satisfies the pending reconnect readiness gate',async()=>{
 vi.useFakeTimers();const server=new FakeRelayServer(),client=await connected(server),errors:{code:string;message:string}[]=[];client.onError(e=>errors.push({code:e.code,message:e.message}));
 server.options.frameDelayMs=1000;server.latest.drop();await flush();let ready=false;const pending=client.connect().then(()=>{ready=true;});void pending.catch(()=>{});await vi.advanceTimersByTimeAsync(10);
 server.latest.send({version:1,type:'welcome',frameId:server.latest.framesOfType<any>('hello')[0].frameId,sessionId:'foreign-session',userId:'other-user',serverTime:server.options.serverTime,dedupEpoch:'epoch-test-1',limits:{dataBytes:131072,frameBytes:262144,maxSyncTimeoutMs:120000},data:null});
 await flush();expect(ready).toBe(false);expect(client.connectionInfo).toBeNull();expect(errors).toContainEqual({code:'PROTOCOL_ERROR',message:'welcome userId does not match the authenticated credential'});await client.close();await expect(pending).rejects.toMatchObject({code:'CLIENT_CLOSED'});
});
it('reconnect readiness and original-key query never replay a previously dispatched write',async()=>{
 vi.useFakeTimers();const server=new FakeRelayServer({routeDeliveries:false}),client=await connected(server);await connected(server,'agi-1');
 const original=client.request({requestId:'original-write',targetUserId:'agi-1',data:{kind:'controlled-write'},timeoutMs:1000});void original.catch(()=>{});await vi.advanceTimersByTimeAsync(1);expect(server.framesOfType('request')).toHaveLength(1);
 server.options.frameDelayMs=100;server.connectionFor('human-1')!.drop();await flush();const ready=client.connect();await vi.advanceTimersByTimeAsync(110);await ready;
 await vi.advanceTimersByTimeAsync(1100);await expect(original).rejects.toMatchObject({code:'RESPONSE_TIMEOUT',acceptance:'accepted',execution:'unknown'});
 const query=client.getRequest('original-write');await vi.advanceTimersByTimeAsync(110);expect((await query).requestId).toBe('original-write');expect(server.framesOfType('request')).toHaveLength(1);expect(server.framesOfType('request_get')).toHaveLength(1);
});
