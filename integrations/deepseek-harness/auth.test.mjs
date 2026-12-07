import test from 'node:test';
import assert from 'node:assert/strict';
import {WuyingAuthentication,AUTH_KEY,cleanEnvironment,installAuthenticationRoute,credential} from './auth.mjs';
const token={clientId:'client',sessionId:'session',endUserId:'alice',loginToken:'SECRET_TOKEN'};
function fixture(execute=async()=>token){
 let record,flow,controller;const routes=[];
 const credentials={readRecord:async()=>structuredClone(record),modifyRecord:async(_key,change)=>{const next=await change(structuredClone(record));if(next!==undefined)record=structuredClone(next);return record;},deleteRecord:async()=>{record=undefined;}};
 const authorization={registerFlow(value){flow=value;return()=>{};},cancel(){controller?.abort();},async begin({method,signal,interaction}){controller=new AbortController();const abort=()=>controller.abort();signal?.addEventListener('abort',abort,{once:true});try{await flow.run({method,signal:controller.signal,prompt:interaction.prompt,notify(){},async commit(next){controller.signal.throwIfAborted();await credentials.modifyRecord(AUTH_KEY,async()=>next);}});}finally{signal?.removeEventListener('abort',abort);}}};
 const ctx={credentials,authorization,connection:{fetch:{register:r=>routes.push(r)}}};
 const auth=new WuyingAuthentication(ctx,{}, {execute,environment:{WUYING_CREDENTIALS:JSON.stringify(token)}});
 installAuthenticationRoute(ctx,auth);
 return {auth,ctx,routes,get flow(){return flow;},get record(){return record;},set record(x){record=x;}};
}
const login=auth=>auth.login({method:'organization',organizationId:'org',username:'alice',password:'SECRET_PASSWORD'});
test('login uses secret flow, stores only final tuple and returns no secrets',async()=>{
 const calls=[];const f=fixture(async(_config,packet)=>{calls.push(structuredClone(packet));return token;});
 const view=await login(f.auth);
 assert.equal(view.username,'alice');assert.equal(view.configured,true);
 assert.equal(calls[0].credential.password,'SECRET_PASSWORD');assert.equal(f.record.payload.credential.loginToken,'SECRET_TOKEN');
 assert.ok(!JSON.stringify(view).includes('SECRET'));assert.ok(!JSON.stringify(f.record).includes('PASSWORD'));
});
test('logout ignores legacy env, prevents future CLI invocation, and can log in again',async()=>{
 let count=0;const f=fixture(async(_config,packet)=>{count++;return packet.mode==='run'?{schemaVersion:1,status:'succeeded'}:token;});
 await f.auth.login({method:'existing-cli'});await f.auth.logout();
 assert.equal((await f.auth.state()).configured,false);
 assert.equal(JSON.parse(await f.auth.run(['runtimes','list'])).error.code,'UNAUTHENTICATED');assert.equal(count,1);
 await login(f.auth);assert.equal((await f.auth.state()).configured,true);
});
test('SDK rotation writes one DSH record and cannot resurrect after logout',async()=>{
 let save;const f=fixture(async(_config,packet,options)=>{if(packet.mode==='login')return token;save=options.onCredential;await save({...token,loginToken:'ROTATED'});return {schemaVersion:1,status:'succeeded'};});
 await login(f.auth);const generation=f.record.payload.generation;
 assert.equal(JSON.parse(await f.auth.run(['runtimes','list'])).status,'succeeded');
 assert.equal(f.record.payload.credential.loginToken,'ROTATED');assert.equal(f.record.payload.generation,generation);
 await f.auth.logout();await assert.rejects(()=>save({...token,loginToken:'LATE'}));assert.equal(f.record,undefined);
});
test('logout fences a paused credential read before child launch',async()=>{
 const f=fixture();await login(f.auth);const snapshot=f.record;let release;
 f.ctx.credentials.readRecord=()=>new Promise(resolve=>{release=()=>resolve(snapshot);});
 const running=f.auth.run(['runtimes','list']);
 f.auth.epoch++;release();assert.equal(JSON.parse(await running).error.code,'AUTH_CHANGED');
});
test('cancelled or failed sign-in preserves prior account and never commits password',async()=>{
 let fail=false;const f=fixture(async()=>{if(fail)throw Object.assign(new Error('remote SECRET_PASSWORD'),{code:'LOGIN_CHALLENGE_REQUIRED'});return token;});
 await login(f.auth);const initial=f.record;fail=true;
 await assert.rejects(()=>login(f.auth),{code:'LOGIN_CHALLENGE_REQUIRED'});assert.deepEqual(f.record,initial);
});
test('owner-only route validates same-origin JSON/header and redacts failures',async()=>{
 const f=fixture(async()=>{throw new Error('SECRET_PASSWORD transport detail');});const route=f.routes[0];
 const req=body=>new Request('https://host'+route.path,{method:'POST',headers:{'content-type':'application/json','x-wuying-auth-ui':'1','origin':'https://host'},body:JSON.stringify(body)});
 const result=await route.fetch(req({action:'login',method:'organization',organizationId:'org',username:'alice',password:'SECRET_PASSWORD'}));
 assert.equal(result.status,400);assert.deepEqual(await result.json(),{code:'AUTH_FAILED'});
 const rejected=await route.fetch(new Request('https://host'+route.path,{method:'POST',headers:{origin:'https://evil.example'},body:'{}'}));assert.equal(rejected.status,403);
 const state=await route.fetch(new Request('https://host'+route.path));assert.equal((await state.json()).configured,false);
});
test('credential schema and child environment cannot carry alternate authentication',()=>{
 assert.throws(()=>credential({...token,password:'SECRET_PASSWORD'}));
 assert.deepEqual(cleanEnvironment({PATH:'bin',WUYING_CREDENTIALS:'secret',WUYING_PASSWORD:'secret',WUYING_ACCESS_KEY_ID:'secret',WUYING_APP_STREAM_ENDPOINT:'evil'}),{PATH:'bin'});
});
test('two workers cannot overwrite each others rotated token',async()=>{
 const f=fixture();await login(f.auth);const first=structuredClone(f.record.payload),second=structuredClone(f.record.payload);
 await f.auth.commitSnapshot(first,{...token,loginToken:'FIRST_ROTATION'});
 await assert.rejects(()=>f.auth.commitSnapshot(second,{...token,loginToken:'STALE_ROTATION'}),{code:'AUTH_CHANGED'});
 assert.equal(f.record.payload.credential.loginToken,'FIRST_ROTATION');
});
test('logout joins active CLI waiting without requesting remote cancellation',async()=>{
 let started,signal;const ready=new Promise(resolve=>{started=resolve;});
 const f=fixture(async(_config,packet,options)=>{if(packet.mode==='login')return token;signal=options.signal;started();return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Object.assign(new Error('cancelled'),{code:'CANCELLED'})),{once:true}));});
 await login(f.auth);const running=f.auth.run(['turns','wait'],{references:{conversation:'original',turn:'original-turn'}});await ready;
 await f.auth.logout();assert.equal(signal.aborted,true);assert.equal(f.auth.jobs.size,0);assert.equal(f.record,undefined);assert.equal(JSON.parse(await running).references.turn,'original-turn');
});
test('logout joins a login child when native authorization returns cancelled before child close',async()=>{
 let release,started,controller;const ready=new Promise(resolve=>{started=resolve;});
 const f=fixture(async()=>{started();return new Promise((_,reject)=>{release=()=>reject(Object.assign(new Error('closed'),{code:'CANCELLED'}));});});
 f.ctx.authorization.begin=({method,interaction})=>{controller=new AbortController();const work=f.flow.run({method,signal:controller.signal,prompt:interaction.prompt,commit:async()=>{throw Error('must not commit');}});return Promise.race([work,new Promise(resolve=>controller.signal.addEventListener('abort',()=>resolve({status:'cancelled'}),{once:true}))]);};
 f.ctx.authorization.cancel=()=>controller.abort();
 const pending=login(f.auth);await ready;
 let done=false;const logout=f.auth.logout().then(()=>{done=true;});await new Promise(r=>setTimeout(r,5));assert.equal(done,false);
 release();await logout;await pending;assert.equal(f.auth.jobs.size,0);assert.equal(f.record,undefined);
});
