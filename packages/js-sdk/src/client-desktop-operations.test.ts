import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from './client';
import type { DesktopOperationRequest } from './model/desktop-operations';
import { signRPC } from './internal/integrate/cloudapi/pop-signer';
import { AnonymousClient } from './internal/integrate/cloudapi/anonymous-client';

let server: Server | undefined;
const clients: Client[] = [];
afterEach(async () => { for (const c of clients.splice(0)) await c.close(); if (server) { server.closeAllConnections(); await new Promise<void>(r => server!.close(() => r())); server = undefined; } });
async function setup(admin: boolean, reply?: (p: URLSearchParams, res: ServerResponse) => unknown) {
  const requests: URLSearchParams[] = [];
  server = createServer(async (req, res) => {
    let body = ''; for await (const part of req) body += part;
    const p = new URLSearchParams(body); requests.push(p); res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(reply ? reply(p, res) : p.get('Action') === 'RebuildDesktops'
      ? { RequestId: 'reset-r', RebuildResults: [{ DesktopId: 'a', Code: 'Success' }, { DesktopId: 'b', Code: 'IncorrectDesktopStatus', Message: 'private body' }] }
      : { RequestId: 'operation-r' }));
  });
  await new Promise<void>(r => server!.listen(0, '127.0.0.1', r));
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config = { salesEndpoint: endpoint, logger: { info() {}, warn() {}, debug() {}, error() {} } };
  const client = new Client(admin ? { accessKeyID: 'fixture-ak', accessKeySecret: 'fixture-sk' }
    : { loginToken: 'fixture-login', sessionId: 'fixture-session', endUserId: 'user', loginRegionId: 'login-region' }, config);
  clients.push(client); return { client, requests };
}
const base = (): DesktopOperationRequest => ({ regionId: 'cn-hangzhou', desktopIds: ['a', 'b'] });
for (const admin of [false, true]) describe(admin ? 'administrator 0930 desktop operations' : 'user 1002 desktop operations', () => {
  it('uses the correct actions and credentials, encodes explicit false, and preserves partial reset results', async () => {
    const { client, requests } = await setup(admin);
    await client.start({}, { ...base(), ...(admin ? {} : { clientToken: 'request-1' }) });
    await client.stop({}, { ...base(), osUpdate: false, ...(admin ? { stoppedMode: 'KeepCharging' as const } : {}) });
    await client.reboot({}, base());
    const reset = await client.reset({}, { ...base(), imageId: 'image', operateType: 'replace' });
    expect(reset.results).toEqual([{ desktopId: 'a', code: 'Success', accepted: true }, { desktopId: 'b', code: 'IncorrectDesktopStatus', accepted: false }]);
    expect(JSON.stringify(reset)).not.toContain('private body');
    if (admin) await client.delete({}, base());
    else await expect(client.delete({}, base())).rejects.toMatchObject({ code: 'UNSUPPORTED', outcome: 'not_started' });
    expect(requests.map(p => p.get('Action'))).toEqual(['StartDesktops', 'StopDesktops', 'RebootDesktops', 'RebuildDesktops', ...(admin ? ['DeleteDesktops'] : [])]);
    for (const p of requests) {
      expect(p.get('Version')).toBe(admin ? '2020-09-30' : '2020-10-02');
      expect(p.get('RegionId')).toBe('cn-hangzhou'); expect(p.get('DesktopId.1')).toBe('a'); expect(p.get('DesktopId.2')).toBe('b');
      expect(p.has('LoginRegionId')).toBe(false);
      if (admin) {
        expect(p.get('AccessKeyId')).toBe('fixture-ak'); expect(p.has('LoginToken')).toBe(false);
        const values = Object.fromEntries(p); delete values.Signature; expect(p.get('Signature')).toBe(await signRPC('POST', values, 'fixture-sk'));
      } else {
        expect(p.get('LoginToken')).toBe('fixture-login'); expect(p.get('SessionId')).toBe('fixture-session'); expect(p.get('ClientId')).toBe('sdk-client');
        expect(p.has('AccessKeyId')).toBe(false); expect(p.has('Signature')).toBe(false);
      }
    }
    expect(requests[1].get('OsUpdate')).toBe('false');
    if (!admin) {
      expect(requests[0].get('ClientToken')).toBe('request-1');
      expect(new Set(requests.map(p => p.get('ClientToken'))).size).toBe(requests.length);
      for (const p of requests.slice(1)) expect(p.get('ClientToken')).toMatch(/^[a-f0-9-]{36}$/);
    }
  });
  it('rejects invalid scope/options before network and does not retry unknown outcomes', async () => {
    const { client, requests } = await setup(admin, (_p, res) => { res.statusCode = 504; return { Code: 'Timeout', Message: 'fixture-login fixture-sk' }; });
    for (const r of [{ ...base(), desktopIds: [] }, { ...base(), desktopIds: ['a', 'a'] }, { ...base(), imageId: 'not-for-start' }, { ...base(), regionId: '../bad' }])
      await expect(client.start({}, r)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    if (!admin) await expect(client.reset({}, base())).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    if (admin) await expect(client.start({}, { ...base(), clientToken: 'unsupported' })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    else await expect(client.stop({}, { ...base(), stoppedMode: 'StopCharging' })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(requests).toHaveLength(0);
    const error = await client.start({}, base()).catch(e => e);
    expect(error).toMatchObject({ code: 'OUTCOME_UNKNOWN', outcome: 'unknown' }); expect(String(error)).not.toContain('fixture-'); expect(requests).toHaveLength(1);
    const cancel = new AbortController(); cancel.abort();
    await expect(client.start({ signal: cancel.signal }, base())).rejects.toMatchObject({ code: 'CANCELLED' }); expect(requests).toHaveLength(1);
    await client.close(); await expect(client.start({}, base())).rejects.toMatchObject({ code: 'CLIENT_CLOSED' });
  });
  it.each(['Success', 'success', 'SUCCESS', 'IncorrectDesktopStatus'])('preserves reset wire code %s and classifies acceptance without case sensitivity', async code => {
    const { client } = await setup(admin, () => ({ RequestId: 'case-r', RebuildResults: [{ DesktopId: 'a', Code: code }] }));
    const result = await client.reset({}, { regionId: 'cn-hangzhou', desktopIds: ['a'], imageId: 'image' });
    expect(result.results).toEqual([{ desktopId: 'a', code, accepted: code.toLowerCase() === 'success' }]);
  });
  it('rejects a reset response that omits requested desktops', async () => {
    const { client } = await setup(admin, () => ({ RequestId: 'r', RebuildResults: [{ DesktopId: 'a', Code: 'Success' }] }));
    await expect(client.reset({}, { ...base(), imageId: 'image' })).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', outcome: 'unknown' });
  });
  it('omits the image only for administrator reset and leaves the default to the service', async () => {
    const { client, requests } = await setup(admin);
    for (const imageId of ['', '   '])
      await expect(client.reset({}, { ...base(), imageId })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    if (admin) {
      const result = await client.reset({}, base());
      expect(result.results?.[0].accepted).toBe(true);
      expect(requests).toHaveLength(1);
      expect(requests[0].get('Action')).toBe('RebuildDesktops');
      expect(requests[0].has('ImageId')).toBe(false);
      expect(requests[0].has('OperateType')).toBe(false);
    } else {
      await expect(client.reset({}, base())).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
      expect(requests).toHaveLength(0);
    }
  });
  for (const close of [false, true]) it(`cancels an in-flight request on ${close ? 'close' : 'caller cancellation'}`, async () => {
    let reached!: () => void;
    const received = new Promise<void>(resolve => { reached = resolve; });
    const { client, requests } = await setup(admin);
    server!.removeAllListeners('request');
    server!.on('request', async (req, res) => {
      let body = ''; for await (const part of req) body += part;
      requests.push(new URLSearchParams(body)); res.write('{'); reached();
    });
    const controller = new AbortController();
    const result = client.start({ signal: controller.signal }, base()).catch(e => e);
    await received;
    if (close) await client.close(); else controller.abort();
    expect(await result).toMatchObject({ code: close ? 'CLIENT_CLOSED' : 'CANCELLED', outcome: 'unknown' });
    expect(requests).toHaveLength(1);
  });
});

it('fences close during asynchronous request preparation before fetch', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  const client = new AnonymousClient({ endpoint: 'https://example.invalid', version: '2020-10-02', timeout: 1000,
    logger: { info() {}, warn() {}, error() {}, debug() {} }, resourceOperations: true });
  try {
    const pending = client.doAnonymousRPC({}, 'StartDesktops', '2020-10-02', {});
    client.close();
    await expect(pending).rejects.toThrow('Client closed');
    expect(fetch).not.toHaveBeenCalled();
  } finally { fetch.mockRestore(); }
});
