import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error standalone server is an ESM runtime module
import { createPasswordAuthService as makeAuthService } from '../../scripts/password-auth-service.mjs';

const handles: any[] = [];
function createPasswordAuthService(options: any) { const handle = makeAuthService(options); handles.push(handle); return handle; }
const input = { loginIdentifier: 'tenant', endUserId: 'alice', password: ' exact password ' };
const untrustedHeaders: Record<string, string>[] = [
  { origin: 'https://attacker.invalid' }, { host: 'attacker.invalid:3016' },
  { 'sec-fetch-site': 'cross-site' }, { 'x-demo-request': 'config-v1' },
];
const result = { clientId: 'agent-shell', credentials: { loginToken: 'fixture-token', sessionId: 'fixture-session', endUserId: 'alice', loginRegionId: '' },
  snapshot: { status: 'authenticated', isLoggedIn: true, hasLogin: true, hasSession: false, isPersonal: false,
    accountId: 'acct_fixture', aliUid: '100', wyId: 'wy-alice', endUserId: 'alice', issuer: 'https://appstream-center.cn-shanghai.aliyuncs.com',
    credentialStorage: 'processMemory', credentialOwnership: 'application', tokenObtainedAt: 1, loginType: 'enterpriseSso', loginIdentifier: 'tenant' } };
const nonceCookies = new Map<string, string>();
function request(path: string, method = 'GET', headers: Record<string, string> = {}, body = '{}') {
  const req = Readable.from(method === 'GET' ? [] : [body]) as any;
  Object.assign(req, { url: path, method, socket: { remoteAddress: '127.0.0.1' }, headers: {
    cookie: nonceCookies.get(headers['x-demo-nonce']), host: '127.0.0.1:3016', origin: 'http://127.0.0.1:3016', 'sec-fetch-site': 'same-origin',
    'x-demo-request': method === 'GET' ? 'password-config-v1' : 'password-v1', ...headers,
  } });
  const res = new EventEmitter() as any;
  Object.assign(res, { status: 0, body: null, headers: {}, writableEnded: false, destroyed: false });
  res.setHeader = (key: string, value: string) => { res.headers[key] = value; };
  res.writeHead = (status: number, next: object) => { res.status = status; Object.assign(res.headers, next); };
  res.end = (value: string) => { res.body = JSON.parse(value); res.writableEnded = true; res.emit('finish'); };
  return { req, res };
}
async function config(handle: any) {
  const { req, res } = request('/api/auth/config'); expect(await handle(req, res)).toBe(true);
  cookies.set(handle, String(res.headers['Set-Cookie']).split(';')[0]); nonceCookies.set(res.body.nonce, cookies.get(handle)); return res;
}
const cookies = new WeakMap();
async function signIn(handle: any, nonce: string, body: object = input, headers: Record<string, string> = {}) {
  const { req, res } = request('/api/auth/password', 'POST', { cookie: cookies.get(handle), 'x-demo-nonce': nonce, 'content-type': 'application/json', ...headers }, JSON.stringify(body));
  expect(await handle(req, res)).toBe(true); return res;
}
afterEach(() => { handles.splice(0).forEach(h => h.close()); vi.useRealTimers(); });

describe('loopback password authentication boundary', () => {
  it('restores only its cookie session, rejects foreign requests and revokes it on logout', async () => {
    const handle = createPasswordAuthService({ authenticate: async () => result }), state = await config(handle);
    await signIn(handle, state.body.nonce);
    const call = async (path: string, marker: string, method = 'GET', extra = {}) => {
      const { req, res } = request(path, method, { 'x-demo-request': marker, 'x-demo-nonce': state.body.nonce, ...extra });
      await handle(req, res); return res;
    };
    const restored = await call('/api/auth/session', 'session-v1');
    expect(restored.body).toMatchObject({ authenticated: true, result: { snapshot: { credentialStorage: 'file', credentialOwnership: 'application' } } });
    expect(restored.headers['Cache-Control']).toBe('no-store');
    expect((await call('/api/auth/session', 'session-v1', 'GET', { cookie: '' })).body).toEqual({ authenticated: false });
    expect((await call('/api/auth/session', 'session-v1', 'GET', { origin: 'https://foreign.invalid' })).status).toBe(403);
    expect((await call('/api/auth/logout', 'logout-v1', 'POST')).body).toEqual({ signedOut: true });
    expect((await call('/api/auth/session', 'session-v1')).body).toEqual({ authenticated: false });
    const otherHost = createPasswordAuthService({ authenticate: async () => result }), other = await config(otherHost);
    const { req, res } = request('/api/auth/session', 'GET', { 'x-demo-request': 'session-v1', 'x-demo-nonce': other.body.nonce, cookie: cookies.get(handle) });
    await otherHost(req, res); expect(res.body).toEqual({ authenticated: false });
  });
  it('logout fences an upstream password success already in flight', async () => {
    let finish!: (v: typeof result) => void;
    const handle = createPasswordAuthService({ authenticate: () => new Promise(resolve => { finish = resolve; }) }), state = await config(handle);
    const pending = signIn(handle, state.body.nonce);
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    const { req, res } = request('/api/auth/logout', 'POST', { 'x-demo-request': 'logout-v1', 'x-demo-nonce': state.body.nonce });
    await handle(req, res); finish(result);
    expect((await pending).body.code).toBe('AUTH_OPERATION_NOT_ALLOWED');
    const get = request('/api/auth/session', 'GET', { 'x-demo-request': 'session-v1', 'x-demo-nonce': state.body.nonce });
    await handle(get.req, get.res); expect(get.res.body).toEqual({ authenticated: false });
  });
  it('provides password-mode config without AK/SK lookup or target preselection', async () => {
    const handle = createPasswordAuthService({ authenticate: vi.fn() });
    const res = await config(handle);
    expect(res.status).toBe(200); expect(res.body).toMatchObject({ enabled: true, mode: 'enterprisePassword', clientId: 'agent-shell' });
    expect(res.body.nonce).toMatch(/^[0-9a-f]{64}$/); expect(res.body).not.toHaveProperty('endUserId');
    expect(res.headers['Cache-Control']).toBe('no-store'); expect(res.headers).not.toHaveProperty('Access-Control-Allow-Origin');
  });
  it('passes the three typed credentials to the provider and returns only approved fields', async () => {
    let seenPassword = '';
    const authenticate = vi.fn(async (value: typeof input, _options: { signal: AbortSignal; deadlineAt: number }) => { seenPassword = value.password; return { ...result, password: 'must-not-return', raw: 'must-not-return', snapshot: { ...result.snapshot, raw: 'must-not-return' } }; });
    const handle = createPasswordAuthService({ authenticate });
    const state = await config(handle), res = await signIn(handle, state.body.nonce);
    expect(res.status).toBe(200); expect(seenPassword).toBe(input.password);
    expect(res.body).toEqual({ ...result, snapshot: { ...result.snapshot, credentialStorage: 'file', credentialOwnership: 'application' } }); expect(JSON.stringify(res.body)).not.toContain('must-not-return');
    expect(authenticate.mock.calls[0][0].password).toBe('');
    expect(authenticate.mock.calls[0][1]).toMatchObject({ deadlineAt: expect.any(Number), signal: expect.any(AbortSignal) });
  });
  it.each(untrustedHeaders)('rejects untrusted config context %j', async headers => {
    const authenticate = vi.fn(), handle = createPasswordAuthService({ authenticate });
    const { req, res } = request('/api/auth/config', 'GET', headers);
    await handle(req, res); expect(res.status).toBe(403); expect(authenticate).not.toHaveBeenCalled();
  });
  it('requires loopback socket, exact nonce and the password request marker', async () => {
    const authenticate = vi.fn(), handle = createPasswordAuthService({ authenticate });
    const state = await config(handle);
    expect((await signIn(handle, '')).status).toBe(403);
    expect((await signIn(handle, state.body.nonce, input, { 'x-demo-request': 'auth-code-v1' })).status).toBe(403);
    const { req, res } = request('/api/auth/config'); req.socket.remoteAddress = '192.0.2.1';
    await handle(req, res); expect(res.status).toBe(403); expect(authenticate).not.toHaveBeenCalled();
  });
  it('accepts an ordinary same-origin browser GET without Origin', async () => {
    const handle = createPasswordAuthService({ authenticate: vi.fn() });
    const { req, res } = request('/api/auth/config'); delete req.headers.origin;
    await handle(req, res); expect(res.status).toBe(200);
  });
  it('rejects unknown fields, invalid values and oversized request bodies before provider calls', async () => {
    const authenticate = vi.fn(), handle = createPasswordAuthService({ authenticate });
    const state = await config(handle);
    for (const value of [{ ...input, endpoint: 'https://attacker.invalid' }, { ...input, clientId: 'different' },
      { ...input, password: '' }, { ...input, endUserId: 'bad\nname' }, { ...input, loginIdentifier: '中'.repeat(86) }]) {
      expect((await signIn(handle, state.body.nonce, value)).status).toBe(400);
    }
    expect((await signIn(handle, state.body.nonce, input, { 'content-length': '32769' })).status).toBe(413);
    const { req, res } = request('/api/auth/password', 'POST', { 'x-demo-nonce': state.body.nonce, 'content-type': 'application/json' }, ' '.repeat(32769));
    await handle(req, res); expect(res.status).toBe(400); expect(authenticate).not.toHaveBeenCalled();
  });
  it('never acts as an arbitrary proxy or accepts the old AK endpoint', async () => {
    const handle = createPasswordAuthService({ authenticate: vi.fn() });
    for (const path of ['/api/auth-code', '/api/anything']) {
      const { req, res } = request(path); expect(await handle(req, res)).toBe(false);
    }
  });
  it.each(['a string', 1, null, []])('rejects JSON primitive/array %j without a cleanup failure', async body => {
    const authenticate = vi.fn(), handle = createPasswordAuthService({ authenticate });
    const state = await config(handle);
    const { req, res } = request('/api/auth/password', 'POST', { 'x-demo-nonce': state.body.nonce, 'content-type': 'application/json' }, JSON.stringify(body));
    await expect(handle(req, res)).resolves.toBe(true);
    expect(res.status).toBe(400); expect(authenticate).not.toHaveBeenCalled();
  });
  it('returns closed redacted errors and enforces the retry gap', async () => {
    const authenticate = vi.fn(async () => { throw Object.assign(new Error('private original provider body'), { code: 'NOT_SAFE', rawBody: 'private-token' }); });
    const handle = createPasswordAuthService({ authenticate }), state = await config(handle);
    expect((await signIn(handle, state.body.nonce)).body).toEqual({ kind: 'auth', code: 'AUTH_SERVICE_UNAVAILABLE', retryable: true });
    expect((await signIn(handle, state.body.nonce)).body).toEqual({ kind: 'auth', code: 'AUTH_RATE_LIMITED', retryable: true });
    expect(authenticate).toHaveBeenCalledOnce();
  });
  it('preserves only safe provider errors even when retryability is spoofed', async () => {
    const handle = createPasswordAuthService({ authenticate: async () => { throw { kind: 'auth', code: 'AUTH_ACCOUNT_LOCKED', retryable: true, password: 'private' }; } });
    const state = await config(handle);
    expect((await signIn(handle, state.body.nonce)).body).toEqual({ kind: 'auth', code: 'AUTH_ACCOUNT_LOCKED', retryable: false });
  });
  it('rejects malformed successful provider data rather than publishing a fake session', async () => {
    const handle = createPasswordAuthService({ authenticate: async () => ({ ...result, snapshot: { ...result.snapshot, wyId: '' } }) });
    const state = await config(handle);
    expect((await signIn(handle, state.body.nonce)).body.code).toBe('AUTH_INVALID_RESPONSE');
  });
  it('allows one provider call at a time', async () => {
    let finish!: (value: typeof result) => void;
    const handle = createPasswordAuthService({ authenticate: () => new Promise(resolve => { finish = resolve; }) });
    const state = await config(handle), first = signIn(handle, state.body.nonce);
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    expect((await signIn(handle, state.body.nonce)).body.code).toBe('AUTH_LOGIN_IN_PROGRESS');
    finish(result); expect((await first).status).toBe(200);
  });
  it('uses one total deadline for stalled bodies without calling the provider', async () => {
    vi.useFakeTimers(); vi.setSystemTime(0);
    const authenticate = vi.fn(), handle = createPasswordAuthService({ authenticate });
    const state = await config(handle);
    const base = request('/api/auth/password', 'POST', { 'x-demo-nonce': state.body.nonce, 'content-type': 'application/json' });
    const req = new Readable({ read() {} }) as any;
    Object.assign(req, { url: base.req.url, method: base.req.method, headers: base.req.headers, socket: base.req.socket });
    const pending = handle(req, base.res);
    await vi.advanceTimersByTimeAsync(30_000); await pending;
    expect(base.res.status).toBe(504); expect(base.res.body.code).toBe('AUTH_REQUEST_TIMEOUT'); expect(authenticate).not.toHaveBeenCalled();
  });
  it('shares the body/provider deadline and lets timeout win synchronous cancellation', async () => {
    vi.useFakeTimers(); vi.setSystemTime(0);
    const authenticate = vi.fn((_value, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject({ kind: 'auth', code: 'AUTH_OPERATION_NOT_ALLOWED' }), { once: true });
    }));
    const handle = createPasswordAuthService({ authenticate }), state = await config(handle);
    const base = request('/api/auth/password', 'POST', { 'x-demo-nonce': state.body.nonce, 'content-type': 'application/json' });
    const req = new Readable({ read() {} }) as any;
    Object.assign(req, { url: base.req.url, method: base.req.method, headers: base.req.headers, socket: base.req.socket });
    const pending = handle(req, base.res);
    await vi.advanceTimersByTimeAsync(10_000); req.push(JSON.stringify(input)); req.push(null);
    await vi.waitFor(() => expect(authenticate).toHaveBeenCalledOnce());
    expect(authenticate.mock.calls[0][1].deadlineAt).toBe(30_000);
    await vi.advanceTimersByTimeAsync(30_000 - Date.now()); await pending;
    expect(base.res.status).toBe(504); expect(base.res.body.code).toBe('AUTH_REQUEST_TIMEOUT');
  });
  it('cancels the provider and suppresses its response after client disconnect', async () => {
    let finish!: (value: typeof result) => void; let signal!: AbortSignal;
    const handle = createPasswordAuthService({ authenticate: (_input: unknown, options: { signal: AbortSignal }) => {
      signal = options.signal; return new Promise(resolve => { finish = resolve; });
    } });
    const state = await config(handle);
    const { req, res } = request('/api/auth/password', 'POST', { 'x-demo-nonce': state.body.nonce, 'content-type': 'application/json' }, JSON.stringify(input));
    const pending = handle(req, res); await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    res.destroyed = true; res.emit('close'); await pending;
    expect(signal.aborted).toBe(true); finish(result); await Promise.resolve(); expect(res.status).toBe(0);
  });
});
