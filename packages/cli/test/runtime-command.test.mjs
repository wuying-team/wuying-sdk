import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { main } from '../src/main.mjs';

const request={regionId:'cn-hangzhou',desktopIds:['a'],type:'RunPowerShellScript',commandContent:'private-script',pollIntervalMs:10};
async function invoke(method,input,{output='json',user=false,timeout=2000}={}){
  let out='';const directory=await mkdtemp(join(tmpdir(),'wuying-command-cli-'));
  const env={WUYING_CREDENTIALS:JSON.stringify(user?{loginToken:'fixture-login',sessionId:'s',endUserId:'u'}:{accessKeyID:'fixture-ak',accessKeySecret:'fixture-sk'})};
  const code=await main(['runtimes',method,'--stdin','--data-dir',directory,'--output',output,'--timeout',String(timeout)],{
    env,stdin:Readable.from([JSON.stringify(input)]),stdout:{write(s){out+=s;}},stderr:{write(){}}
  });
  return {code,events:out.trim().split('\n').map(s=>JSON.parse(s)),out};
}
function cloud(t,reply){const original=globalThis.fetch,requests=[];globalThis.fetch=async(_url,options)=>{const p=new URLSearchParams(options.body);requests.push(p);return reply(p,requests);};t.after(()=>{globalThis.fetch=original;});return requests;}
const page=(status,exit,output='')=>({Invocations:[{InvokeId:'invoke',InvokeDesktops:[{DesktopId:'a',InvocationStatus:status,ExitCode:exit,Output:output}]}]});

test('installed public Runtime emits JSONL acceptance, output snapshots and final execution result',async t=>{
  let reads=0;const requests=cloud(t,p=>new Response(JSON.stringify(p.get('Action')==='RunCommand'?{InvokeId:'invoke',RequestId:'r'}:page(++reads===1?'Running':'Success',0,reads===1?'part':'remote-result'))));
  const result=await invoke('run-command',request,{output:'jsonl'});
  assert.equal(result.code,0,result.out);assert.equal(result.events.at(-1).status,'completed');
  assert.deepEqual(result.events.filter(e=>e.status==='event').map(e=>e.data.kind),['accepted','desktop','desktop','completed']);
  assert.equal(result.events.at(-1).data.results[0].output,'remote-result');assert.equal(result.events.at(-1).data.results[0].exitCode,'0');
  assert.equal(requests.filter(p=>p.get('Action')==='RunCommand').length,1);
  assert.ok(requests.every(p=>p.get('Version')==='2020-09-30'&&!p.has('LoginToken')));
  assert.ok(!result.out.includes('private-script'));assert.ok(!result.out.includes('fixture-sk'));
});
test('resume observes without submission and a nonzero remote exit returns the complete failed receipt',async t=>{
  const requests=cloud(t,()=>new Response(JSON.stringify(page('Failed',9,'remote-failure'))));
  const result=await invoke('subscribe-command',{regionId:request.regionId,desktopIds:['a'],invokeId:'invoke'});
  assert.equal(result.code,5,result.out);assert.equal(result.events[0].error.code,'RUNTIME_COMMAND_FAILED');
  assert.equal(result.events[0].error.details.results[0].exitCode,'9');assert.equal(result.events[0].error.details.results[0].output,'remote-failure');
  assert.ok(requests.every(p=>p.get('Action')==='DescribeInvocations'));
});
test('unknown execution writes are not retried or queried',async t=>{
  const requests=cloud(t,()=>new Response('{"Code":"Timeout","Message":"private-script fixture-sk"}',{status:504}));
  const result=await invoke('run-command',request);
  assert.equal(result.code,6);assert.equal(result.events[0].error.outcome,'unknown');assert.equal(requests.length,1);
  assert.ok(!result.out.includes('fixture-sk'));assert.ok(!result.out.includes('private-script'));
});
test('missing result timeout preserves invokeId for read-only recovery',async t=>{
  const requests=cloud(t,p=>new Response(JSON.stringify(p.get('Action')==='RunCommand'?{InvokeId:'invoke',RequestId:'r'}:{Invocations:[]})));
  const result=await invoke('run-command',request,{timeout:1000});
  assert.equal(result.code,6);assert.equal(result.events[0].error.details.invokeId,'invoke');assert.equal(result.events[0].error.details.requestId,'r');
  assert.equal(requests.filter(p=>p.get('Action')==='RunCommand').length,1);
});
test('user mode remains reserved and makes no execution or query call',async t=>{
  const requests=cloud(t,()=>{throw new Error('Unexpected network');});
  const result=await invoke('run-command',request,{user:true});
  assert.equal(result.events[0].error.code,'UNSUPPORTED');assert.equal(requests.length,0);
});
