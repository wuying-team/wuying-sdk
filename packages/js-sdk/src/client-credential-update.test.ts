import {AnonymousClient} from './internal/integrate/cloudapi/anonymous-client';
import {afterEach,expect,it,vi} from 'vitest';
import {Client} from './client';
const original={loginToken:'synthetic-old',sessionId:'session',endUserId:'user',loginRegionId:'cn-hangzhou'};
const next={...original,loginToken:'synthetic-new',sessionId:'session-new'};
const reply=(overrides={})=>Response.json({TokenInfo:{Token:'synthetic-im',ImUserId:'im-user',ImApiEndpoint:'api.invalid',ImWssEndpoint:'ws.invalid',ExpireSeconds:600,...overrides}});
let client:Client|undefined;
afterEach(async()=>{await client?.close();client=undefined;Client.resetInstance();vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});
async function setup(){const fetch=vi.fn<typeof globalThis.fetch>(async()=>reply());vi.stubGlobal('fetch',fetch);client=Client.create(original,{clientId:'synthetic'});await client.getIMCredentials();return fetch;}
it('updates same-owner credentials without replacing managers or Client, including a rotated session ID',async()=>{
 const fetch=await setup(),manager=await client!.buildConversationManager({});
 await client!.updateLoginCredentials({},next);
 expect(client!.getAuthCodeCredential().getLoginToken()).toBe(next.loginToken);
 expect(client!.getAuthCodeCredential().getSessionId()).toBe(next.sessionId);
 expect(await client!.buildConversationManager({})).toBe(manager);
 expect(Client.create(next,{clientId:'synthetic'})).toBe(client);
 expect((await client!.getIMCredentials()).imUserId).toBe('im-user');expect(fetch).toHaveBeenCalledTimes(2);
});
it.each([{ImUserId:'another-user'},{ImWssEndpoint:'another.invalid'},{ImApiEndpoint:'another.invalid'}])('rejects a verified identity/environment change atomically: %j',async change=>{
 const fetch=await setup();fetch.mockResolvedValueOnce(reply(change));
 await expect(client!.updateLoginCredentials({},next)).rejects.toMatchObject({code:'UNAUTHENTICATED'});
 expect(client!.getAuthCodeCredential().getLoginToken()).toBe(original.loginToken);
 expect((await client!.getIMCredentials()).imUserId).toBe('im-user');
});
it.each([{endUserId:'different'},{loginRegionId:'cn-shanghai'}])('rejects explicit owner/region change before calling the service: %j',async change=>{
 const fetch=await setup();await expect(client!.updateLoginCredentials({},{...next,...change})).rejects.toMatchObject({code:'UNAUTHENTICATED'});expect(fetch).toHaveBeenCalledTimes(1);
});
it('does not allow a late old login refresh to overwrite adopted credentials',async()=>{
 await setup();let finish!:(token:string)=>void;
 client!.getAuthCodeCredential().setLoginTokenRefresher(()=>new Promise(resolve=>{finish=resolve;}));
 const old=client!.getAuthCodeCredential().refresh({});await client!.updateLoginCredentials({},next);finish('late-old-token');await old;
 expect(client!.getAuthCodeCredential().getLoginToken()).toBe(next.loginToken);
});
it('does not adopt a response after Client.close',async()=>{
 const fetch=await setup();let finish!:(response:Response)=>void;
 fetch.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
 const pending=client!.updateLoginCredentials({},next);const checked=expect(pending).rejects.toMatchObject({code:'CLIENT_CLOSED'});
 await vi.waitFor(()=>expect(finish).toBeDefined());await client!.close();finish(reply());await checked;
});
it('rejects concurrent rotation instead of accumulating an unbounded queue',async()=>{
 const fetch=await setup();let finish!:(response:Response)=>void;fetch.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
 const first=client!.updateLoginCredentials({},next);await vi.waitFor(()=>expect(finish).toBeDefined());
 await expect(client!.updateLoginCredentials({},{...next,loginToken:'third'})).rejects.toMatchObject({code:'CONFLICT'});finish(reply());await first;
});
it('never adopts a cancelled late candidate',async()=>{
 const fetch=await setup();let finish!:(response:Response)=>void;fetch.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
 const controller=new AbortController(),task=client!.updateLoginCredentials({signal:controller.signal},next);
 const checked=expect(task).rejects.toMatchObject({code:'CANCELLED'});await vi.waitFor(()=>expect(finish).toBeDefined());controller.abort();await checked;finish(reply());await Promise.resolve();
 expect(client!.getAuthCodeCredential().getLoginToken()).toBe(original.loginToken);
});

it.each(['resolves','rejects'])('uses current credentials when a late old IM exchange %s after rotation',async outcome=>{
 const fetch=await setup();fetch.mockResolvedValueOnce(reply({ExpireSeconds:undefined}));
 // 先使旧缓存过期，再产生一个仍在途的旧换票。
 vi.spyOn(Date,'now').mockReturnValue(Date.now()+601000);
 let finish!:(response:Response)=>void,fail!:(error:Error)=>void;
 await client!.getIMCredentials();fetch.mockImplementationOnce(()=>new Promise((resolve,reject)=>{finish=resolve;fail=reject;}));
 const old=client!.getIMCredentials();const checked=expect(old).resolves.toMatchObject({token:'new-im',imUserId:'im-user'});await vi.waitFor(()=>expect(finish).toBeDefined());
 fetch.mockResolvedValueOnce(reply({Token:'new-im'}));await client!.updateLoginCredentials({},next);if(outcome==='resolves')finish(reply({ImUserId:'old-late-owner'}));else fail(Error('old request failed'));await checked;
 expect((await client!.getIMCredentials()).token).toBe('new-im');
});
it('does not expose upstream error bodies through the public credential update failure',async()=>{
 const fetch=await setup();fetch.mockRejectedValueOnce(Error('raw confidential upstream response'));
 await expect(client!.updateLoginCredentials({},next)).rejects.toMatchObject({code:'SYNC_NOT_READY',retryable:true,message:'Credential verification is temporarily unavailable'});
 expect(client!.getAuthCodeCredential().getLoginToken()).toBe(original.loginToken);
});

it('aborts the actual non-shared verification request when its caller cancels',async()=>{
 const fetch=await setup();let signal!:AbortSignal;
 fetch.mockImplementationOnce(async(_url:any,init:any)=>{signal=init.signal;return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true}));});
 const controller=new AbortController(),task=client!.updateLoginCredentials({signal:controller.signal},next),checked=expect(task).rejects.toMatchObject({code:'CANCELLED'});
 await vi.waitFor(()=>expect(signal).toBeDefined());controller.abort();await checked;expect(signal.aborted).toBe(true);expect(client!.getAuthCodeCredential().getLoginToken()).toBe(original.loginToken);
});

it('shares the original timeout between first-owner authentication and candidate verification',async()=>{
 vi.useFakeTimers({toFake:['Date']});let calls=0;
 vi.spyOn(AnonymousClient.prototype,'doAnonymousRPC').mockImplementation(async(ctx)=>{
  calls++;if(calls===1)vi.setSystemTime(Date.now()+600);else expect(ctx.timeout).toBe(400);
  return {TokenInfo:{Token:'synthetic-im',ImUserId:'im-user',ImApiEndpoint:'api.invalid',ImWssEndpoint:'ws.invalid',ExpireSeconds:600}};
 });
 client=Client.create(original,{clientId:'synthetic'});await client.updateLoginCredentials({timeout:1000},next);expect(calls).toBe(2);
});

it('does not adopt a candidate after an earlier in-flight exchange invalidates the owner',async()=>{
 const fetch=await setup();vi.spyOn(Date,'now').mockReturnValue(Date.now()+601000);
 let finishOld!:(response:Response)=>void,finishCandidate!:(response:Response)=>void;
 fetch.mockImplementationOnce(()=>new Promise(resolve=>{finishOld=resolve;}));
 const old=client!.getIMCredentials(),oldRejected=expect(old).rejects.toMatchObject({code:'UNAUTHENTICATED'});await vi.waitFor(()=>expect(finishOld).toBeDefined());
 fetch.mockImplementationOnce(()=>new Promise(resolve=>{finishCandidate=resolve;}));
 const candidate=client!.updateLoginCredentials({},next),candidateRejected=expect(candidate).rejects.toMatchObject({code:'UNAUTHENTICATED'});await vi.waitFor(()=>expect(finishCandidate).toBeDefined());
 finishOld(reply({ImUserId:'different-owner'}));await oldRejected;finishCandidate(reply());await candidateRejected;
 expect(client!.getAuthCodeCredential().getLoginToken()).toBe(original.loginToken);await expect(client!.getIMCredentials()).rejects.toMatchObject({code:'UNAUTHENTICATED'});
});
