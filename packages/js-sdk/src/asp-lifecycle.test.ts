import { afterEach, expect, it, vi } from 'vitest';
import { Client } from './client';

const clients: Client[] = [];
afterEach(async () => { await Promise.all(clients.splice(0).map(c => c.close())); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
it('ASP startup uses the configured logger without console credential diagnostics', async () => {
  const logger = { info: vi.fn(), debug: vi.fn(), error: vi.fn(), warn: vi.fn() };
  const client = new Client({ loginToken: 'fixture-token', sessionId: 's', endUserId: 'u' }, { logger }); clients.push(client);
  const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
  const consoleDebug = vi.spyOn(console, 'debug').mockImplementation(() => {});
  const start = vi.fn();
  vi.stubGlobal('window', { Wuying: { WebSDK: { createSession: () => ({ addHandle() {}, start, stop() {} }) } } });
  vi.stubGlobal('document', { getElementById: () => ({ querySelector: () => null, appendChild() {} }), createElement: () => ({ style: {} }) });
  const asp = await client.buildAspManager({});
  await asp.startAspStream({}, { resourceId: 'desktop', containerElementId: 'desktop' });
  expect(start).toHaveBeenCalledOnce();
  expect(consoleLog).not.toHaveBeenCalled(); expect(consoleDebug).not.toHaveBeenCalled();
  expect(logger.info).toHaveBeenCalled();
  await asp.stopAspStream();
});
it('a cancelled pending browser session is stopped before it can start rendering', async () => {
  const client = new Client({ loginToken: 'fixture-token', sessionId: 's', endUserId: 'u' }, { logger: { info() {}, debug() {}, error() {}, warn() {} } }); clients.push(client);
  vi.stubGlobal('window', {}); vi.stubGlobal('document', { getElementById: () => ({}) });
  const container = (client as any).container, web = container.webSdkClient();
  let created!: () => void;
  vi.spyOn(web, 'createSession').mockImplementation(() => new Promise<void>(yes => { created = yes; }));
  const start = vi.spyOn(web, 'start').mockImplementation(() => {});
  const stop = vi.spyOn(web, 'stop').mockImplementation(() => {});
  const asp = await client.buildAspManager({});
  const controller = new AbortController();
  const pending = asp.startAspStream({ signal: controller.signal }, { resourceId: 'desktop', containerElementId: 'desktop' });
  await vi.waitFor(() => expect(created).toBeTypeOf('function'));
  controller.abort(); created();
  await expect(pending).rejects.toThrow();
  expect(start).not.toHaveBeenCalled(); expect(stop).toHaveBeenCalledOnce();
  expect(asp.getAspStreamSession()?.status).toBe('disconnected');
});
