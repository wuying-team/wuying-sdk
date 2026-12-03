import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAspHost, validateEmbedOrigin } from '../src/asp.mjs';

const login={clientId:'fixture-client',loginToken:'fixture-secret',sessionId:'fixture-session',endUserId:'fixture-user'};
const request={resourceId:'desktop-a',regionId:'cn-hangzhou'};
const assets={html:'<html>fixture</html>',script:'export {}',sdk:'export {}'};

test('default framing stays denied; opt-in permits only the exact parent and static iframe navigation',async t=>{
  for(const embedOrigin of [undefined,'dsh-app://app','http://127.0.0.1:4567']){
    const host=await createAspHost({login,config:{},request,assets,saveCredentials:async()=>{},embedOrigin});
    t.after(async()=>{host.close();await host.done});
    const url=new URL(host.url);
    const page=await fetch(url.origin,{headers:{'sec-fetch-site':'cross-site','sec-fetch-dest':'iframe'}});
    assert.equal(page.status,embedOrigin?200:403);
    assert.equal(page.headers.get('x-frame-options'),embedOrigin?null:'DENY');
    assert.equal(page.headers.get('content-security-policy'),`frame-ancestors ${embedOrigin||"'none'"}`);
    const rejected=await fetch(url.origin+'/bootstrap',{method:'POST',headers:{Origin:embedOrigin||'https://evil.invalid',Authorization:'Bearer '+url.hash.slice(1),'Content-Type':'application/json','sec-fetch-site':'cross-site'},body:'{}'});
    assert.equal(rejected.status,403);
    assert.equal((await fetch(url.origin+'/sdk.mjs',{headers:{'sec-fetch-site':'cross-site','sec-fetch-dest':'iframe'}})).status,403);
  }
});
test('rejects wildcard, remote, opaque and non-canonical embedding origins',()=>{
  for(const value of ['*','null','https://remote.invalid','http://127.0.0.1:1/path','http://user@127.0.0.1:1','dsh-app://other','http://127.0.0.1:1/#x'])assert.throws(()=>validateEmbedOrigin(value),{code:'INVALID_ARGUMENT'});
});
test('real CLI emits one private handoff without leaking it to JSONL, then closes normally', {timeout:15000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'wuying-embed-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const child=spawn(process.execPath,[fileURLToPath(new URL('../bin/wuying.mjs',import.meta.url)),'--data-dir',dir,'--output','jsonl','--timeout','10000','asp','open','--desktop','desktop-a','--region','cn-hangzhou','--viewer-fd','3','--embed-origin','dsh-app://app'],{env:{...process.env,WUYING_CREDENTIALS:JSON.stringify(login)},stdio:['ignore','pipe','pipe','pipe']});
  t.after(()=>{if(child.exitCode===null)child.kill('SIGKILL')});
  let output='',error='',handoff='';
  child.stdout.on('data',x=>{output+=x});child.stderr.on('data',x=>{error+=x});
  const closed=new Promise(resolve=>child.once('close',resolve));
  await new Promise((resolve,reject)=>{child.stdio[3].on('data',x=>{handoff+=x});child.stdio[3].on('end',resolve);child.once('error',reject)});
  const frame=JSON.parse(handoff);assert.equal(frame.type,'asp-viewer');
  const url=new URL(frame.url);
  const call=(path,body)=>fetch(url.origin+path,{method:'POST',headers:{Origin:url.origin,Authorization:'Bearer '+url.hash.slice(1),'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await call('/bootstrap',{})).status,200);
  await call('/state',{revision:1,status:'connected'});
  await call('/state',{revision:2,status:'disconnected'});
  assert.equal(await closed,0,error);
  assert.ok(!output.includes(url.hash.slice(1)));assert.ok(!error.includes(url.hash.slice(1)));
  assert.ok(!output.includes(login.loginToken));
  assert.equal(JSON.parse(output.trim().split('\n').at(-1)).status,'closed');
});
