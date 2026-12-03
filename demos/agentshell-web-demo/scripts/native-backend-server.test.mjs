import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync,writeFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import {selectedBackend,createNativeBackendServer} from './native-backend-server.mjs';

test('startup uses an explicit closed backend set with no native fallback',()=>{assert.equal(selectedBackend([],{}),'node');assert.equal(selectedBackend(['--sdk=java'],{DEMO_SDK_BACKEND:'go'}),'java');assert.throws(()=>selectedBackend(['--sdk=rust'],{}));assert.throws(()=>selectedBackend(['--sdk=go','--sdk=java'],{}));});
test('loopback byte transport enforces origin and owns a private disposable child store',async()=>{
 const fixture=mkdtempSync(path.join(tmpdir(),'native-transport-fixture-'));const file=path.join(fixture,'child.mjs');
 writeFileSync(file,`import{createInterface}from'node:readline';const lines=createInterface({input:process.stdin});lines.on('line',()=>process.stdout.write(JSON.stringify({type:'ready',directory:process.env.DEMO_DATA_DIR,hasSecret:!!process.env.DEMO_TEST_PRIVATE_SECRET})+'\\n'));`);
 process.env.DEMO_TEST_PRIVATE_SECRET='fixture-not-an-auth-credential';
 const server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');const port=server.address().port,origin=`http://127.0.0.1:${port}`;
 const transport=createNativeBackendServer({port,backend:'go',launch:{command:process.execPath,args:[file],cwd:fixture}});transport.attach(server);server.on('request',(req,res)=>{if(!transport.handle(req,res)){res.writeHead(404);res.end();}});
 let socket,directory;
 try {
  assert.equal((await fetch(origin+'/api/demo/backend')).status,403);
  assert.equal((await fetch(origin+'/api/demo/backend',{headers:{'X-Demo-Request':'backend-v1'}})).status,200);
  assert.equal((await fetch(origin+'/api/demo/backend',{headers:{'X-Demo-Request':'backend-v1',Origin:'http://untrusted.example'}})).status,403);
  const bad=new WebSocket(origin.replace('http','ws')+'/api/native-sdk/ws',{origin:'http://untrusted.example'});bad.on('error',()=>{});const [,res]=await once(bad,'unexpected-response');assert.equal(res.statusCode,403);res.resume();bad.terminate();
  socket=new WebSocket(origin.replace('http','ws')+'/api/native-sdk/ws',{origin});await once(socket,'open');const message=once(socket,'message');socket.send('{}');const [bytes]=await message;const ready=JSON.parse(bytes);directory=ready.directory;assert.equal(ready.hasSecret,false);assert.ok(existsSync(directory));assert.ok(path.basename(directory).startsWith('agentshell-go-'));socket.close();await once(socket,'close');
  const deadline=Date.now()+3000;while(existsSync(directory)&&Date.now()<deadline)await new Promise(r=>setTimeout(r,20));assert.equal(existsSync(directory),false);
 }finally{socket?.terminate();transport.close();await new Promise(r=>server.close(r));delete process.env.DEMO_TEST_PRIVATE_SECRET;rmSync(fixture,{recursive:true,force:true});}
});
