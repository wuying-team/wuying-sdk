import { afterEach, expect, it, vi } from 'vitest';
import { Client } from './client';

const seed = { organizationId: 'ORG12345', username: 'user', password: ' secret+密码& ' };
const clients: Client[] = [];
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
function client(options = seed) {
  const c = new Client(options, { clientId: 'fixture', logger }); clients.push(c); return c;
}
afterEach(async () => { await Promise.all(clients.splice(0).map(c => c.close())); Client.resetInstance(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function mock(reply: object, status = 200) {
  const requests: {url: string; params: URLSearchParams; options: RequestInit}[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    const params = new URLSearchParams(options.body); requests.push({ url: String(url), params, options });
    return new Response(JSON.stringify(params.get('Action') === 'RefreshLoginToken' ? { LoginToken: 'rotated' } :
      params.get('Action') === 'ConsumerUserGetExtToken' ? { TokenInfo: { Token: 'im', ImUserId: 'im-user', ExpireSeconds: 600, ImApiEndpoint: 'https://im.example', ImWssEndpoint: 'wss://im.example' } } : reply), { status });
  })); return requests;
}
it('logs in once, shares the tuple with IM and cloud, and rotates without resending password', async () => {
  const requests = mock({ SessionId: 'session', EndUserId: 'canonical-user', LoginToken: 'login', NextStage: '' });
  const c = client({ ...seed, loginRegionId: 'cn-shanghai' } as typeof seed);
  const cred = c.getAuthCodeCredential();
  await Promise.all([cred.waitForReady({}), cred.waitForReady({}), c.getIMCredentials({})]);
  await cred.refresh({});
  await c.start({}, { regionId: 'cn-hangzhou', desktopIds: ['desktop'] }).catch(() => {});
  expect(requests.filter(r => r.params.get('Action') === 'GetLoginToken')).toHaveLength(1);
  expect(Object.fromEntries(requests[0].params)).toMatchObject({ Action: 'GetLoginToken', Version: '2021-02-20', ClientId: 'fixture', LoginIdentifier: seed.organizationId, EndUserId: seed.username, Password: seed.password, CurrentStage: 'ADPassword', RegionId: 'cn-shanghai' });
  expect(requests[0].url).not.toContain('Password'); expect(requests[0].options.redirect).toBe('error');
  for (const r of requests.slice(1)) { expect(r.params.has('Password')).toBe(false); expect(r.params.has('LoginIdentifier')).toBe(false); }
  expect(cred.getLoginToken()).toBe('rotated'); expect(cred.getEndUserId()).toBe('canonical-user');
  expect(requests.find(r => r.params.get('Action') === 'StartDesktops')?.params.get('LoginToken')).toBe('rotated');
  expect(JSON.stringify(Object.values(logger).flatMap(fn => fn.mock.calls))).not.toContain(seed.password);
});
it.each(['MFAVerify', 'ChangePassword', 'SSO', 42])('rejects intermediate token and never continues for stage %s', async NextStage => {
  const requests = mock({ SessionId: 'session', EndUserId: 'user', LoginToken: 'intermediate', NextStage });
  const c = client();
  await expect(c.getIMCredentials({})).rejects.toMatchObject({ code: 'LOGIN_CHALLENGE_REQUIRED' });
  await expect(c.start({}, { regionId: 'cn-hangzhou', desktopIds: ['a'] })).rejects.toMatchObject({ code: 'LOGIN_CHALLENGE_REQUIRED' });
  expect(c.getAuthCodeCredential().getLoginToken()).toBe('');
  await expect(c.getAuthCodeCredential().refresh({})).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  expect(requests).toHaveLength(1);
});
it.each([{ Code: 'WrongPassword', Message: seed.password }, { LoginToken: 'incomplete' }, { NextStage: {} }])('fails closed without password retry or raw remote text', async reply => {
  const requests = mock(reply); const cred = client().getAuthCodeCredential();
  await expect(cred.waitForReady({})).rejects.not.toThrow(seed.password);
  await expect(cred.refresh({})).rejects.toThrow(); expect(requests).toHaveLength(1);
});
it('cancels the pending password request on close and fences late success', async () => {
  let complete!: (v: Response) => void; let signal: AbortSignal | undefined;
  vi.stubGlobal('fetch', vi.fn((_url, opts) => { signal = opts.signal; return new Promise<Response>(resolve => { complete = resolve; }); }));
  const c = client(); const cred = c.getAuthCodeCredential();
  await vi.waitFor(() => expect(complete).toBeTypeOf('function'));
  await c.close(); expect(signal?.aborted).toBe(true);
  complete(new Response(JSON.stringify({ SessionId: 's', EndUserId: 'u', LoginToken: 'late' })));
  await expect(cred.waitForReady({})).rejects.toThrow(); expect(cred.getLoginToken()).toBe('');
});
it('rejects incomplete/mixed credentials and insecure password endpoints before a request', () => {
  const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
  for (const options of [{ organizationId: 'org' }, { ...seed, password: '' }, { ...seed, authCode: 'a' }, { ...seed, loginToken: 'l' }, { ...seed, accessKeyID: 'a', accessKeySecret: 's' }])
    expect(() => client(options as typeof seed)).toThrow();
  expect(() => new Client(seed, { appStreamEndpoint: 'http://localhost:1234' })).toThrow();
  expect(fetch).not.toHaveBeenCalled();
});
