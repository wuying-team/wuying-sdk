import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createClientInfo, normalizeClientId, validateClientInfo } from './client-info';
import { SDK_VERSION } from '../../sdk-info';
import { FakeAgmsgServer } from './message/testing/fake-agmsg-server';
import { makeHarness, waitFor } from './message/testing/test-harness';
import { decodeFrame as decodeMessage } from './message/protocol';
import { decodeFrame as decodeRelay } from './relay/protocol';
import { RelayClient } from './relay/client';

const vectors = JSON.parse(readFileSync(new URL('./message/testdata/client-info-vectors.json', import.meta.url), 'utf8')) as { cases: { name: string; valid: boolean; value: unknown }[] };
const clients: { close(): Promise<void> }[] = [];
afterEach(async () => { for (const client of clients.splice(0)) await client.close(); });

describe('connection-only SDK information', () => {
  it.each(['bad source', 'a'.repeat(129)])('returns SDK INVALID_ARGUMENT for invalid source %s', clientId => {
    expect(() => makeHarness(new FakeAgmsgServer(), undefined, { clientId })).toThrowError(expect.objectContaining({ code: 'INVALID_ARGUMENT' }));
    expect(() => new RelayClient({ url: 'wss://gateway.test/relay/v1/ws', peerKind: 'human', credentials: () => ({ token: 'fixture' }), clientId })).toThrowError(expect.objectContaining({ code: 'INVALID_ARGUMENT' }));
  });
  it.each(vectors.cases)('shared vector $name', item => {
    const check = () => validateClientInfo(item.value);
    if (item.valid) expect(check).not.toThrow(); else expect(check).toThrow();
    const message = { t: 'hello', v: 1, clientInstanceId: 'install', capability: 'virtual_group_v1', runForm: 'web', auth: { token: 'test' }, clientInfo: item.value };
    const relay = { version: 1, type: 'hello', frameId: 'h', auth: { token: 'test' }, peerKind: 'human', data: null, clientInfo: item.value };
    for (const decode of [() => decodeMessage(JSON.stringify(message), { direction: 'sdk_to_im' }), () => decodeRelay(JSON.stringify(relay), { direction: 'sdk_to_im' })]) {
      if (item.valid) expect(decode).not.toThrow(); else expect(decode).toThrow();
    }
  });
  it('uses unknown for absent/default source and automatically fills SDK information', () => {
    expect(normalizeClientId()).toBe('unknown'); expect(normalizeClientId('sdk-client')).toBe('unknown');
    expect(normalizeClientId('')).toBe('unknown'); expect(() => normalizeClientId('a'.repeat(129))).toThrow();
    const info = createClientInfo('mindcenter');
    expect(info).toMatchObject({ clientId: 'mindcenter', sdkName: 'wuying-sdk-nodejs', sdkVersion: SDK_VERSION });
    expect(info.sdkBuild).toBeTruthy(); expect(info).not.toHaveProperty('userId');
  });
  it('sends matching information on both links and preserves the installation identity across reconnect', async () => {
    const server = new FakeAgmsgServer();
    const h = makeHarness(server, undefined, { clientId: 'test-app' }); clients.push(h.client);
    await h.client.connect({ signal: AbortSignal.timeout(2000) });
    await waitFor(() => server.framesOfType('hello').length >= 2, 'both hellos');
    const first = server.framesOfType<Record<string, unknown>>('hello');
    const message = first.find(f => f.t === 'hello')!, relay = first.find(f => f.type === 'hello')!;
    expect(message.clientInfo).toEqual(relay.clientInfo);
    expect(message.clientInfo).toMatchObject({ clientId: 'test-app', sdkName: 'wuying-sdk-nodejs' });
    expect(message.clientInstanceId).toBe(relay.clientInstanceId);
    const instance = message.clientInstanceId;
    server.latestAgmsg.close();
    await waitFor(() => server.framesOfType<Record<string, unknown>>('hello').filter(f => f.t === 'hello').length >= 2, 'reconnected hello');
    const hello = server.framesOfType<Record<string, unknown>>('hello').filter(f => f.t === 'hello').at(-1)!;
    expect(hello.clientInstanceId).toBe(instance); expect(hello.clientInfo).toEqual(message.clientInfo);
    expect(server.framesOfType<Record<string, unknown>>('ping').every(f => !('clientInfo' in f))).toBe(true);
  });
});
