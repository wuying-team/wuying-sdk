import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnonymousClient } from './anonymous-client';
import { consumerUserGetExtToken } from './auth-api';
import { Authentication } from '../../auth/business-authentication';
import { Client as TestClient } from '../../service/business/test-client';

const logger = { info() {}, warn() {}, error() {}, debug() {} };
const login = { loginToken: 'fixture-login', sessionId: 'fixture-session', endUserId: 'fixture-user' };
const region = 'cn-hangzhou';
const cleanups: (() => unknown)[] = [];

function transport() {
  const requests: URLSearchParams[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    const params = new URLSearchParams(String(init?.body ?? ''));
    requests.push(params);
    const action = params.get('Action');
    if (action === 'GetStsToken') return Response.json({ StsTokenModel: {
      SessionId: 'fixture-session', EndUserId: 'fixture-user', LoginToken: 'fixture-initial',
    } });
    if (action === 'RefreshLoginToken') return Response.json({ LoginToken: 'fixture-renewed' });
    if (action === 'ListAgentInstances') return Response.json({ Data: [], TotalCount: 0 });
    if (action === 'ConsumerUserGetExtToken') return Response.json({ TokenInfo: {
      Token: 'fixture-im', ImUserId: 'fixture-im-user', ExpireSeconds: 600,
      ImApiEndpoint: 'https://im.example.test', ImWssEndpoint: 'wss://im.example.test',
    } });
    throw new Error(`Unexpected mocked RPC action: ${action}`);
  }));
  return requests;
}

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(close => close()));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('IM login region on the actual anonymous RPC encoding', () => {
  it.each([region, undefined, ''])('encodes only the supplied nonempty login region: %s', async loginRegionId => {
    const requests = transport();
    const client = new AnonymousClient({ endpoint: 'https://appstream.example.test', version: '2021-09-03', timeout: 1000, logger });
    await consumerUserGetExtToken(client, {}, {
      ...login, loginRegionId, clientId: 'fixture-client', clientType: '1', platformId: 7,
    });
    expect(requests.length).toBe(1);
    const params = requests[0];
    expect(params.get('LoginRegionId')).toBe(loginRegionId || null);
    expect(params.has('loginRegionId')).toBe(false);
    expect(params.has('ValidateRegionId')).toBe(false);
    expect(params.get('Action')).toBe('ConsumerUserGetExtToken');
    expect(params.get('Version')).toBe('2021-02-20');
    expect(params.get('ClientId')).toBe('fixture-client');
    expect(params.get('ClientType')).toBe('1');
    expect(params.get('PlatformId')).toBe('7');
    expect(params.has('SessionId')).toBe(true);
    expect(params.has('LoginToken')).toBe(true);
  });

  it.each(['login', 'authCode'] as const)('keeps standalone Authentication region through %s and credential renewal', async mode => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const requests = transport();
    const options = mode === 'login' ? { ...login, loginRegionId: region } : { authCode: 'fixture-code', loginRegionId: region };
    const auth = new Authentication(options, { clientId: 'fixture-client' });
    cleanups.push(() => auth.close());
    await auth.getIMCredentials();
    await auth.getIMCredentials();
    expect(requests.filter(p => p.get('Action') === 'ConsumerUserGetExtToken').length).toBe(1);
    vi.setSystemTime(Date.now() + 31 * 60_000);
    await auth.getIMCredentials();
    const exchanges = requests.filter(p => p.get('Action') === 'ConsumerUserGetExtToken');
    expect(exchanges.length).toBe(2);
    for (const params of exchanges) {
      expect(params.get('LoginRegionId')).toBe(region);
      expect(params.get('ClientType')).toBe('1');
      expect(params.get('Version')).toBe('2021-02-20');
      expect(params.has('PlatformId')).toBe(false);
    }
    expect(requests.filter(p => p.get('Action') === 'RefreshLoginToken').length).toBe(mode === 'login' ? 1 : 2);
  });

  it.each(['login', 'authCode'] as const)('accepts the internal Client region on the %s path and forwards it to the directory', async mode => {
    const requests = transport();
    const options = mode === 'login' ? { ...login, loginRegionId: region } : { authCode: 'fixture-code', loginRegionId: region };
    const client = TestClient.create(options, { clientId: 'fixture-client' });
    cleanups.push(() => client.close());
    const agents = await client.buildRuntimeManager({});
    expect((await agents.listRuntimes({}))).toEqual({items:[],nextCursor:null});
    for (const action of ['ConsumerUserGetExtToken', 'ListAgentInstances']) {
      const matching = requests.filter(p => p.get('Action') === action);
      expect(matching.length).toBe(1);
      expect(matching[0].get('LoginRegionId')).toBe(region);
    }
    expect(requests.find(p => p.get('Action') === 'ListAgentInstances')?.get('Version')).toBe('2021-09-03');
  });

  it.each([undefined, ''])('does not infer a region for standalone authentication or directory: %s', async loginRegionId => {
    const requests = transport();
    const client = TestClient.create({ ...login, loginRegionId }, { clientId: 'fixture-client' });
    cleanups.push(() => client.close());
    const agents = await client.buildRuntimeManager({});
    await agents.listRuntimes({});
    expect(requests.length).toBe(2);
    for (const params of requests) expect(params.has('LoginRegionId')).toBe(false);
  });
});
