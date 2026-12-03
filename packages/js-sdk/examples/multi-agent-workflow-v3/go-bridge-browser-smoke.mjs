// Optional real-Chrome smoke. Synthetic credentials and a local cloud fixture only.
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {createDemoServer} from './server.mjs';
if(typeof WebSocket!=='function')throw Error('This optional browser smoke requires Node 22+');
const executable=process.env.WUYING_DEMO_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
await fs.access(executable);
const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'wuying-go-browser-'));
let demo,chrome,socket,chromeStopped;let cloudRequests=0;
const cloud=http.createServer(async(req,res)=>{
 let raw='';for await(const chunk of req)raw+=chunk;
 const parameters=new URLSearchParams(raw);cloudRequests++;
 assert.equal(parameters.get('Action'),'AnonymousDescribeCreditPackageAgents');
 assert.equal(parameters.get('FillAgent'),'true');assert.equal(parameters.get('LoginToken'),'fixture-token');
 res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({Agents:[{AgentId:'fixture-agent',UsedCredit:'1',TotalCredit:'2'}]}));
});
try {
 await new Promise(resolve=>cloud.listen(0,'127.0.0.1',resolve));
 const probe=net.createServer();await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
 const origin=`http://127.0.0.1:${port}`;
 demo=createDemoServer({port,goBridge:true,goBridgeOptions:{cloudEndpoint:`http://127.0.0.1:${cloud.address().port}`}});
 await new Promise(resolve=>demo.listen(port,'127.0.0.1',resolve));
 chrome=spawn(executable,['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-sync','--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--user-data-dir='+path.join(temporary,'profile'),'about:blank'],{stdio:['ignore','ignore','pipe']});
 chromeStopped=new Promise(resolve=>chrome.once('exit',resolve));
 const debuggerURL=await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('Chrome startup timeout')),20000);let log='';
  chrome.once('error',reject);chrome.once('exit',()=>reject(Error('Chrome startup failed')));
  chrome.stderr.on('data',chunk=>{log+=chunk.toString();const found=log.match(/DevTools listening on (ws:\/\/[^\s]+)/);if(found){clearTimeout(timer);resolve(found[1])}log=log.slice(-65536)});
 });
 const endpoint=new URL(debuggerURL);const targets=await (await fetch(`http://${endpoint.host}/json/list`)).json();const target=targets.find(t=>t.type==='page');
 socket=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true})});
 let id=0;const pending=new Map();const requested=[];
 socket.addEventListener('message',event=>{const packet=JSON.parse(event.data);if(packet.method==='Network.requestWillBeSent')requested.push(packet.params.request.url);const item=pending.get(packet.id);if(item){pending.delete(packet.id);clearTimeout(item.timer);packet.error?item.reject(Error('CDP error')):item.resolve(packet.result)}});
 function call(method,params={}){return new Promise((resolve,reject)=>{const key=++id;const timer=setTimeout(()=>{pending.delete(key);reject(Error('Browser operation timed out'))},90000);pending.set(key,{resolve,reject,timer});socket.send(JSON.stringify({id:key,method,params}))})}
 async function evaluate(expression){const result=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails)throw Error('Browser expression failed');return result.result.value}
 await call('Network.enable');await call('Page.enable');await call('Page.navigate',{url:origin+'/examples/multi-agent-workflow-v3/'});
 const loaded=await evaluate(`new Promise(resolve=>{const end=Date.now()+10000;const poll=()=>{if(document.getElementById('login-open')?.onclick)resolve(true);else if(Date.now()>end)resolve(false);else setTimeout(poll,25)};poll()})`);assert.equal(loaded,true,'V3 page did not initialize');
 const result=await evaluate(`(async()=>{
  document.getElementById('login-open').click();document.getElementById('sdk-backend').value='go';
  const {createDemoClient}=await import('./sdk-backend.mjs');
  const client=await createDemoClient(document.getElementById('sdk-backend').value,{loginToken:'fixture-token',sessionId:'fixture-session',endUserId:'fixture-user'},{clientId:'browser-smoke'});
  try{const manager=await client.buildCreditManager({});return await manager.describeCreditPackageAgents({timeout:10000},{agentType:'desktop',agentIds:['fixture-agent']})}finally{await client.close()}
 })()`);
 assert.equal(result[0].agentId,'fixture-agent');assert.equal(cloudRequests,1);assert.equal(requested.some(url=>url.includes('/dist-browser/v3/index.mjs')),false,'Go mode loaded Node SDK bundle');
 if(process.env.WUYING_DEMO_SCREENSHOT){const capture=await call('Page.captureScreenshot',{format:'png'});await fs.writeFile(process.env.WUYING_DEMO_SCREENSHOT,Buffer.from(capture.data,'base64'))}
} finally {
 socket?.close();
 if(chrome){
  const wait=async()=>{let timer;try{return await Promise.race([chromeStopped.then(()=>true),new Promise(resolve=>{timer=setTimeout(()=>resolve(false),3000)})])}finally{clearTimeout(timer)}};
  chrome.kill('SIGTERM');if(!await wait()){chrome.kill('SIGKILL');if(!await wait())throw Error('Chrome did not stop')}
 }
 if(demo){demo.closeGoBridge();await new Promise(resolve=>demo.close(resolve))}
 await new Promise(resolve=>cloud.close(resolve));await fs.rm(temporary,{recursive:true,force:true,maxRetries:10,retryDelay:200});
}

console.log('PASS: real Chrome V3 page -> JS adapter -> Node proxy -> Go process -> Go SDK -> local credit API; no Node SDK bundle loaded; temporary profile cleaned');
