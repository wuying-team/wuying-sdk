import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import type {Socket} from 'node:net';
import {expect,it} from 'vitest';
import {RelayClient} from './client';

/** Minimal real loopback RFC6455 peer. It gates only the second authenticated welcome. */
class WelcomeServer {
 readonly sockets:Socket[]=[];
 readonly hellos:{socket:Socket;frame:Record<string,any>;sessionId:string}[]=[];
 private readonly server=createServer();
 private releaseSecond:(()=>void)|undefined;
 constructor(){
  this.server.on('upgrade',(request,socket)=>{
   const peer=socket as Socket;this.sockets.push(peer);peer.on('error',()=>{});
   const accept=createHash('sha1').update(String(request.headers['sec-websocket-key'])+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
   peer.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n');
   let buffer=Buffer.alloc(0);
   peer.on('data',chunk=>{
    buffer=Buffer.concat([buffer,typeof chunk==='string'?Buffer.from(chunk):chunk]);
    while(buffer.length>=2){
     const opcode=buffer[0]&15,masked=!!(buffer[1]&128);let length=buffer[1]&127,offset=2;
     if(length===126){if(buffer.length<4)return;length=buffer.readUInt16BE(2);offset=4;}
     else if(length===127){if(buffer.length<10)return;const size=buffer.readBigUInt64BE(2);if(size>262144n){peer.destroy();return;}length=Number(size);offset=10;}
     const end=offset+(masked?4:0)+length;if(buffer.length<end)return;
     const mask=masked?buffer.subarray(offset,offset+4):undefined;offset+=masked?4:0;
     const payload=Buffer.from(buffer.subarray(offset,end));if(mask)for(let n=0;n<payload.length;n++)payload[n]^=mask[n%4];buffer=buffer.subarray(end);
     if(opcode===8){this.frame(peer,payload,8);peer.end();return;}
     if(opcode===9){this.frame(peer,payload,10);continue;}
     if(opcode!==1)continue;
     const value=JSON.parse(payload.toString('utf8')) as Record<string,any>;
     if(value.type==='hello'){
      const sessionId='loopback-session-'+(this.hellos.length+1);this.hellos.push({socket:peer,frame:value,sessionId});
      const welcome=()=>this.json(peer,{version:1,type:'welcome',frameId:value.frameId,sessionId,userId:value.auth.userId,serverTime:Date.now(),dedupEpoch:'loopback-epoch',limits:{dataBytes:131072,frameBytes:262144,maxSyncTimeoutMs:120000},data:null});
      if(this.hellos.length===2)this.releaseSecond=welcome;else welcome();
     }else if(value.type==='ping')this.json(peer,{version:1,type:'pong',frameId:value.frameId,data:null});
    }
   });
  });
 }
 private frame(socket:Socket,payload:Buffer,opcode=1){
  if(socket.destroyed)return;const header=Buffer.alloc(payload.length<126?2:4);header[0]=128|opcode;
  if(payload.length<126)header[1]=payload.length;else{header[1]=126;header.writeUInt16BE(payload.length,2);}socket.write(Buffer.concat([header,payload]));
 }
 private json(socket:Socket,value:unknown){this.frame(socket,Buffer.from(JSON.stringify(value)));}
 async listen(){await new Promise<void>(resolve=>this.server.listen(0,'127.0.0.1',resolve));const address=this.server.address();if(!address||typeof address==='string')throw Error('Missing loopback port');return 'ws://127.0.0.1:'+address.port+'/relay/v1/ws';}
 release(){if(!this.releaseSecond)throw Error('Second hello not observed');this.releaseSecond();}
 async close(){for(const socket of this.sockets)socket.destroy();await new Promise<void>(resolve=>this.server.close(()=>resolve()));}
}
async function waitFor(predicate:()=>boolean){const deadline=Date.now()+3000;while(!predicate()){if(Date.now()>deadline)throw Error('Loopback readiness observation timed out');await new Promise(resolve=>setTimeout(resolve,5));}}

it('real socket loss: concurrent connect waits for the new welcome and creates only one replacement socket',async()=>{
 const server=new WelcomeServer();let client:RelayClient|undefined;
 try{
  const url=await server.listen();client=new RelayClient({url,allowInsecureLoopback:true,peerKind:'human',clientInstanceId:'loopback-client',credentials:async()=>({userId:'human-1',platformId:5,token:'local-test-token'}),advanced:{random:()=>0,timing:{initialBackoffMs:20,maxBackoffMs:20,helloWaitMs:5000}}});
  await client.connect();expect(client.connectionInfo?.sessionId).toBe('loopback-session-1');server.sockets[0].destroy();
  await waitFor(()=>!client!.isConnected);let resolved=false;const first=client.connect(),second=client.connect();expect(first).toBe(second);void first.then(()=>{resolved=true;},()=>{});
  await waitFor(()=>server.hellos.length===2);await new Promise(resolve=>setTimeout(resolve,30));expect(resolved).toBe(false);expect(client.connectionInfo).toBeNull();expect(server.sockets).toHaveLength(2);
  server.release();await first;expect(client.isConnected).toBe(true);expect(client.connectionInfo).toMatchObject({sessionId:'loopback-session-2',userId:'human-1'});expect(server.sockets).toHaveLength(2);
 }finally{await client?.close();await server.close();}
},10000);
