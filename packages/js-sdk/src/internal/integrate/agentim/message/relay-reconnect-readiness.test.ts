import {expect,it} from 'vitest';
import {FakeAgmsgServer} from './testing/fake-agmsg-server';
import {makeHarness,waitFor} from './testing/test-harness';

it('same message Client read waits for the current relay welcome without replacing its group link',async()=>{
 const server=new FakeAgmsgServer({presenceOwners:{'agi-1':'u1'},presenceStates:{'agi-1':'online'}});
 const {client}=makeHarness(server,undefined,{timing:{helloWaitMs:2000}});
 try{
  await client.connect();await waitFor(()=>client.linkState('control_relay')==='ready');
  expect((await client.getDevicePresence('agi-1')).state).toBe('online');
  const old=server.latestControl,oldGroup=server.connections.find(x=>x.dialect==='agmsg')!,instance=client.clientInstanceId;
  server.options.failControlRelay=true;old.drop();await waitFor(()=>client.linkState('control_relay')!=='ready');
  let settled=0;const one=client.getDevicePresence('agi-1'),two=client.getDevicePresence('agi-1');
  void one.then(()=>settled++,()=>settled++);void two.then(()=>settled++,()=>settled++);
  await waitFor(()=>server.connections.some(x=>x.dialect==='relay'&&!x.closed&&x.id!==old.id&&x.framesOfType('hello').length===1));
  const next=server.latestControl;await new Promise(resolve=>setTimeout(resolve,20));expect(settled).toBe(0);
  expect(server.connections.filter(x=>x.dialect==='relay')).toHaveLength(2);expect(oldGroup.closed).toBe(false);expect(client.linkState('group_message')).toBe('ready');
  const hello=next.framesOfType<Record<string,any>>('hello')[0];expect(hello.clientInstanceId).toBe(instance);
  server.options.failControlRelay=false;
  next.send({version:1,type:'welcome',frameId:hello.frameId,sessionId:next.sessionId,userId:next.userId,serverTime:server.options.serverTimeMs??1790000000000,dedupEpoch:'epoch-test-1',limits:{dataBytes:131072,frameBytes:262144,maxSyncTimeoutMs:120000},data:null});
  const result=await Promise.all([one,two]);expect(result.every(x=>x.userId==='agi-1'&&x.state==='online')).toBe(true);expect(client.clientInstanceId).toBe(instance);expect(server.connections.filter(x=>x.dialect==='relay')).toHaveLength(2);expect(server.connections.filter(x=>x.dialect==='agmsg')).toHaveLength(1);
 }finally{await client.close();}
});
