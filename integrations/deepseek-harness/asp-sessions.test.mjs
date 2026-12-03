import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import { AspSessions,installAspRoutes } from './asp-sessions.mjs';
const config={nodePath:process.execPath,cliPath:fileURLToPath(new URL('./asp-cli-fixture.mjs',import.meta.url)),dataDir:join(tmpdir(),'dsh-asp-fixture'),profile:'task',aspProfile:'viewer',aspLifetimeMs:10000,aspEmbedOrigins:['dsh-app://app'],runtimeAllowlist:['desktop-a','unauthenticated']};
test('private handoff reaches GUI only; safe snapshots and independent profile preserve ownership',async t=>{
 const sessions=new AspSessions(config);t.after(()=>sessions.dispose());
 const opened=await sessions.open({desktop:'desktop-a',region:'cn-hangzhou',origin:'dsh-app://app'});
 assert.match(opened.url,/#a{43}$/);assert.ok(!JSON.stringify(sessions.snapshot()).includes('aaaa'));
 await assert.rejects(sessions.open({desktop:'desktop-a',region:'cn-hangzhou',origin:'dsh-app://app'}),{code:'VIEWER_BUSY'});
 const stopped=await sessions.stop(opened.id);assert.equal(stopped.state,'closed');
 assert.throws(()=>new AspSessions({...config,aspProfile:'task'}),{code:'ASP_PROFILE_MUST_BE_SEPARATE'});
});
test('validates target, region and parent before spawning',async()=>{
 let spawns=0;const sessions=new AspSessions(config,{spawnProcess(){spawns++;throw Error()}});
 for(const [input,code] of [[{desktop:'other',region:'cn-hangzhou',origin:'dsh-app://app'},'TARGET_NOT_ALLOWED'],[{desktop:'desktop-a',region:'bad/region',origin:'dsh-app://app'},'INVALID_REGION'],[{desktop:'desktop-a',region:'cn-hangzhou',origin:'https://evil.invalid'},'ORIGIN_NOT_ALLOWED']])await assert.rejects(sessions.open(input),{code});
 assert.equal(spawns,0);
});
test('CLI errors keep typed code but never retain upstream bodies or handoff material',async()=>{
 const sessions=new AspSessions(config);
 await assert.rejects(sessions.open({desktop:'unauthenticated',region:'cn-hangzhou',origin:'dsh-app://app'}),{code:'UNAUTHENTICATED'});
 assert.equal(sessions.snapshot().code,'UNAUTHENTICATED');
 assert.ok(!JSON.stringify(sessions.snapshot()).includes('fixture-secret'));
 await sessions.dispose();
});
test('aborted startup and plugin teardown join only their owned child',async()=>{
 const sessions=new AspSessions(config);const signal=new AbortController();
 const opened=sessions.open({desktop:'desktop-a',region:'cn-hangzhou',origin:'dsh-app://app'},signal.signal);signal.abort();
 await assert.rejects(opened);assert.equal(sessions.current.closed,true);
 await sessions.dispose();
 await assert.rejects(sessions.open({desktop:'desktop-a',region:'cn-hangzhou',origin:'dsh-app://app'}),{code:'PLUGIN_UNLOADED'});
});
test('registers a private owner-only Connection route and removes viewer resources on disposal',async()=>{
 let route;const cleanups=[];const ctx={effect(fn){const stop=fn();if(stop)cleanups.push(stop)},connection:{fetch:{register(value){route=value}}}};
 const sessions=installAspRoutes(ctx,config);
 assert.equal(route.path,'/api/wuying-asp/session');
 const read=await route.fetch(new Request('http://dsh/api/wuying-asp/session'));
 assert.deepEqual(await read.json(),{state:'idle'});assert.equal(read.headers.get('cache-control'),'no-store');
 const rejected=await route.fetch(new Request('http://dsh/api/wuying-asp/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'open',desktop:'other',region:'cn-hangzhou',origin:'dsh-app://app'})}));
 assert.equal(rejected.status,400);assert.equal((await rejected.json()).code,'TARGET_NOT_ALLOWED');
 await Promise.all(cleanups.map(fn=>fn()));assert.equal(sessions.disposed,true);
});
