import { afterEach, describe, expect, it, vi } from 'vitest';
import { Authentication } from '../../auth/business-authentication';
import { Client } from './test-client';
const login = { loginToken: 'login-secret', sessionId: 'session', endUserId: 'user' };
const config = { clientId: 'client' };
const token = (extra = {}) => ({ TokenInfo: { Token: 'im-secret', ImUserId: 'im-user', ImApiEndpoint: 'im.example.com', ImWssEndpoint: 'ws.example.com', ExpireSeconds: 600, ...extra } });
const response = (body: unknown) => new Response(JSON.stringify(body));
const cleanups: (() => unknown)[] = [];
afterEach(() => { cleanups.splice(0).forEach(f => f()); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });
function authentication(options: ConstructorParameters<typeof Authentication>[0] = login) { const a = new Authentication(options, config); cleanups.push(() => a.close()); return a; }
function requests(handler: (params: URLSearchParams, options: RequestInit) => Response | Promise<Response>) {
  const fetch = vi.fn(async (_url: string, options: RequestInit) => handler(new URLSearchParams(options.body as string), options));
  vi.stubGlobal('fetch', fetch); return fetch;
}
describe('production authentication', () => {
  it('exchanges an imported login once for concurrent requests and caches only in memory', async () => {
    const fetch = requests(p => { expect(p.get('Action')).toBe('ConsumerUserGetExtToken'); expect(p.get('LoginToken')).toBe('login-secret'); expect(p.get('SessionId')).toBe('session'); expect(p.get('ClientId')).toBe('client'); return response(token()); });
    const a = authentication(); const [one, two] = await Promise.all([a.getIMCredentials(), a.getIMCredentials()]);
    expect(fetch).toHaveBeenCalledTimes(1); expect(one).not.toBe(two); expect(one.imWssEndpoint).toBe('wss://ws.example.com');
    one.token = 'mutated'; expect((await a.getIMCredentials()).token).toBe('im-secret'); expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('uses GetStsToken and RefreshLoginToken before IM exchange for authCode', async () => {
    const actions: string[] = [];
    requests(p => {
      const action = p.get('Action')!; actions.push(action);
      if (action === 'GetStsToken') return response({ StsTokenModel: { SessionId: 'session', EndUserId: 'user', LoginToken: 'initial' } });
      if (action === 'RefreshLoginToken') { expect(p.get('LoginToken')).toBe('initial'); return response({ LoginToken: 'refreshed' }); }
      expect(p.get('LoginToken')).toBe('refreshed'); return response(token());
    });
    await authentication({ authCode: 'code' }).getIMCredentials();
    expect(actions).toEqual(['GetStsToken', 'RefreshLoginToken', 'ConsumerUserGetExtToken']);
  });
  it('retries failed authentication without leaking the CloudAPI response', async () => {
    let count = 0; requests(() => response(++count === 1 ? { Code: 'Denied', Message: 'login-secret im-secret' } : token()));
    const a = authentication();
    await expect(a.getIMCredentials()).rejects.toMatchObject({ code: 'UNAUTHENTICATED', message: 'Login or IM credential exchange failed' });
    expect((await a.getIMCredentials()).token).toBe('im-secret');
  });
  it('refreshes login on demand and exchanges the refreshed value', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); const actions: string[] = [];
    requests(p => { const action = p.get('Action')!; actions.push(action); if (action === 'RefreshLoginToken') return response({ LoginToken: 'refreshed' }); if (actions.length > 1) expect(p.get('LoginToken')).toBe('refreshed'); return response(token()); });
    const a = authentication(); await a.getIMCredentials(); vi.setSystemTime(Date.now() + 31 * 60_000); await a.getIMCredentials();
    expect(actions).toEqual(['ConsumerUserGetExtToken', 'RefreshLoginToken', 'ConsumerUserGetExtToken']);
  });
  it('does not cache credentials with an unknown expiry', async () => {
    const fetch = requests(() => response(token({ ExpireSeconds: undefined }))); const a = authentication();
    await a.getIMCredentials(); await a.getIMCredentials(); expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('rejects identity changes permanently on the same Client', async () => {
    let count = 0; const fetch = requests(() => response(token({ ExpireSeconds: undefined, ImUserId: ++count === 1 ? 'first' : 'second' })));
    const a = authentication(); await a.getIMCredentials();
    await expect(a.getIMCredentials()).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await expect(a.getIMCredentials()).rejects.toMatchObject({ code: 'UNAUTHENTICATED' }); expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('close aborts an in-flight exchange and never accepts its late result', async () => {
    let signal!: AbortSignal; let finish!: (r: Response) => void;
    requests((_p, init) => { signal = init.signal!; return new Promise(r => { finish = r; }); });
    const a = authentication(); const pending = a.getIMCredentials(); void pending.catch(() => {});
    await vi.waitFor(() => expect(signal).toBeDefined()); a.close(); expect(signal.aborted).toBe(true);
    await expect(pending).rejects.toMatchObject({ code: 'CLIENT_CLOSED' }); finish(response(token()));
    await expect(a.getIMCredentials()).rejects.toMatchObject({ code: 'CLIENT_CLOSED' });
  });
  it('aborting one waiter does not cancel another caller sharing the exchange', async () => {
    let signal!: AbortSignal; let finish!: (r: Response) => void;
    requests((_p, init) => { signal = init.signal!; return new Promise(r => { finish = r; }); });
    const a = authentication(), abort = new AbortController(); const first = a.getIMCredentials(abort.signal); void first.catch(() => {}); const second = a.getIMCredentials();
    await vi.waitFor(() => expect(signal).toBeDefined()); abort.abort(); await expect(first).rejects.toMatchObject({ code: 'CANCELLED' }); expect(signal.aborted).toBe(false);
    finish(response(token())); expect((await second).imUserId).toBe('im-user');
  });
  it('rejects incomplete and credential-bearing endpoint responses', async () => {
    requests(() => response(token({ ImWssEndpoint: 'user:secret@ws.example.com' })));
    await expect(authentication().getIMCredentials()).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });
  it('new Client invokes real auth wiring, retries a failure, and still gates the missing data integration', async () => {
    let count = 0; const fetch = requests(() => response(++count === 1 ? { Code: 'Denied' } : { ...token(), Data: [], TotalCount: 0 }));
    const client = Client.create(login, config); cleanups.push(() => client.close());
    const manager = await client.buildRuntimeManager({}); expect(fetch).not.toHaveBeenCalled();
    await expect(manager.listRuntimes({})).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await expect(manager.listRuntimes({})).resolves.toEqual({items:[],nextCursor:null}); expect(fetch).toHaveBeenCalledTimes(3);
  });
});

it('does not redeem a consumed authCode again when the following refresh fails', async () => {
  const actions: string[] = []; let refreshes = 0;
  requests(p => {
    const action = p.get('Action')!; actions.push(action);
    if (action === 'GetStsToken') return response({ StsTokenModel: { SessionId: 's', EndUserId: 'u', LoginToken: 'staged' } });
    if (action === 'RefreshLoginToken') return response(++refreshes === 1 ? { Code: 'TemporaryFailure' } : { LoginToken: 'renewed' });
    return response(token());
  });
  const a = authentication({ authCode: 'one-shot' });
  await expect(a.getIMCredentials()).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  await a.getIMCredentials();
  expect(actions).toEqual(['GetStsToken', 'RefreshLoginToken', 'RefreshLoginToken', 'ConsumerUserGetExtToken']);
});

it.each(['timeout', 'close'])('aborts a blocked CloudAPI response body on %s and clears timers', async mode => {
  vi.useFakeTimers(); let bodyStarted = false; let signal!: AbortSignal;
  requests((_p, init) => {
    signal = init.signal!;
    return { ok: true, text: () => { bodyStarted = true; return new Promise<string>((_resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })); } } as Response;
  });
  const a = authentication(); const pending = a.getIMCredentials(); void pending.catch(() => {});
  await vi.waitFor(() => expect(bodyStarted).toBe(true));
  if (mode === 'close') a.close(); else await vi.advanceTimersByTimeAsync(30_001);
  await expect(pending).rejects.toMatchObject({ code: mode === 'close' ? 'CLIENT_CLOSED' : 'UNAUTHENTICATED' });
  expect(signal.aborted).toBe(true);
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(0));
});

 describe('authorized native runtime directory', () => {
  it('preserves cloud and local runtimes without provider filtering', async () => {
    requests(p => p.get('Action') === 'ConsumerUserGetExtToken' ? response(token()) : response({Data:[{RuntimeType:'CloudDesktop',AgentProvider:'OtherProvider',AliUid:'123',RuntimeId:'cloud',RuntimeResourceInfo:{ResourceName:'Cloud'}}, {RuntimeType:'LocalDesktop',AgentProvider:'AgenticComputer',AliUid:'123',RuntimeId:'r',AgentImId:'machine',RuntimeResourceInfo:{LocalDeviceName:'Local'}}],TotalCount:2}));
    expect(await authentication().directory()).toEqual({principal:{tenantId:'123',userId:'im-user'},machines:[{runtimeId:'cloud',target:undefined,name:'Cloud'},{runtimeId:'r',target:'machine',name:'Local'}]});
  });
  it('rejects mixed tenants and unsafe tenant numbers', async () => {
    let tenants: (string|number)[]=['123','456'];
    requests(p => p.get('Action') === 'ConsumerUserGetExtToken' ? response(token()) : response({Data:tenants.map((AliUid,i)=>({RuntimeType:'LocalDesktop',AgentProvider:'AgenticComputer',AliUid,RuntimeId:'r'+i,AgentImId:'machine'+i})),TotalCount:tenants.length}));
    await expect(authentication().directory()).rejects.toMatchObject({code:'FORBIDDEN'});
    tenants=[9007199254740992]; await expect(authentication().directory()).rejects.toMatchObject({code:'FORBIDDEN'});
  });
 });

it('follows NextToken even on short pages and does not send a provider filter', async()=>{
 let page=0; requests(p=>{
  if(p.get('Action')==='ConsumerUserGetExtToken')return response(token());
  expect(p.has('AgentProviderList.1')).toBe(false);
  page++;expect(p.get('NextToken')).toBe(page===1?null:'next');
  return response({Data:[{RuntimeId:'r'+page,AliUid:'123',RuntimeType:page===1?'CloudDesktop':'LocalDesktop'}],NextToken:page===1?'next':'',TotalCount:2});
 });
 expect((await authentication().directory()).machines.map(r=>r.runtimeId)).toEqual(['r1','r2']);expect(page).toBe(2);
});
