import { afterEach, expect, it, vi } from 'vitest';
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client, WithAsync, type GenerateSceneKeyRequest } from './index';

const clients: Client[] = [], servers: Server[] = [];
const quiet = { debug() {}, info() {}, warn() {}, error() {} };
const target = { desktopId: 'ecd-owned-fixture', regionId: 'cn-shanghai' };
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
  vi.unstubAllGlobals();
});
async function serve(reply: (req: IncomingMessage, res: ServerResponse, params: URLSearchParams) => void) {
  const calls: URLSearchParams[] = [];
  const server = createServer(async (req, res) => {
    let body = ''; for await (const bytes of req) body += bytes;
    const params = new URLSearchParams(body); calls.push(params); reply(req, res, params);
  }); servers.push(server);
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  return { calls, endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` };
}
async function runtime(endpoint: string) {
  const client = Client.create({ loginToken: 'fixture-login-secret', sessionId: 'fixture-session-secret', endUserId: 'fixture-user', loginRegionId: 'cn-hangzhou' }, { salesEndpoint: endpoint, maxRetries: 4, logger: quiet });
  clients.push(client); return client.buildRuntimeManager({});
}
function send(res: ServerResponse, body: unknown, status = 200) { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); }
const urlAck = { RequestId: 'original-url-receipt', Url: 'https://service.example/port' };
const keyAck = { RequestId: 'original-key-receipt', BaseUrl: 'service.example:443', Key: 'fixture-scene-key' };

it('explicit numeric scene reaches the real public Client stack once without feature discovery', async () => {
  const source = await serve((_req, res) => send(res, urlAck)), manager = await runtime(source.endpoint);
  const result = await manager.generateSceneUrl({}, { ...target, scene: '8080', clientOS: 'Linux', clientType: 'SDK', uuid: 'original-device' });
  expect(result).toEqual({ items: [{ requestId: urlAck.RequestId, url: urlAck.Url, feature: { featureId: '8080', featureName: '', icon: '' } }] });
  expect(source.calls).toHaveLength(1);
  const params = source.calls[0];
  for (const [key, value] of Object.entries({ Action: 'GenerateSceneUrl', Version: '2020-10-02', Scene: '8080', DesktopId: target.desktopId, RegionId: target.regionId, LoginRegionId: 'cn-hangzhou', ClientOS: 'Linux', ClientType: 'SDK', Uuid: 'original-device', LoginToken: 'fixture-login-secret', SessionId: 'fixture-session-secret' })) expect(params.get(key)).toBe(value);
});
it('legacy discovery retains successful features after a confirmed unsupported feature', async () => {
  const source = await serve((_req, res, p) => {
    if (p.get('Action') === 'DescribeUserResourceFeatures') return send(res, { Data: [{ ResourceFeatures: [{ FeatureList: [{ FeatureId: 'bad' }, { FeatureId: 'good' }] }] }] });
    if (p.get('Scene') === 'bad') return send(res, { Code: 'Service.NotSupport', RequestId: 'original-rejection' }, 400);
    send(res, urlAck);
  }), manager = await runtime(source.endpoint);
  const result = await manager.generateSceneUrl({}, target);
  expect(source.calls.map(p => p.get('Action'))).toEqual(['DescribeUserResourceFeatures', 'GenerateSceneUrl', 'GenerateSceneUrl']);
  expect(result?.items.map(x => x.feature.featureId)).toEqual(['good']);
});
it('legacy empty discovery retains its single omitted-scene fallback and empty unsupported result', async () => {
  const source = await serve((_req, res, p) => p.get('Action') === 'DescribeUserResourceFeatures'
    ? send(res, { Data: [] }) : send(res, { Code: 'Service.NotSupport', RequestId: 'original-rejection' }, 400));
  const manager = await runtime(source.endpoint); await expect(manager.generateSceneUrl({}, target)).resolves.toEqual({ items: [] });
  expect(source.calls).toHaveLength(2); expect(source.calls[1].has('Scene')).toBe(false);
});
it('explicit scene exposes a confirmed policy/service rejection instead of an empty success', async () => {
  const source = await serve((_req, res) => send(res, { Code: 'Service.NotSupport', RequestId: 'original-rejection', Message: 'fixture-login-secret' }, 400)), manager = await runtime(source.endpoint);
  const error = await manager.generateSceneUrl({}, { ...target, scene: '8080' }).catch(e => e);
  expect(error).toMatchObject({ code: 'UNSUPPORTED', outcome: 'confirmed', retryable: false });
  expect(String(error)).not.toContain('fixture-login-secret'); expect(source.calls).toHaveLength(1);
});
it('unknown first issuance is not hidden or followed by the next discovered feature', async () => {
  const source = await serve((req, res, p) => p.get('Action') === 'DescribeUserResourceFeatures'
    ? send(res, { Data: [{ ResourceFeatures: [{ FeatureList: [{ FeatureId: 'first' }, { FeatureId: 'second' }] }] }] }) : req.socket.destroy());
  const manager = await runtime(source.endpoint); await expect(manager.generateSceneUrl({}, target)).rejects.toMatchObject({ outcome: 'unknown', retryable: false });
  expect(source.calls).toHaveLength(2); expect(source.calls[1].get('Scene')).toBe('first');
});
it('scene key uses the explicit resource region and returns a separate credential with HTTPS base URL', async () => {
  const source = await serve((_req, res) => send(res, { ...keyAck, ExpireTime: '2027-01-01T00:00:00Z' })), manager = await runtime(source.endpoint);
  const result = await manager.generateSceneKey({}, target);
  expect(result).toEqual({ requestId: keyAck.RequestId, baseUrl: 'https://service.example:443', key: keyAck.Key, expireTime: '2027-01-01T00:00:00Z' });
  expect(result).not.toHaveProperty('url'); expect(source.calls).toHaveLength(1);
  expect(source.calls[0].get('Action')).toBe('GenerateSceneKey'); expect(source.calls[0].get('Version')).toBe('2020-10-02');
  expect(source.calls[0].get('Scene')).toBe('AgentGateway'); expect(source.calls[0].get('RegionId')).toBe('cn-shanghai');
  expect(source.calls[0].get('LoginRegionId')).toBe('cn-hangzhou');
});
it('scene key forwards a selected port and its callback receives exactly one real result', async () => {
  const source = await serve((_req, res) => send(res, keyAck)), manager = await runtime(source.endpoint); let count = 0;
  const completion = new Promise<void>((resolve, reject) => {
    void manager.generateSceneKey({}, { ...target, scene: '8080' }, WithAsync((result, error) => { count++; if (error) return reject(error); expect(result).toMatchObject({ key: keyAck.Key }); resolve(); })).catch(reject);
  }); await completion;
  expect(count).toBe(1); expect(source.calls).toHaveLength(1); expect(source.calls[0].get('Scene')).toBe('8080');
});
it('queued scene issuance snapshots selected scene/resource before callback dispatch', async () => {
  const source = await serve((_req, res) => send(res, keyAck)), manager = await runtime(source.endpoint);
  const request = { ...target, scene: '8080' };
  const completion = new Promise<void>((resolve, reject) => {
    void manager.generateSceneKey({}, request, WithAsync((_result, error) => error ? reject(error) : resolve())).catch(reject);
    request.regionId = 'cn-a.evil.example'; request.scene = 'different-scene'; request.desktopId = 'foreign-desktop';
  }); await completion;
  expect(source.calls).toHaveLength(1); expect(source.calls[0].get('DesktopId')).toBe(target.desktopId); expect(source.calls[0].get('RegionId')).toBe(target.regionId); expect(source.calls[0].get('Scene')).toBe('8080');
});
for (const action of ['url', 'key'] as const) {
  for (const failure of ['503', 'drop', 'invalid-json', 'missing-receipt', 'malformed-result'] as const) it(`${action} ${failure} keeps one issuance unknown without retry`, async () => {
    const source = await serve((req, res) => {
      if (failure === 'drop') { req.socket.destroy(); return; }
      if (failure === '503') { send(res, { Message: 'fixture-login-secret' }, 503); return; }
      if (failure === 'invalid-json') { res.end('fixture-login-secret'); return; }
      const ack: Record<string, unknown> = { ...(action === 'url' ? urlAck : keyAck) };
      if (failure === 'missing-receipt') delete ack.RequestId;
      if (failure === 'malformed-result') ack[action === 'url' ? 'Url' : 'Key'] = null;
      send(res, ack);
    }), manager = await runtime(source.endpoint);
    const error = await (action === 'url' ? manager.generateSceneUrl({}, { ...target, scene: '8080' }) : manager.generateSceneKey({}, target)).catch(e => e);
    expect(error).toMatchObject({ outcome: 'unknown', retryable: false }); expect(String(error)).not.toContain('fixture-login-secret'); expect(source.calls).toHaveLength(1);
  });
  for (const status of [307, 308]) it(`${action} HTTP ${status} cannot forward credentials or replay the POST`, async () => {
    const sink = await serve((_req, res) => send(res, keyAck));
    const source = await serve((_req, res) => { res.writeHead(status, { Location: sink.endpoint }); res.end(); }), manager = await runtime(source.endpoint);
    await expect(action === 'url' ? manager.generateSceneUrl({}, { ...target, scene: '8080' }) : manager.generateSceneKey({}, target)).rejects.toMatchObject({ outcome: 'unknown', retryable: false });
    expect(source.calls).toHaveLength(1); expect(sink.calls).toHaveLength(0);
  });
  it(`${action} pre-abort submits nothing; post-dispatch timeout is unknown`, async () => {
    const source = await serve(() => {}), manager = await runtime(source.endpoint), controller = new AbortController(); controller.abort();
    const run = (ctx: { signal?: AbortSignal; timeout?: number }) => action === 'url' ? manager.generateSceneUrl(ctx, { ...target, scene: '8080' }) : manager.generateSceneKey(ctx, target);
    await expect(run({ signal: controller.signal })).rejects.toMatchObject({ code: 'CANCELLED', outcome: 'not_started' }); expect(source.calls).toHaveLength(0);
    await expect(run({ timeout: 50 })).rejects.toMatchObject({ outcome: 'unknown', retryable: false }); expect(source.calls).toHaveLength(1);
  });
}
for (const patch of [{ BaseUrl: 'http://service.example' }, { BaseUrl: 'https://user:secret@service.example' }, { Key: 'fixture-login-secret' }, { ExpireTime: 'not-a-time' }]) it('scene key rejects malformed/credential-echoing acknowledgements without exposing them', async () => {
  const source = await serve((_req, res) => send(res, { ...keyAck, ...patch })), manager = await runtime(source.endpoint);
  const error = await manager.generateSceneKey({}, target).catch(e => e); expect(error).toMatchObject({ code: 'PROTOCOL_ERROR', outcome: 'unknown' }); expect(source.calls).toHaveLength(1); expect(String(error)).not.toContain('fixture-login-secret'); expect(String(error)).not.toContain('user:secret');
});
it('invalid resource region/scene and a closed manager are rejected before any request', async () => {
  const source = await serve((_req, res) => send(res, keyAck)), manager = await runtime(source.endpoint);
  for (const req of [{ desktopId: target.desktopId }, { ...target, regionId: 'cn-a.evil.example' }, { ...target, scene: '8080\n' }]) await expect(manager.generateSceneKey({}, req as GenerateSceneKeyRequest)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  await expect(manager.generateSceneUrl({}, { ...target, scene: 8080 as unknown as string })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  await clients[0].close(); await expect(manager.generateSceneKey({}, target)).rejects.toMatchObject({ code: 'CLIENT_CLOSED' }); expect(source.calls).toHaveLength(0);
});
it('new scene-key capability does not grant user APIs to an administrator Client', async () => {
  const source = await serve((_req, res) => send(res, keyAck));
  const client = Client.create({ accessKeyID: 'fixture-admin-ak', accessKeySecret: 'fixture-admin-secret' }, { salesEndpoint: source.endpoint, logger: quiet }); clients.push(client);
  const manager = await client.buildRuntimeManager({}); await expect(manager.generateSceneKey({}, target)).rejects.toMatchObject({ code: 'UNSUPPORTED', outcome: 'not_started' }); expect(source.calls).toHaveLength(0);
});
it('scene-specific unsupported classification does not relax FOTA uncertainty', async () => {
  const source = await serve((_req, res) => send(res, { Code: 'Service.NotSupport', RequestId: 'original-rejection' }, 400)), manager = await runtime(source.endpoint);
  await expect(manager.approveFotaUpdate({}, { resourceId: target.desktopId, appVersion: 'offered-version', regionId: target.regionId })).rejects.toMatchObject({ code: 'OUTCOME_UNKNOWN', outcome: 'unknown' }); expect(source.calls).toHaveLength(1);
});
for (const expiry of [undefined, null, '', '  ']) it('missing or blank optional scene-key expiry remains absent without a synthetic lifetime', async () => {
  const source = await serve((_req, res) => send(res, { ...keyAck, ExpireTime: expiry })), manager = await runtime(source.endpoint);
  await expect(manager.generateSceneKey({}, target)).resolves.toEqual({ requestId: keyAck.RequestId, baseUrl: 'https://service.example:443', key: keyAck.Key });
});
for (const prefix of ['ecd', 'ecd-pre', 'ecd-vpc']) it(`${prefix} endpoint follows target resource region without network access`, async () => {
  const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(keyAck), { status: 200 })); vi.stubGlobal('fetch', fetch);
  const manager = await runtime(`https://${prefix}.cn-hangzhou.aliyuncs.com`); await manager.generateSceneKey({}, target);
  expect(fetch).toHaveBeenCalledTimes(1); expect(fetch.mock.calls[0][0]).toBe(`https://${prefix}.cn-shanghai.aliyuncs.com/`);
});
for (const endpoint of ['https://custom.example/ecd-pre.cn-hangzhou.aliyuncs.com/proxy', 'https://custom.example/proxy?next=ecd-pre.cn-hangzhou.aliyuncs.com', 'https://ecd-pre.cn-hangzhou.aliyuncs.com.custom.example/proxy']) it('custom endpoint hostname, path and query are not rewritten by embedded ECD text', async () => {
  const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(keyAck), { status: 200 })); vi.stubGlobal('fetch', fetch);
  const manager = await runtime(endpoint); await manager.generateSceneKey({}, target);
  expect(fetch).toHaveBeenCalledTimes(1); expect(fetch.mock.calls[0][0]).toBe(endpoint);
});
it('official endpoint changes only its hostname and retains an ECD-shaped path/query', async () => {
  const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(keyAck), { status: 200 })); vi.stubGlobal('fetch', fetch);
  const manager = await runtime('https://ecd-pre.cn-hangzhou.aliyuncs.com:443/ecd.cn-hangzhou.aliyuncs.com?q=ecd.cn-hangzhou.aliyuncs.com'); await manager.generateSceneKey({}, target);
  expect(fetch.mock.calls[0][0]).toBe('https://ecd-pre.cn-shanghai.aliyuncs.com/ecd.cn-hangzhou.aliyuncs.com?q=ecd.cn-hangzhou.aliyuncs.com');
});
