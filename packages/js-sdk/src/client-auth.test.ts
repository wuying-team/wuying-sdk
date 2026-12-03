import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { Client, type ClientOptions } from './client';
import { AnonymousClient } from './internal/integrate/cloudapi/anonymous-client';
import { AuthType } from './model/credential';
import { AuthChecker } from './internal/router/auth-checker';
import type { ServiceContainer } from './internal/container/container';
import { AuthCodeCredential } from './internal/auth/auth-code';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const login = { loginToken: 'test-login', sessionId: 'test-session', endUserId: 'test-user' };
let clients: Client[] = [];
let rpc: MockInstance<AnonymousClient['doAnonymousRPC']>;
function create(options: ClientOptions) {
  const client = new Client(options, { clientId: 'test-client', logger });
  clients.push(client);
  return client;
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request in auth test')));
  rpc = vi.spyOn(AnonymousClient.prototype, 'doAnonymousRPC').mockImplementation(async (_ctx, action) => {
    if (action === 'GetStsToken') return { StsTokenModel: { SessionId: 'old-session', EndUserId: 'old-user', LoginToken: 'old-login' } };
    if (action === 'RefreshLoginToken') return { LoginToken: 'refreshed-login' };
    if (action === 'ListAgentInstances') return { AgentInstances: [] };
    throw new Error(`Unexpected RPC ${action}`);
  });
});
afterEach(async () => {
  await Promise.all(clients.map(client => client.close()));
  clients = [];
  Client.resetInstance();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Client login initialization and downstream consumption', () => {
  it('imports LoginToken and preserves the legacy ready getter without any initial RPC', async () => {
    const cred = create({ ...login, authCode: 'ignored-code' }).getAuthCodeCredential();
    await cred.waitForReady({});
    expect(cred.type()).toBe(AuthType.LoginToken);
    expect(cred.getLoginToken()).toBe(login.loginToken);
    expect(cred.getSessionId()).toBe(login.sessionId);
    expect(cred.getEndUserId()).toBe(login.endUserId);
    expect(cred.getAuthCode()).toBe('');
    expect(rpc).not.toHaveBeenCalled();
    expect(cred.tokenInfo().expiresAt.getTime()).toBe(0);
    expect(cred.tokenInfo().loginTokenPrefix).toBe('[REDACTED]');
  });

  it('keeps GetStsToken then RefreshLoginToken for authCode', async () => {
    const cred = create({ authCode: 'old-code', loginToken: '  ' }).getAuthCodeCredential();
    await cred.waitForReady({});
    expect(cred.type()).toBe(AuthType.AuthCode);
    expect(rpc.mock.calls.map(call => call[1])).toEqual(['GetStsToken', 'RefreshLoginToken']);
    expect(rpc.mock.calls[0][3]).toMatchObject({ AuthCode: 'old-code', ClientId: 'test-client' });
    expect(rpc.mock.calls[1][3]).toMatchObject({ SessionId: 'old-session', EndUserId: 'old-user', LoginToken: 'old-login' });
    expect(cred.getLoginToken()).toBe('refreshed-login');
  });

  it.each([{}, { loginToken: 'x' }, { ...login, endUserId: '' }, { ...login, sessionId: ' ' }])('rejects incomplete credentials without starting a network request: %j', options => {
    expect(() => create(options)).toThrow();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('shares a refresh request and consumes the current token at the cloud route', async () => {
    const client = create({ ...login, loginRegionId: 'cn-hangzhou' });
    const cred = client.getAuthCodeCredential();
    await Promise.all([cred.refresh({}), cred.refresh({})]);
    expect(rpc.mock.calls.filter(call => call[1] === 'RefreshLoginToken')).toHaveLength(1);
    expect(rpc.mock.calls[0][3]).toMatchObject({ ClientId: 'test-client', SessionId: login.sessionId, EndUserId: login.endUserId, LoginToken: login.loginToken });
    const container = (client as unknown as { container: ServiceContainer }).container;
    await container.agentRoutes().getAgentList({}, 1, 20);
    const query = rpc.mock.calls.find(call => call[1] === 'ListAgentInstances')!;
    expect(query[3]).toMatchObject({ LoginToken: 'refreshed-login', SessionId: login.sessionId, LoginRegionId: 'cn-hangzhou', 'AuthUsers.1': login.endUserId });
  });

  it('refreshes on the existing schedule and does not fall back on failure', async () => {
    const cred = create({ ...login, authCode: 'never-use' }).getAuthCodeCredential();
    rpc.mockRejectedValue(new Error('refresh rejected'));
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
    expect(rpc.mock.calls.map(call => call[1])).toEqual(['RefreshLoginToken']);
    expect(cred.getLoginToken()).toBe(login.loginToken);
  });

  it.each(['login', 'authCode'] as const)('keeps the root %s login region on initial, cached and expired IM exchanges', async mode => {
    const initialRpc = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (...args) => {
      if (args[1] === 'ConsumerUserGetExtToken') return { TokenInfo: {
        Token: 'fixture-im', ImUserId: 'fixture-im-user', ExpireSeconds: 600,
        ImApiEndpoint: 'https://im.example.test', ImWssEndpoint: 'wss://im.example.test',
      } };
      return initialRpc(...args);
    });
    const client = create(mode === 'login'
      ? { ...login, loginRegionId: 'cn-hangzhou' }
      : { authCode: 'fixture-code', loginRegionId: 'cn-hangzhou' });
    await client.getIMCredentials();
    await client.getIMCredentials();
    expect(rpc.mock.calls.filter(call => call[1] === 'ConsumerUserGetExtToken').length).toBe(1);
    vi.setSystemTime(Date.now() + 11 * 60_000);
    await client.getIMCredentials();
    const exchanges = rpc.mock.calls.filter(call => call[1] === 'ConsumerUserGetExtToken');
    expect(exchanges.length).toBe(2);
    for (const call of exchanges) {
      expect(call[2]).toBe('2021-02-20');
      expect(call[3]).toMatchObject({ LoginRegionId: 'cn-hangzhou', ClientId: 'test-client', ClientType: '1' });
      expect(call[3]).not.toHaveProperty('PlatformId');
    }
    expect(rpc.mock.calls.filter(call => call[1] === 'GetStsToken').length).toBe(mode === 'login' ? 0 : 1);
  });

  it.each([undefined, ''])('does not infer a root IM login region: %s', async loginRegionId => {
    rpc.mockResolvedValue({ TokenInfo: {
      Token: 'fixture-im', ImUserId: 'fixture-im-user', ExpireSeconds: 600,
      ImApiEndpoint: 'https://im.example.test', ImWssEndpoint: 'wss://im.example.test',
    } });
    await create({ ...login, loginRegionId }).getIMCredentials();
    expect(rpc.mock.calls.length).toBe(1);
    expect(rpc.mock.calls[0][3]).not.toHaveProperty('LoginRegionId');
  });

  it('exchanges LoginToken for the new IM credential without constructing a native IM client', async () => {
    rpc.mockResolvedValue({ TokenInfo: { Token: 'im-only-token', ImUserId: 'im-user', ImApiEndpoint: 'https://im.example.test', ImWssEndpoint: 'wss://im.example.test', ExpireSeconds: 600 } });
    const client = create(login);
    const ticket = await client.getIMCredentials();
    expect(rpc.mock.calls.map(call => call[1])).toEqual(['ConsumerUserGetExtToken']);
    expect(ticket).toMatchObject({ token: 'im-only-token' });
    expect('imClient' in client).toBe(false);
  });

  it('propagates initial auth failure through ready', async () => {
    rpc.mockRejectedValue(new Error('initial failure'));
    const cred = create({ authCode: 'bad-code' }).getAuthCodeCredential();
    await expect(cred.waitForReady({})).rejects.toThrow('initial failure');
  });

  it('allows cancelling or timing out a ready wait without starting authentication', async () => {
    const cred = new AuthCodeCredential('', 'test-client', {} as AnonymousClient, logger);
    const controller = new AbortController();
    const aborted = expect(cred.waitForReady({ signal: controller.signal })).rejects.toThrow('aborted');
    controller.abort();
    await aborted;
    const timedOut = expect(cred.waitForReady({ timeout: 10 })).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(10);
    await timedOut;
    cred.dispose();
    expect(vi.getTimerCount()).toBe(0);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('does not write back a refresh that finishes after close', async () => {
    let finish!: (value: Record<string, unknown>) => void;
    let started!: () => void;
    const requestStarted = new Promise<void>(resolve => { started = resolve; });
    rpc.mockImplementation(() => new Promise(resolve => { finish = resolve; started(); }));
    const client = create(login);
    const cred = client.getAuthCodeCredential();
    const refresh = cred.refresh({});
    await requestStarted;
    await client.close();
    finish({ LoginToken: 'late-token' });
    await expect(refresh).rejects.toThrow('closed');
    expect(cred.getLoginToken()).toBe('');
    await expect(cred.waitForReady({})).rejects.toThrow('closed');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('allows retained cloud permissions and rejects unknown auth types', () => {
    for (const capability of ['GetAgentList', 'ApproveFotaUpdate', 'ListSkills'] as const) {
      expect(() => AuthChecker.check(capability, AuthType.LoginToken)).not.toThrow();
    }
    expect(() => AuthChecker.check('GetAgentList', 999 as AuthType)).toThrow();
  });

  it('rejects a different singleton identity instead of ignoring it', () => {
    const client = Client.create(login, { logger });
    clients.push(client);
    expect(Client.create({ ...login, authCode: 'ignored' })).toBe(client);
    expect(() => Client.create({ ...login, endUserId: 'other' })).toThrow('different credentials');
  });
});
