// Node owns only local child/proxy lifecycle. It never interprets SDK business payloads.
import http from 'node:http';
import {spawn, execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomBytes} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
const exec = promisify(execFile);
const sdk = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../go-sdk');
export function attachGoBridge(server,{origin,enabled=false,cloudEndpoint='',goBinary='go'}={}) {
  let task, child, closed=false;
  const sockets=new Set();
  const clients=new Set();
  const controller=new AbortController();
  async function start() {
    if(closed)throw Error('closed');
    if(task)return task;
    task=(async()=>{
      const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'wuying-go-demo-'));
      try {
        const binary=path.join(temporary,'demo-bridge');
        await exec(goBinary,['build','-o',binary,'./examples/demo-bridge'],{cwd:sdk,timeout:120000,maxBuffer:1024*1024,signal:controller.signal});
        if(closed)throw Error('closed');
        const token=randomBytes(32).toString('hex');
        child=spawn(binary,['-origin',origin,'-manifest',path.join(sdk,'mobile/api.json'),'-data-dir',path.join(temporary,'data'),...(cloudEndpoint?['-cloud-endpoint',cloudEndpoint]:[])],{cwd:sdk,env:{...process.env,WUYING_DEMO_BRIDGE_TOKEN:token},stdio:['ignore','pipe','ignore']});
        const processRef=child;
        processRef.once('exit',()=>{void fs.rm(temporary,{recursive:true,force:true});if(child===processRef){child=undefined;task=undefined}});
        return await new Promise((resolve,reject)=>{
          let buffer='';const timer=setTimeout(()=>{processRef.kill();reject(Error('startup'))},15000);
          const fail=()=>{clearTimeout(timer);reject(Error('startup'))};processRef.once('error',fail);processRef.once('exit',fail);
          processRef.stdout.on('data',data=>{
            buffer+=data.toString();if(buffer.length>4096){processRef.kill();fail();return}
            if(!buffer.includes('\n'))return;
            try{const ready=JSON.parse(buffer.split('\n')[0]);const url=new URL(ready.url);
              if(ready.protocol!=='wuying-demo-go-v1'||url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port)throw Error('protocol');
              clearTimeout(timer);resolve({url,token});
            }catch{processRef.kill();fail()}
          });
        });
      }catch{await fs.rm(temporary,{recursive:true,force:true});throw Error('Go bridge unavailable')}
    })();
    try{return await task}catch{task=undefined;console.error('Go SDK test bridge startup failed; check Go installation and examples/demo-bridge build.');throw Error('Go bridge unavailable')}
  }
  server.on('upgrade',async(req,socket,head)=>{
    socket.on('error',()=>socket.destroy());
    const reject=status=>socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    if(!enabled||req.url!=='/examples/multi-agent-workflow-v3/api/go/ws'){reject('404 Not Found');return}
    const expectedHost=new URL(origin).host;
    if(req.headers.host!==expectedHost||req.headers.origin!==origin||req.headers['sec-fetch-site']==='cross-site'){reject('403 Forbidden');return}
    if(clients.size>=4){reject('503 Service Unavailable');return}
    clients.add(socket);sockets.add(socket);socket.once('close',()=>{clients.delete(socket);sockets.delete(socket)});
    try {
      const target=await start();if(socket.destroyed)return;
      const upstream=http.request({hostname:target.url.hostname,port:target.url.port,path:'/ws',headers:{Host:target.url.host,Origin:origin,Authorization:'Bearer '+target.token,Connection:'Upgrade',Upgrade:'websocket','Sec-WebSocket-Key':req.headers['sec-websocket-key'],'Sec-WebSocket-Version':'13'}});
      upstream.setTimeout(15000,()=>upstream.destroy());
      socket.once('close',()=>upstream.destroy());
      upstream.once('error',()=>{if(!socket.destroyed)reject('502 Bad Gateway')});
      upstream.once('response',response=>{response.resume();reject('502 Bad Gateway')});
      upstream.once('upgrade',(response,peer,initial)=>{
        upstream.setTimeout(0);sockets.add(peer);peer.once('close',()=>sockets.delete(peer));
        socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+response.headers['sec-websocket-accept']+'\r\n\r\n');
        if(initial.length)socket.write(initial);if(head.length)peer.write(head);
        socket.pipe(peer);peer.pipe(socket);
        socket.on('error',()=>peer.destroy());peer.on('error',()=>socket.destroy());socket.on('close',()=>peer.destroy());peer.on('close',()=>socket.destroy());
      });upstream.end();
    }catch{if(!socket.destroyed)reject('502 Bad Gateway')}
  });
  const close=()=>{if(closed)return;closed=true;controller.abort();for(const socket of sockets)socket.destroy();child?.kill('SIGTERM')};
  server.once('close',close);
  return {close};
}
