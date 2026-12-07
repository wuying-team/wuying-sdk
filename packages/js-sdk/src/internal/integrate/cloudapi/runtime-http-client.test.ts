import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '../../../client';
import { RuntimeHttpClient, parseRuntimeJson } from './runtime-http-client';
import { createRuntimeAgentQuery } from '../../service/runtime-agent-factory';

const logger = { info() {}, warn() {}, error() {}, debug() {} };
const requests: Array<{ path: string; type: string; fields: Record<string, unknown> }> = [];
const originalFetch = globalThis.fetch;
let server: Server;
let origin: string;
let clients: Client[] = [];

beforeAll(async () => {
  server = createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(Buffer.from(part));
    const text = Buffer.concat(parts).toString();
    const type = request.headers['content-type'] ?? '';
    const fields = type.includes('application/json') ? JSON.parse(text) : Object.fromEntries(new URLSearchParams(text));
    requests.push({ path: request.url!, type, fields });
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/auth') {
      if (fields.Action === 'GetStsToken') {
        response.end(JSON.stringify({ StsTokenModel: { SessionId: 'fixture-session', EndUserId: 'fixture-user', LoginToken: 'fixture-initial' } }));
      } else if (fields.Action === 'RefreshLoginToken') {
        response.end(JSON.stringify({ LoginToken: 'fixture-current' }));
      } else { response.writeHead(400); response.end('{}'); }
    } else if (request.url?.startsWith('/pop?')) {
      const query = new URL(request.url, 'http://localhost').searchParams;
      response.end(JSON.stringify({ Data: { RuntimeId: query.get('RuntimeId'), DataType: query.get('DataType'), SchemaVersion: 1, DataVersion: 123, Payload: '[]' } }));
    } else if (request.url === '/get_runtime_data') {
      response.end('{"RequestId":"fixture-request","Data":{"RuntimeId":"ecd-fixture","DataType":"agent.list","SchemaVersion":"1","DataVersion":9007199254740993,"Payload":"[]"}}');
    } else if (request.url === '/fixture-list') {
      // 此列表仅验证原始响应透传，不是ListRuntimeData的正式DTO。
      response.end(JSON.stringify({ RequestId: 'fixture-list', Data: [] }));
    } else if (request.url === '/missing-runtime') {
      response.writeHead(404);
      response.end(JSON.stringify({ Code: 'Runtime.NotFound', RequestId: 'fixture-request', Message: 'fixture-current' }));
    } else if (request.url === '/redirect') {
      response.writeHead(302, { Location: '/fixture-list' }); response.end();
    } else if (request.url === '/invalid-json') {
      response.end('not-json');
    } else if (request.url === '/slow') {
      // 不主动返回，用于验证请求超时；断开后不保留定时器。
    } else {
      response.writeHead(403); response.end('fixture-current must never be echoed in SDK errors');
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
});
afterEach(async () => {
  await Promise.all(clients.map(client => client.close()));
  clients = []; requests.length = 0;
  vi.unstubAllGlobals();
});
afterAll(async () => {
  server?.closeAllConnections();
  if (server?.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});
function setup(encoding: 'json' | 'form' = 'json', getPath = '/get_runtime_data') {
  // 仅将已知旧鉴权地址重定向到本地fixture；所有其他非本地网络一律拒绝。
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input : input.url);
    if (url.origin === 'https://appstream-center.cn-shanghai.aliyuncs.com') return originalFetch(origin + '/auth', init);
    if (url.origin !== origin) throw new Error('Non-local requests forbidden in this test');
    return originalFetch(input, init);
  });
  const client = new Client({ authCode: 'fixture-auth-code', loginRegionId: 'cn-fixture' }, { clientId: 'fixture-client', logger });
  clients.push(client);
  const http = new RuntimeHttpClient(client.getAuthCodeCredential(), {
    getUrl: origin + getPath, listUrl: origin + '/fixture-list', encoding,
  });
  return { client, http };
}
describe('authCode initialization → Runtime HTTP (local fixture server)', () => {
  it.each(['json', 'form'] as const)('sends real HTTP with %s body after the old login flow', async encoding => {
    const { http } = setup(encoding);
    const result = await http.getRuntimeData({}, { runtimeId: 'ecd-fixture' });
    expect(result).toEqual({ runtimeId: 'ecd-fixture', schemaVersion: '1', dataVersion: '9007199254740993', requestId: 'fixture-request', payload: [] });
    const raw = await http.listRuntimeData({}, { FixtureFilter: 'a+b &中文', FixtureCount: 0, FixtureFlag: false });
    expect(raw).toEqual({ RequestId: 'fixture-list', Data: [] });
    expect(requests.map(r => r.path)).toEqual(['/auth', '/auth', '/get_runtime_data', '/fixture-list']);
    expect(requests[0].fields).toMatchObject({ Action: 'GetStsToken', AuthCode: 'fixture-auth-code', ClientId: 'fixture-client' });
    expect(requests[1].fields).toMatchObject({ Action: 'RefreshLoginToken', LoginToken: 'fixture-initial' });
    expect(requests[2].fields).toEqual({ RuntimeId: 'ecd-fixture', DataType: 'agent.list', MaxSchemaVersion: encoding === 'json' ? 1 : '1', LoginToken: 'fixture-current', SessionId: 'fixture-session', LoginRegionId: 'cn-fixture' });
    expect(requests[3].fields.FixtureFilter).toBe('a+b &中文');
    expect(requests[2].fields).not.toHaveProperty('AuthCode');
    expect(requests[2].fields).not.toHaveProperty('AccessKeyId');
  });
  it('rejects auth overrides, missing list URL and invalid URL before Runtime dispatch', async () => {
    const { client, http } = setup();
    await expect(http.listRuntimeData({}, { LoginToken: 'override' })).rejects.toThrow('managed by the SDK');
    await expect(http.getRuntimeData({}, { runtimeId: '' })).rejects.toThrow('runtimeId');
    const noList = new RuntimeHttpClient(client.getAuthCodeCredential(), { getUrl: origin + '/get_runtime_data', encoding: 'json' });
    await expect(noList.listRuntimeData({})).rejects.toThrow('not configured');
    expect(() => new RuntimeHttpClient(client.getAuthCodeCredential(), { getUrl: 'http://example.com/get', encoding: 'json' })).toThrow('HTTPS');
    await client.getAuthCodeCredential().waitForReady({});
    expect(requests.every(r => r.path === '/auth')).toBe(true);
  });
  it('assembles Agent/model queries through POP without mixing Query and credentials', async () => {
    const { client } = setup();
    const agents = vi.fn(() => ['fixture-agent']);
    const models = vi.fn(() => ['fixture-model']);
    const query = createRuntimeAgentQuery(client.getAuthCodeCredential(), origin + '/pop', { agents, models });
    expect((await query.listAgents({}, { runtimeId: 'ecd-fixture' })).agents).toEqual(['fixture-agent']);
    expect((await query.listAgentModels({}, { runtimeId: 'ecd-fixture' })).models).toEqual(['fixture-model']);
    const calls = requests.filter(r => r.path.startsWith('/pop?'));
    expect(calls).toHaveLength(2);
    calls.forEach((call, index) => {
      const params = new URL(call.path, origin).searchParams;
      expect(params.get('Action')).toBe('GetRuntimeData');
      expect(params.get('Version')).toBe('2021-09-03');
      expect(params.get('DataType')).toBe(index ? 'agent.models' : 'agent.list');
      expect(params.get('MaxSchemaVersion')).toBe('1');
      expect(params.has('Timestamp')).toBe(true);
      expect(params.has('SignatureNonce')).toBe(true);
      expect(params.has('LoginToken')).toBe(false);
      expect(call.fields).toEqual({ LoginToken: 'fixture-current', SessionId: 'fixture-session', LoginRegionId: 'cn-fixture' });
    });
    expect(agents).toHaveBeenCalledWith([]);
    expect(models).toHaveBeenCalledWith([]);
    const pop = new RuntimeHttpClient(client.getAuthCodeCredential(), { getUrl: origin + '/pop', protocol: 'pop', encoding: 'form' });
    await expect(pop.listRuntimeData({})).rejects.toThrow('not configured');
    await expect(pop.getRuntimeData({}, { runtimeId: 'a'.repeat(65) })).rejects.toThrow('64');
  });
  it.each(['/forbidden', '/redirect', '/invalid-json'])('propagates %s failure without leaking response or following redirects', async path => {
    const { http } = setup('json', path);
    await expect(http.getRuntimeData({}, { runtimeId: 'ecd-fixture' })).rejects.toThrow();
    try { await http.getRuntimeData({}, { runtimeId: 'ecd-fixture' }); }
    catch (error) { expect(String(error)).not.toContain('fixture-current'); }
    expect(requests.some(r => r.path === '/fixture-list')).toBe(false);
  });
  it('honors caller cancellation and response timeout', async () => {
    const { http, client } = setup('json', '/slow');
    await client.getAuthCodeCredential().waitForReady({});
    const controller = new AbortController(); controller.abort();
    await expect(http.getRuntimeData({ signal: controller.signal }, { runtimeId: 'ecd-fixture' })).rejects.toThrow('aborted');
    await expect(http.getRuntimeData({ timeout: 30 }, { runtimeId: 'ecd-fixture' })).rejects.toThrow('timed out');
  });
  it('preserves sanitized POP diagnostics without returning an empty list', async () => {
    const { http } = setup('form', '/missing-runtime');
    await expect(http.getRuntimeData({}, { runtimeId: 'ecd-fixture' })).rejects.toMatchObject({
      statusCode: 404, serviceCode: 'Runtime.NotFound', requestId: 'fixture-request', businessCode: 'RUNTIME_SERVICE_ERROR',
    });
    try { await http.getRuntimeData({}, { runtimeId: 'ecd-fixture' }); }
    catch (error) { expect(JSON.stringify(error)).not.toContain('fixture-current'); }
  });
  it('preserves unsafe int64 tokens without parsing Payload JSON twice', () => {
    const result = parseRuntimeJson('{"DataVersion":9223372036854775807,"Payload":"{\\"n\\":9007199254740993}","count":2}');
    expect(result).toEqual({ DataVersion: '9223372036854775807', Payload: '{"n":9007199254740993}', count: 2 });
  });
});
