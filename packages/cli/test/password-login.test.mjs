import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { main } from '../src/main.mjs';
import { Profile, validateCredentials } from '../src/profile.mjs';

const seed = { organizationId: 'ORG12345', username: 'user', password: ' password+密码& ' };
// Production CLI supports one storage profile per process; repeated main() calls share it here.
const loginDirectory = await mkdtemp(join(tmpdir(), 'wuying-password-'));
async function invoke(args, input, env = {}, directory) {
  directory ||= loginDirectory;
  let out = '', err = '';
  const code = await main([...args, '--data-dir', directory], { env, stdin: Readable.from([input || '']), stdout: {write(v){out+=v;}}, stderr: {write(v){err+=v;}} });
  return {code,out,err,directory,value:JSON.parse(out)};
}
test('organization credentials validate exclusively and can be supplied through environment', async () => {
  assert.equal(validateCredentials(seed).password, seed.password);
  for(const value of [{organizationId:'o'}, {...seed,password:''}, {...seed,authCode:'a'}, {...seed,accessKeyID:'a',accessKeySecret:'s'}]) assert.throws(()=>validateCredentials(value));
  const p = new Profile({}, {WUYING_ORGANIZATION_ID:seed.organizationId,WUYING_USERNAME:seed.username,WUYING_PASSWORD:seed.password});
  assert.equal((await p.credentials()).value.password,seed.password);
  await assert.rejects(new Profile({}, {...p.env,WUYING_LOGIN_TOKEN:'l',WUYING_SESSION_ID:'s',WUYING_END_USER_ID:'u'}).credentials());
});
test('auth login uses the unified Client and stores only the successful login tuple', async t => {
  const original = globalThis.fetch; const requests = [];
  globalThis.fetch = async (url, options) => { requests.push(new URLSearchParams(options.body)); return new Response(JSON.stringify({SessionId:'session',EndUserId:'canonical',LoginToken:'private-login',NextStage:''})); };
  t.after(()=>{globalThis.fetch=original;});
  const r = await invoke(['auth','login','--stdin'],JSON.stringify(seed));
  assert.equal(r.code,0); assert.equal(r.value.data.verifiedOnline,true); assert.equal(requests.length,1);
  assert.equal(requests[0].get('LoginIdentifier'),seed.organizationId); assert.equal(requests[0].get('Password'),seed.password);
  const text = await readFile(join(r.directory,'profiles/default/credentials.json'),'utf8');
  assert.deepEqual(JSON.parse(text),{loginToken:'private-login',sessionId:'session',endUserId:'canonical',clientId:'sdk-client'});
  for(const secret of [seed.password,'private-login']) assert.ok(!(r.out+r.err).includes(secret));
  assert.ok(!text.includes('password')); assert.ok(!text.includes('organizationId'));
  const imported=await invoke(['auth','import','--stdin'],JSON.stringify(seed),{},await mkdtemp(join(tmpdir(),'wuying-password-import-'))); assert.equal(imported.code,2);
  await assert.rejects(access(join(imported.directory,'profiles/default/credentials.json')));
});
test('auth login preserves prior profile on challenge/failure, never stores intermediate token or leaks remote text', async t => {
  const original=globalThis.fetch; t.after(()=>{globalThis.fetch=original;});
  for(const reply of [{SessionId:'s',EndUserId:'u',LoginToken:'intermediate',NextStage:'MFAVerify'},{Code:'WrongPassword',Message:seed.password}]) {
    let calls=0; globalThis.fetch=async()=>{calls++;return new Response(JSON.stringify(reply));};
    const directory=loginDirectory; const p=new Profile({dataDir:directory});
    await p.saveCredentials({clientId:'existing',loginToken:'old',sessionId:'old-s',endUserId:'old-user'});
    const before=await readFile(join(p.path,'credentials.json'),'utf8');
    const r=await invoke(['auth','login','--stdin'],JSON.stringify(seed),{},directory);
    assert.equal(r.code,reply.NextStage?4:3,r.out); assert.equal(calls,1); assert.ok(!(r.out+r.err).includes(seed.password));
    assert.equal(await readFile(join(p.path,'credentials.json'),'utf8'),before);
  }
});

test('ephemeral organization user desktop commands preserve challenge errors and never submit mutations', async t => {
  const original=globalThis.fetch, requests=[]; t.after(()=>{globalThis.fetch=original;});
  globalThis.fetch=async(_url,options)=>{requests.push(new URLSearchParams(options.body));return new Response(JSON.stringify({SessionId:'s',EndUserId:'u',LoginToken:'intermediate',NextStage:'ChangePassword'}));};
  const r=await invoke(['desktops','start','--stdin'],JSON.stringify({regionId:'cn-hangzhou',desktopIds:['a']}),{WUYING_CREDENTIALS:JSON.stringify(seed)});
  assert.equal(r.code,4,r.out); assert.equal(r.value.error.code,'LOGIN_CHALLENGE_REQUIRED');
  assert.equal(requests.length,1); assert.equal(requests[0].get('Action'),'GetLoginToken');
  assert.ok(!(r.out+r.err).includes(seed.password));
});
