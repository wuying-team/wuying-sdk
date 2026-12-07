import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,copyFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runWorker,WuyingAuthentication} from './auth.mjs';
const value={clientId:'fixture',loginToken:'INITIAL_SECRET',sessionId:'session',endUserId:'alice'};
async function setup(t){
 const root=await mkdtemp(join(tmpdir(),'dsh-auth-worker-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await copyFile(new URL('./auth-worker.mjs',import.meta.url),join(root,'worker.mjs'));
 async function pkg(name,source){const dir=join(root,'node_modules',name),entry=name==='@wuying-team/wuying-sdk'?'dist/index.mjs':'index.mjs';await mkdir(join(dir,'dist'),{recursive:true});await writeFile(join(dir,'package.json'),JSON.stringify({name,type:'module',exports:'./'+entry}));await writeFile(join(dir,entry),source);}
 await pkg('indexeddbshim','export default namespace=>{namespace.shimIndexedDB={__useShim(){}}}');
 await pkg('@wuying-team/wuying-sdk',`export const Client={create(options){let token=options.loginToken||'LOGIN_SECRET';const c={waitForReady:async()=>{},getLoginToken:()=>token,getSessionId:()=>options.sessionId||'session',getEndUserId:()=>options.username||options.endUserId,getLoginRegionId:()=>''};return{getAuthCodeCredential:()=>c,getIMCredentials:async()=>{token='ROTATED_SECRET';return{}},buildRuntimeManager:async()=>({listRuntimes:async()=>({items:[{runtimeId:'fixture-desktop'}],nextCursor:null})}),close:async()=>{}}}}`);
 await mkdir(join(root,'node_modules/@wuying-team/wuying-sdk/dist-browser'),{recursive:true});await writeFile(join(root,'node_modules/@wuying-team/wuying-sdk/dist-browser/index.mjs'),'export const Client={}');
 for(const name of ['asp-viewer.mjs','asp-viewer.html'])await copyFile(new URL('./'+name,import.meta.url),join(root,name));
 return {nodePath:process.execPath,authWorkerPath:join(root,'worker.mjs'),dataDir:join(root,'data'),profile:'fixture',waitMs:3000};
}
test('real CLI worker returns login tuple only over private IPC',async t=>{
 const config=await setup(t);
 const result=await runWorker(config,{mode:'login',credential:{organizationId:'org',username:'alice',password:'PASSWORD_SECRET',clientId:'fixture'}});
 assert.equal(result.endUserId,'alice');assert.equal(result.loginToken,'ROTATED_SECRET');assert.equal(result.password,undefined);
});
async function viewer(t,refuse=false){
 const config=await setup(t);let record={kind:'grant',payload:{version:1,generation:'generation',organizationId:'org',verifiedAt:new Date().toISOString(),credential:value}};
 const ctx={credentials:{readRecord:async()=>structuredClone(record),modifyRecord:async(_key,fn)=>{record=await fn(structuredClone(record));return record;}},authorization:{registerFlow(){return()=>{};},cancel(){}}};
 const auth=new WuyingAuthentication(ctx,config);
 const child=await auth.spawnViewer({profile:'viewer',timeout:10000,desktop:'fixture-desktop',region:'cn-hangzhou',origin:'http://127.0.0.1:3333'});
 let stdout='';child.stdout.on('data',x=>stdout+=x);child.stderr.resume();
 const closed=new Promise(resolve=>child.once('close',resolve));
 t.after(async()=>{child.kill();await closed;});
 const handoff=await new Promise((resolve,reject)=>{let text='';child.stdio[3].on('data',part=>{text+=part;if(text.includes('\n')){try{resolve(JSON.parse(text));}catch(error){reject(error);}}});child.once('error',reject);});
 const url=new URL(handoff.url),capability=url.hash.slice(1);
 const post=(path,body)=>fetch(url.origin+path,{method:'POST',headers:{Origin:url.origin,Authorization:'Bearer '+capability,'Content-Type':'application/json'},body:JSON.stringify(body)});
 assert.equal((await post('/bootstrap',{})).status,200);
 if(refuse)record.payload.credential={...value,loginToken:'OTHER_OWNER_ROTATION'};
 const response=await post('/state',{revision:1,status:'connected',login:{sessionId:'session',endUserId:'alice',loginToken:'BROWSER_ROTATED_SECRET'}});
 if(refuse){assert.equal(response.status,400);assert.equal(record.payload.credential.loginToken,'OTHER_OWNER_ROTATION');}
 else{assert.equal(response.status,200);assert.equal(record.payload.credential.loginToken,'BROWSER_ROTATED_SECRET');assert.equal((await post('/state',{revision:2,status:'disconnected'})).status,200);}
 await closed;assert.equal(stdout.includes('SECRET'),false);assert.equal(stdout.includes('loginToken'),false);
}
test('ASP browser SDK rotation uses original CLI owner and DSH ACK before replying',async t=>viewer(t));
test('ASP refuses a stale browser rotation after another credential writer',async t=>viewer(t,true));
test('original CLI session owner emits SDK rotation, waits for DSH save and returns ordinary output',async t=>{
 const config=await setup(t),saved=[];
 const result=await runWorker(config,{mode:'run',credential:value,argv:['--data-dir',config.dataDir,'--profile','fixture','--timeout','3000','runtimes','list']},{onCredential:async next=>{saved.push(next);}});
 assert.equal(result.status,'succeeded');assert.equal(saved.at(-1).loginToken,'ROTATED_SECRET');assert.equal(JSON.stringify(result).includes('SECRET'),false);
});
test('refused credential commit fails closed without exposing SDK secrets',async t=>{
 const config=await setup(t);
 await assert.rejects(()=>runWorker(config,{mode:'run',credential:value,argv:['--data-dir',config.dataDir,'--profile','fixture','runtimes','list']},{onCredential:async()=>{throw new Error('refused');}}),{code:'AUTH_CHANGED'});
});
