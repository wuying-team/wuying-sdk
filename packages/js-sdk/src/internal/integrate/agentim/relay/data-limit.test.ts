import {describe,it,expect} from 'vitest';
import {RelayClient,assertSerializableData} from './client';
import {RELAY_DEFAULTS,decodeFrame} from './protocol';
import {FakeRelayServer} from './testing/fake-relay-server';

describe('relay data budgets',()=>{
 it.each([397969,1024*1024,10*1024*1024])('accepts %i canonical bytes',size=>{
  expect(()=>assertSerializableData('a'.repeat(size-2))).not.toThrow();
 });
 it('rejects one byte over the hard limit',()=>{
  expect(()=>assertSerializableData('a'.repeat(RELAY_DEFAULTS.dataBytes-1))).toThrowError(expect.objectContaining({code:'DATA_TOO_LARGE'}));
 });
 it.each([0,-1,1.5,NaN,Infinity,RELAY_DEFAULTS.dataBytes+1])('rejects invalid configured limit %s',maxDataBytes=>{
  expect(()=>new RelayClient({url:'wss://relay.test/relay/v1/ws',peerKind:'human',credentials:async()=>({token:'test'}),maxDataBytes})).toThrowError(expect.objectContaining({code:'INVALID_ARGUMENT'}));
 });
 it('honors local and persisted caps before any request is sent',async()=>{
  const server=new FakeRelayServer();
  const client=new RelayClient({url:'wss://relay.test/relay/v1/ws',peerKind:'human',credentials:async()=>({userId:'human-1',token:'test'}),maxDataBytes:1024,advanced:{webSocketFactory:server.factory}});
  try {await client.connect();await expect(client.send({targetUserId:'agi-1',data:'a'.repeat(1023)})).rejects.toMatchObject({code:'DATA_TOO_LARGE'});expect(server.framesOfType('request')).toHaveLength(0);}
  finally {await client.close();}
 });
 it('keeps old welcome values decodable',()=>{
  expect(()=>decodeFrame(JSON.stringify({version:1,type:'welcome',frameId:'f',sessionId:'s',userId:'u',serverTime:1,dedupEpoch:'e',limits:{dataBytes:131072,frameBytes:262144,maxSyncTimeoutMs:120000},data:null}),{direction:'im_to_sdk'})).not.toThrow();
 });
 it('reports oversized handler results as DATA_TOO_LARGE without hanging the sender',async()=>{
  const server=new FakeRelayServer();
  const human=new RelayClient({url:'wss://relay.test/relay/v1/ws',peerKind:'human',credentials:async()=>({userId:'human-1',token:'test'}),advanced:{webSocketFactory:server.factory}});
  const desktop=new RelayClient({url:'wss://relay.test/relay/v1/ws',peerKind:'desktop',maxDataBytes:1024,credentials:async()=>({userId:'agi-1',token:'test'}),advanced:{webSocketFactory:server.factory}});
  desktop.onRequest(()=> 'a'.repeat(1023));
  try {await Promise.all([human.connect(),desktop.connect()]);await expect(human.request({targetUserId:'agi-1',data:null})).rejects.toMatchObject({code:'DATA_TOO_LARGE'});}
  finally {await Promise.all([human.close(),desktop.close()]);}
 });
 it('enforces the 1 MiB persist request cap before enqueue',async()=>{
  const server=new FakeRelayServer();
  const client=new RelayClient({url:'wss://relay.test/relay/v1/ws',peerKind:'human',credentials:async()=>({userId:'human-1',token:'test'}),advanced:{webSocketFactory:server.factory}});
  try {await client.connect();await expect(client.send({targetUserId:'agi-1',persist:true,data:'a'.repeat(1024*1024-1)})).rejects.toMatchObject({code:'DATA_TOO_LARGE'});expect(server.framesOfType('request')).toHaveLength(0);}
  finally {await client.close();}
 });
});
