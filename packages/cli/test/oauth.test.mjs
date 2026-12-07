import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { CLIProfileCredentialsProvider } from '@alicloud/credentials';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { createOAuthCredentialProvider, configureOAuth, lockOAuthProfile } from '../src/oauth.mjs';
import { validateCredentials, Profile } from '../src/profile.mjs';
import { main } from '../src/main.mjs';
import { openAspDesktop } from '../src/asp.mjs';

const snapshot = {accessKeyId:'fixture-ak',accessKeySecret:'fixture-secret',securityToken:'fixture-sts',providerName:'cli_profile/oauth'};
const config = () => ({profiles:[{name:'oauth-test',mode:'OAuth',access_key_id:snapshot.accessKeyId,access_key_secret:snapshot.accessKeySecret,sts_token:snapshot.securityToken,sts_expiration:Date.now()/1000+3600}]});
test('distinct OAuth profiles share the whole official configuration lock',async()=>{
  const release=await lockOAuthProfile('oauth-first');
  try {await assert.rejects(lockOAuthProfile('oauth-second'),e=>e.code==='PROFILE_BUSY');}
  finally {await release();}
  const released=await lockOAuthProfile('oauth-second');await released();
});
test('inherited DEBUG never emits HTTP authorization, refresh input or token responses',async()=>{
  for(const namespaces of ['*','httpx:*']) {
    const {stdout,stderr}=await promisify(execFile)(process.execPath,[fileURLToPath(new URL('./oauth-debug-fixture.mjs',import.meta.url))],{env:{...process.env,DEBUG:namespaces},timeout:10000,maxBuffer:8192});
    assert.equal(stdout.trim(),'http-debug-guard-ok');assert.ok(!(stdout+stderr).includes('fixture-'),stderr);
  }
});
test('Node core HTTP diagnostics fail closed before OAuth credential access',async()=>{
  for(const setting of ['NODE_DEBUG','NODE_DEBUG_NATIVE']) {
    const {stdout,stderr}=await promisify(execFile)(process.execPath,[fileURLToPath(new URL('./oauth-debug-fixture.mjs',import.meta.url)),'--core-debug'],{env:{...process.env,[setting]:'http'},timeout:10000,maxBuffer:8192});
    assert.equal(stdout.trim(),'core-debug-blocked');assert.ok(!(stdout+stderr).includes('fixture-'));
  }
});
test('OAuth reference is exclusive, explicit, and supported by environment credentials', async () => {
  assert.equal(validateCredentials({aliyunOAuthProfile:'oauth-test'}).aliyunOAuthProfile,'oauth-test');
  for (const value of [{aliyunOAuthProfile:'--injected'},{aliyunOAuthProfile:'x',authCode:'a'},{aliyunOAuthProfile:'x',accessKeyID:'a',accessKeySecret:'s'}]) assert.throws(()=>validateCredentials(value));
  const p=new Profile({}, {WUYING_ALIYUN_OAUTH_PROFILE:'oauth-test'});
  assert.equal((await p.credentials()).value.aliyunOAuthProfile,'oauth-test');
  await assert.rejects(new Profile({}, {...p.env,WUYING_LOGIN_TOKEN:'user'}).credentials());
  await assert.rejects(openAspDesktop({credentials:async()=>({value:{aliyunOAuthProfile:'oauth-test'}})},
    {resourceId:'ecd-a',regionId:'cn-hangzhou'}),e=>e.code==='UNSUPPORTED');
});
test('official provider resolution is single-flight, renewed on later requests, and drained at close', async () => {
  let calls=0, finish;
  const provider=createOAuthCredentialProvider('oauth-test',{read:async()=>config(),create:()=>({getCredentials:()=>{calls++;return new Promise(r=>finish=r);}})});
  const a=provider(), b=provider(); await new Promise(r=>setImmediate(r));assert.equal(calls,1);
  finish(snapshot);assert.deepEqual(await a,await b);
  const c=provider();await new Promise(r=>setImmediate(r));assert.equal(calls,2);
  let closed=false;const done=provider.close().then(()=>closed=true);await new Promise(r=>setImmediate(r));assert.equal(closed,false);
  finish(snapshot);await c;await done;await assert.rejects(provider());
});
test('wrong mode, expired credentials, lost persisted rotation and raw errors fail closed', async () => {
  const cases=[
    {read:async()=>({profiles:[{name:'oauth-test',mode:'AK'}]})},
    {read:async()=>{const c=config();c.profiles[0].sts_expiration=1;return c;}},
    {read:async()=>{const c=config();c.profiles[0].sts_token='different';return c;}},
    {read:async()=>{throw new Error('fixture-secret');}},
    {create:()=>({getCredentials:async()=>({...snapshot,providerName:'cli_profile/static_ak'})})},
    {create:()=>({getCredentials:async()=>{throw new Error('fixture-secret');}})},
  ];
  for(const item of cases) {
    const p=createOAuthCredentialProvider('oauth-test',{read:async()=>config(),create:()=>({getCredentials:async()=>snapshot}),...item});
    await assert.rejects(p(),e=>e.code==='UNAUTHENTICATED'&&!e.message.includes('fixture-secret'));
  }
});
test('pinned official OAuth provider exchanges/renews STS and persists rotation in its own file',async t=>{
  const home=await mkdtemp(join(tmpdir(),'wuying-official-oauth-'));
  await mkdir(join(home,'.aliyun'),{mode:0o700});const file=join(home,'.aliyun/config.json');
  await writeFile(file,JSON.stringify({profiles:[{name:'oauth-test',mode:'OAuth',oauth_site_type:'CN',oauth_refresh_token:'refresh-old',oauth_access_token_expire:1}]}),{mode:0o600});
  const require=createRequire(import.meta.url), http=require('@alicloud/credentials/dist/src/providers/http.js');
  const original=http.doRequest;t.after(()=>{http.doRequest=original;});let refreshes=0,exchanges=0;
  http.doRequest=async request=>{
    if(request.path==='/v1/token') {refreshes++;return {statusCode:200,body:Buffer.from(JSON.stringify({access_token:'access-new',refresh_token:'refresh-new',expires_in:3600}))};}
    assert.equal(request.path,'/v1/exchange');exchanges++;
    const expiry=new Date(Date.now()+600000).toISOString();
    // Live service/official CLI uses PascalCase; keep camelCase compatibility too.
    return {statusCode:200,body:Buffer.from(JSON.stringify(exchanges===1
      ? {AccessKeyId:`ak-${exchanges}`,AccessKeySecret:`sk-${exchanges}`,SecurityToken:`sts-${exchanges}`,Expiration:expiry}
      : {accessKeyId:`ak-${exchanges}`,accessKeySecret:`sk-${exchanges}`,securityToken:`sts-${exchanges}`,expiration:expiry}))};
  };
  const p=createOAuthCredentialProvider('oauth-test',{read:async()=>JSON.parse(await readFile(file,'utf8')),create:name=>{
    const provider=CLIProfileCredentialsProvider.builder().withProfileName(name).build();provider.homedir=home;return provider;
  }});
  assert.equal((await p()).securityToken,'sts-1');assert.equal((await p()).securityToken,'sts-2');
  const stored=JSON.parse(await readFile(file,'utf8')).profiles[0];
  assert.equal(refreshes,1);assert.equal(exchanges,2);assert.equal(stored.oauth_refresh_token,'refresh-new');assert.equal(stored.sts_token,'sts-2');
  await p.close();
  const before=await readFile(file,'utf8');
  http.doRequest=async()=>({statusCode:200,body:Buffer.from(JSON.stringify({AccessKeyId:'upper',accessKeyId:'conflict',AccessKeySecret:'s',SecurityToken:'t'}))});
  const conflict=createOAuthCredentialProvider('oauth-test',{read:async()=>JSON.parse(await readFile(file,'utf8')),create:name=>{
    const provider=CLIProfileCredentialsProvider.builder().withProfileName(name).build();provider.homedir=home;return provider;
  }});
  await assert.rejects(conflict(),e=>e.code==='UNAUTHENTICATED');assert.equal(await readFile(file,'utf8'),before);
});
async function invoke(args, dependencies={}) {
  const directory=await mkdtemp(join(tmpdir(),'wuying-oauth-'));let out='',err='';
  const code=await main([...args,'--data-dir',directory],{env:{},stdin:Readable.from([]),stdout:{write(v){out+=v;}},stderr:{write(v){err+=v;}}},dependencies);
  return {code,out,err,directory,value:JSON.parse(out)};
}
test('auth oauth reuses and saves only a reference; status/logout do not reveal or revoke OAuth tokens',async()=>{
  let configured=0,resolved=0;
  const r=await invoke(['auth','oauth','--aliyun-profile','oauth-test','--reuse'],{configureOAuth:async()=>configured++,createOAuthCredentialProvider:()=>async()=>{resolved++;return snapshot;}});
  assert.equal(r.code,0,r.out);assert.equal(configured,0);assert.equal(resolved,1);
  assert.deepEqual(JSON.parse(await readFile(join(r.directory,'profiles/default/credentials.json'),'utf8')),{aliyunOAuthProfile:'oauth-test',clientId:'sdk-client'});
  assert.ok(!r.out.includes('fixture-'));assert.equal(r.value.data.credentialMode,'oauth');
  for(const [command,check] of [['status',v=>assert.equal(v.data.credentialMode,'oauth')],['logout',v=>assert.equal(v.data.remoteTokenRevoked,false)]]) {
    let out='';const code=await main(['auth',command,'--data-dir',r.directory],{env:{},stdout:{write(v){out+=v;}},stderr:{write(){}}});
    assert.equal(code,0);check(JSON.parse(out));assert.ok(!out.includes('fixture-'));
  }
  assert.equal(resolved,1); // status/logout never ask the provider to resolve or revoke tokens.
});
test('interactive login failure preserves the previous Wuying credential file',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'wuying-oauth-preserve-'));const p=new Profile({dataDir:directory},{});
  await p.saveCredentials({authCode:'old'});let out='';
  const code=await main(['auth','oauth','--aliyun-profile','oauth-test','--data-dir',directory],{env:{},stdin:Readable.from([]),stdout:{write(v){out+=v;}},stderr:{write(){}}},{configureOAuth:async()=>{throw new Error('fixture-secret');}});
  assert.notEqual(code,0);assert.ok(!out.includes('fixture-secret'));assert.equal((await p.credentials()).value.authCode,'old');
  await assert.rejects(configureOAuth('oauth-test',{stdin:{isTTY:false}}),e=>e.code==='INVALID_ARGUMENT');
});
