import { describe, expect, it, vi } from 'vitest';
vi.mock('../sdk/sdk-bridge', () => ({ configureSDK: vi.fn(), disconnectSDK: vi.fn(),
  getSDKConnectionSnapshot: vi.fn(), UNHANDLED: Symbol('unhandled') }));
import { parseAuthSessionSnapshot, shouldWarnCredentialNotPersisted } from '../../.cache/shell/src/lib/auth-client';
import { BrowserAuthHost } from './auth';

const input = { loginIdentifier: 'test-org', endUserId: 'test-user', password: ' password with spaces ' };
const proof = { status: 'authenticated', isLoggedIn: true, hasLogin: true, hasSession: false,
  isPersonal: false, accountId: 'acct_test', aliUid: 'test-tenant', wyId: 'test-wy-user',
  issuer: 'https://appstream-center.cn-shanghai.aliyuncs.com', endUserId: input.endUserId,
  displayName: 'Test User', loginType: 'enterpriseSso', credentialStorage: 'file', credentialOwnership: 'application' };
const config = { mode: 'enterprisePassword', clientId: 'agent-shell', nonce: 'test-nonce' };
const receipt = { clientId: 'agent-shell', credentials: { loginToken: 'test-token', sessionId: 'test-session',
  endUserId: input.endUserId, loginRegionId: '' }, snapshot: proof };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
function setup() {
  const state = { status: 'disconnected' as 'disconnected' | 'authenticated', authEpoch: 0, generation: 0,
    runtimeId: undefined, runtimes: [], agents: [] };
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json(config)).mockResolvedValueOnce(json(receipt)).mockImplementation(async url => {
    if (url === '/api/auth/config') return json(config);
    if (url === '/api/auth/logout') return json({ signedOut: true });
    throw Error('unexpected request');
  });
  const configure = vi.fn().mockImplementation(async () => { state.status = 'authenticated'; state.authEpoch++; });
  const disconnect = vi.fn().mockImplementation(async () => { state.status = 'disconnected'; state.authEpoch++; });
  const publish = vi.fn(), navigate = vi.fn();
  const host = new BrowserAuthHost({ fetch, configure, disconnect, snapshot: () => state, publish, navigate });
  return { host, state, fetch, configure, disconnect, publish, navigate };
}
describe('unchanged native AuthProvider command compatibility', () => {
  it('coalesces reload restoration and uses the original file credential contract', async () => {
    const s = setup();
    s.fetch.mockReset().mockResolvedValueOnce(json(config)).mockResolvedValueOnce(json({ authenticated: true, result: receipt }));
    const [a, b] = await Promise.all([s.host.getSession(), s.host.invoke('get_auth_session')]);
    expect(a).toEqual(b); expect(s.configure).toHaveBeenCalledOnce(); expect(s.fetch).toHaveBeenCalledTimes(2);
    expect(a.isLoggedIn).toBe(true); expect(shouldWarnCredentialNotPersisted(a)).toBe(false);
    expect(JSON.stringify(a)).not.toContain('test-token');
    await s.host.getSession(); expect(s.fetch).toHaveBeenCalledTimes(2);
  });
  it('never restores a principal before SDK validation succeeds', async () => {
    const s = setup();
    s.fetch.mockReset().mockResolvedValueOnce(json(config)).mockResolvedValueOnce(json({ authenticated: true, result: receipt }));
    s.configure.mockRejectedValueOnce({ code: 'UNAUTHENTICATED' });
    expect((await s.host.getSession()).isLoggedIn).toBe(false);
    expect(s.publish).not.toHaveBeenCalled(); expect(s.disconnect).toHaveBeenCalledOnce();
  });
  it('retains the signed-out form for absent or expired application sessions', async () => {
    const s = setup();
    s.fetch.mockReset().mockResolvedValueOnce(json(config)).mockResolvedValueOnce(json({ authenticated: false }));
    expect((await s.host.getSession()).isLoggedIn).toBe(false); expect(s.configure).not.toHaveBeenCalled();
    await s.host.getSession(); expect(s.fetch).toHaveBeenCalledTimes(2);
  });
  it('fences a late restore result after explicit signout', async () => {
    const s = setup(); let finish!: (value: Response) => void;
    s.fetch.mockReset().mockResolvedValueOnce(json(config))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(json(config)).mockResolvedValueOnce(json({ signedOut: true }));
    const restore = s.host.getSession();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    await s.host.signOut(); finish(json({ authenticated: true, result: receipt }));
    expect((await restore).isLoggedIn).toBe(false); expect(s.configure).not.toHaveBeenCalled();
  });
  it('does not report successful signout when application revocation fails', async () => {
    const s = setup(); await s.host.signIn(input);
    s.fetch.mockReset().mockResolvedValueOnce(json(config)).mockResolvedValueOnce(json({}, 503));
    await expect(s.host.signOut()).rejects.toMatchObject({ code: 'AUTH_SERVICE_UNAVAILABLE' });
    expect(s.host.session().isLoggedIn).toBe(false); expect(s.navigate).toHaveBeenLastCalledWith(true);
    await expect(s.host.getSession()).rejects.toMatchObject({ code: 'AUTH_SERVICE_UNAVAILABLE' });
  });
  it('returns a genuine signed-out shape before provider verification', () => {
    const { host } = setup();
    expect(parseAuthSessionSnapshot(host.session())).toMatchObject({ status: 'signedOut', authEpoch: 0 });
    expect(host.session()).not.toHaveProperty('aliUid');
  });
  it('imports verified credentials with the original client ID and preserves password bytes', async () => {
    const s = setup();
    const session = await s.host.invoke('sign_in_with_enterprise_password', input);
    expect(parseAuthSessionSnapshot(session)).toMatchObject({ ...proof, authEpoch: 1 });
    expect(s.configure).toHaveBeenCalledWith(receipt.credentials, 'agent-shell');
    expect(JSON.parse(String(s.fetch.mock.calls[1][1]?.body))).toEqual(input);
    expect(JSON.stringify(session)).not.toContain('test-token');
    expect(JSON.stringify(session)).not.toContain(input.password);
    expect(s.navigate).toHaveBeenCalledWith(true);
  });
  it('rejects unverified native claims instead of inventing principal fields', async () => {
    const s = setup();
    s.fetch.mockReset().mockResolvedValueOnce(json(config)).mockResolvedValueOnce(json({ ...receipt,
      snapshot: { ...proof, wyId: undefined } }));
    await expect(s.host.signIn(input)).rejects.toMatchObject({ kind: 'auth' });
    expect(s.configure).not.toHaveBeenCalled();
    expect(s.host.session().isLoggedIn).toBe(false);
  });
  it('passes a provider closed auth error to the original error renderer without its message', async () => {
    const s = setup();
    s.fetch.mockReset().mockResolvedValueOnce(json(config)).mockResolvedValueOnce(json({
      kind: 'auth', code: 'AUTH_MFA_REQUIRED', retryable: false, message: 'untrusted provider body' }, 403));
    await expect(s.host.signIn(input)).rejects.toEqual({ kind: 'auth', code: 'AUTH_MFA_REQUIRED', retryable: false });
    expect(s.configure).not.toHaveBeenCalled();
  });
  it('returns a native signed-out receipt and discards identity after disconnect', async () => {
    const s = setup(); await s.host.signIn(input);
    const session = await s.host.invoke('sign_out');
    expect(parseAuthSessionSnapshot(session)).toMatchObject({ status: 'signedOut', isLoggedIn: false });
    expect(session).not.toHaveProperty('accountId');
    expect(s.navigate).toHaveBeenLastCalledWith(false);
  });
  it('fences a late password response after sign-out before SDK import', async () => {
    const s = setup(); let finish!: (r: Response) => void;
    s.fetch.mockReset().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(json(config)).mockResolvedValueOnce(json({signedOut:true}));
    const pending = s.host.signIn(input);
    await s.host.signOut(); finish(json(config));
    await expect(pending).rejects.toMatchObject({ code: 'AUTH_OPERATION_NOT_ALLOWED' });
    expect(s.configure).not.toHaveBeenCalled();
    expect(s.host.session().isLoggedIn).toBe(false);
  });
});
