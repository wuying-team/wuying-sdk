import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
const source = '../../.cache/sdk-compat/wuying-sdk-nodejs/src';
const [{ ResourceManager }, { ConversationManager }, { ProductionIntegration }, { Authentication }, { AnonymousClient }, { testScope }] = await Promise.all([
  import(/* @vite-ignore */ `${source}/manager/resource-manager.ts`),
  import(/* @vite-ignore */ `${source}/manager/conversation-manager.ts`),
  import(/* @vite-ignore */ `${source}/internal/integrate/gateway/production-integration.ts`),
  import(/* @vite-ignore */ `${source}/internal/auth/business-authentication.ts`),
  import(/* @vite-ignore */ `${source}/internal/integrate/cloudapi/anonymous-client.ts`),
  import(/* @vite-ignore */ `${source}/internal/service/business/test-fixture.ts`),
]);
const ref = { runtimeId: 'runtime', conversationId: 'owner-conversation' };
const tree = { workspace: '/owner/workspace', relativePath: '', entries: [{ name: 'owner.txt', relativePath: 'owner.txt', kind: 'file', size: 5, privateGrant: 'discard' }], truncated: false, credential: 'discard' };
const descriptor = () => ({ previewSessionId: 'a'.repeat(32), kind: 'web-session', mimeType: 'application/office', sourceVersion: 'owner-version', size: 50, expiresAt: Date.now() + 120000, entryPath: 'index.html', policy: { sourceRead: false, sourceRange: false, derivedView: true, derivedExport: false, nativeOpen: false, clipboard: false } });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function resources(value: unknown) {
  const remoteRead = vi.fn(async (_ctx, _ref, _kind, _params, decode) => ({ data: decode(value), projection: { phase: 'ready', coverage: 'complete' } }));
  return { manager: new ResourceManager({ remoteRead }), remoteRead };
}
async function authFixture() {
  const auth = new Authentication({ loginToken: 'offline-fixture-token', sessionId: 'offline-session', endUserId: 'offline-user' }, { clientId: 'offline-client' });
  vi.spyOn(auth, 'getIMCredentials').mockResolvedValue({ tenantId: 'offline-tenant', userId: 'offline-user' });
  const pop = vi.spyOn(AnonymousClient.prototype, 'doAnonymousRPC').mockResolvedValue({ BaseUrl: 'https://authorized-scene.example.test/prefix', Key: 'offline-scene-key', ExpireTime: new Date(Date.now() + 120000).toISOString() });
  return { auth, pop, resource: { desktopId: 'authorized-desktop', regionId: 'cn-shanghai', status: 'Running' } };
}
describe('SDK workspace and preview owner contract', () => {
  it('blocks 307/308 POP redirects before login fields can reach another endpoint', async () => {
    const visits: string[] = [];
    const server = createServer((request, response) => {
      visits.push(request.url!);
      if (request.url === '/307' || request.url === '/308') { response.writeHead(Number(request.url.slice(1)), { Location: '/credential-sink' }); response.end(); }
      else { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end('{}'); }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as { port: number };
    try {
      for (const status of [307, 308]) {
        const api = new AnonymousClient({ endpoint: `http://127.0.0.1:${address.port}/${status}`, version: '2020-10-02', timeout: 1000, logger: { info() {}, warn() {}, error() {}, debug() {} }, denyRedirects: true });
        await expect(api.doAnonymousRPC({}, 'GenerateSceneKey', '2020-10-02', { LoginToken: 'offline-fixture', SessionId: 'offline-fixture' })).rejects.toBeDefined();
      }
      expect(visits).toEqual(['/307', '/308']);
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it('validates the bounded request before transport and exposes only documented owner fields', async () => {
    const s = resources(tree);
    for (const parameters of [{ workspace: '/another' }, { path: '../secret' }, { path: '/absolute' }, { maxDepth: 9 }, { maxEntries: 5001 }, { includeHidden: 'true' }]) {
      await expect(Promise.resolve().then(() => s.manager.requestWorkspaceFiles({}, { ...ref, operation: 'tree', parameters }))).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    }
    expect(s.remoteRead).not.toHaveBeenCalled();
    const result = await s.manager.requestWorkspaceFiles({}, { ...ref, operation: 'tree', parameters: { path: '', maxDepth: 2, maxEntries: 600, includeHidden: false } });
    expect(result.data).toEqual({ operation: 'tree', payload: { workspace: tree.workspace, relativePath: '', entries: [{ name: 'owner.txt', relativePath: 'owner.txt', kind: 'file', size: 5 }], truncated: false } });
    expect(s.remoteRead.mock.calls[0].slice(1, 4)).toEqual([expect.objectContaining(ref), 'workspaceFiles', { conversationId: ref.conversationId, operation: 'tree', parameters: { path: '', maxDepth: 2, maxEntries: 600, includeHidden: false } }]);
  });
  it('accepts an exact absolute artifact path for the owner to authorize and rejects malformed bytes or preview metadata', async () => {
    const s = resources({ workspace: '', relativePath: '/persisted/artifact.txt', kind: 'text', content: 'owner', size: 5, truncated: false });
    expect((await s.manager.requestWorkspaceFiles({}, { ...ref, operation: 'preview', parameters: { path: '/persisted/artifact.txt' } })).data.payload.content).toBe('owner');
    for (const value of [{ ...tree, entries: [{ name: 'x', relativePath: 'x', kind: 'unknown' }] }, { bytes: [1], size: 1, mimeType: 'text/plain' }]) {
      const broken = resources(value);
      await expect(broken.manager.requestWorkspaceFiles({}, { ...ref, operation: 'bytes' in value ? 'download' : 'tree', parameters: { path: 'x' } })).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
    }
  });
  it('preserves only the real preview descriptor and blocks arbitrary methods, paths and excessive ranges', async () => {
    const ownerDescriptor = descriptor(), s = resources({ ...ownerDescriptor, privateGrant: 'discard' });
    expect((await s.manager.requestRemotePreview({}, { ...ref, operation: 'create', relativePath: 'owner.docx' })).data).toEqual({ operation: 'create', descriptor: ownerDescriptor });
    for (const delta of [{ operation: 'create', relativePath: 'x', attachmentId: 'a' }, { operation: 'create', relativePath: '../x' }, { operation: 'read', previewSessionId: 'a'.repeat(32), resourcePath: 'resources/../../secret' }, { operation: 'read', previewSessionId: 'a'.repeat(32), resourcePath: 'asset' }, { operation: 'read', previewSessionId: 'a'.repeat(32), resourcePath: 'asset', range: { begin: 0, end: 1048577 } }]) {
      await expect(Promise.resolve().then(() => s.manager.requestRemotePreview({}, { ...ref, ...delta }))).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    }
    const malformed = resources({ ...descriptor(), entryPath: 'https://foreign.example/' });
    await expect(malformed.manager.requestRemotePreview({}, { ...ref, operation: 'create', relativePath: 'owner.docx' })).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
  });
  it('uses the fixed ECD scene action and scoped file URL without returning a ticket', async () => {
    const s = await authFixture(), fetcher = vi.fn(async () => new Response(JSON.stringify(tree), { headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetcher);
    try {
      expect(await s.auth.gatewayWorkspaceResource(s.resource, { ...ref, operation: 'tree', parameters: { path: '', maxDepth: 2 } })).toEqual(tree);
      expect(s.pop.mock.calls.at(-1)?.slice(1)).toEqual(['GenerateSceneKey', '2020-10-02', expect.objectContaining({ ClientId: 'offline-client', DesktopId: 'authorized-desktop', RegionId: 'cn-shanghai', Scene: 'AgentGateway' })]);
      const [url, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
      expect(url.origin + url.pathname).toBe('https://authorized-scene.example.test/prefix/files/v1/tree');
      expect(url.searchParams.get('sessionId')).toBe(ref.conversationId);
      expect(init).toMatchObject({ method: 'GET', redirect: 'error', credentials: 'omit', headers: { Authorization: 'Bearer offline-scene-key' } });
    } finally { await s.auth.close(); }
  });
  it('preserves the owner-issued HTTPS port used by the fixed native SceneKey contract', async () => {
    const s = await authFixture(), fetcher = vi.fn(async () => new Response(JSON.stringify(tree)));
    s.pop.mockResolvedValueOnce({ BaseUrl: 'https://gw-agent-cn-hangzhou-pre.wuyinggw.com:8010', Key: 'offline-key' });
    vi.stubGlobal('fetch', fetcher);
    try {
      await s.auth.gatewayWorkspaceResource(s.resource, { ...ref, operation: 'tree' });
      const [url] = fetcher.mock.calls[0] as unknown as [URL];
      expect(url.protocol).toBe('https:'); expect(url.port).toBe('8010'); expect(url.pathname).toBe('/files/v1/tree');
    } finally { await s.auth.close(); }
  });
  it('uses the formal attachment/Office preview endpoints and keeps a bounded binary resource response', async () => {
    const s = await authFixture();
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(descriptor()), { status: 201 })).mockResolvedValueOnce(new Response(new Uint8Array([1, 2]), { status: 206, headers: { 'Content-Type': 'application/pdf', 'X-Preview-Source-Version': 'version', 'Content-Range': 'bytes 0-1/2', 'X-Private-Grant': 'discard' } })).mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetcher);
    try {
      await s.auth.gatewayWorkspaceResource(s.resource, { ...ref, operation: 'preview.create', attachmentId: 'owner-attachment' });
      const [url, init] = fetcher.mock.calls[0];
      expect(url.pathname).toBe('/prefix/preview/v1/attachment-sessions');
      expect(JSON.parse(init.body)).toEqual({ sessionId: ref.conversationId, conversationId: ref.conversationId, attachmentId: 'owner-attachment', mode: 'auto', clientCapabilities: { rangeAsset: true, webSession: true, pageSet: false } });
      const bytes = await s.auth.gatewayWorkspaceResource(s.resource, { ...ref, operation: 'preview.read', previewSessionId: 'a'.repeat(32), resourcePath: 'asset', range: { begin: 0, end: 2 } });
      expect(bytes).toEqual({ bytes: new Uint8Array([1, 2]), status: 206, mimeType: 'application/pdf', headers: { 'content-type': 'application/pdf', 'content-range': 'bytes 0-1/2', 'x-preview-source-version': 'version' } });
      expect(fetcher.mock.calls[1][1].headers.Range).toBe('bytes=0-1');
      expect(await s.auth.gatewayWorkspaceResource(s.resource, { ...ref, operation: 'preview.release', previewSessionId: 'a'.repeat(32) })).toEqual({ released: true });
    } finally { await s.auth.close(); }
  });
  it('rejects redirects, over-budget bodies, expired tickets and offline resources without leaking upstream prose', async () => {
    const s = await authFixture(), fetcher = vi.fn(async () => new Response('not returned', { status: 403 }));
    vi.stubGlobal('fetch', fetcher);
    try {
      await expect(s.auth.gatewayWorkspaceResource({ ...s.resource, status: 'Stopped' }, { ...ref, operation: 'tree' })).rejects.toMatchObject({ code: 'RUNTIME_OFFLINE' });
      expect(fetcher).not.toHaveBeenCalled();
      await expect(s.auth.gatewayWorkspaceResource(s.resource, { ...ref, operation: 'tree' })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Gateway workspace resource failed' });
      fetcher.mockResolvedValueOnce(new Response('{}', { headers: { 'Content-Length': '10485761' } }));
      await expect(s.auth.gatewayWorkspaceResource(s.resource, { ...ref, operation: 'tree' })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
      s.pop.mockResolvedValueOnce({ BaseUrl: 'http://insecure.example', Key: 'offline-key' });
      await expect(s.auth.gatewayWorkspaceResource(s.resource, { ...ref, operation: 'tree' })).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
      s.pop.mockResolvedValueOnce({ BaseUrl: 'https://authorized-scene.example.test', Key: 'offline-key', ExpireTime: new Date(0).toISOString() });
      await expect(s.auth.gatewayWorkspaceResource(s.resource, { ...ref, operation: 'tree' })).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
    } finally { await s.auth.close(); }
  });
  it('does not send a resource request when the verified conversation owner differs from the selected runtime', async () => {
    const production = new ProductionIntegration({ authCode: 'offline-fixture' }, { clientId: 'offline-fixture' });
    vi.spyOn(production, 'target').mockReturnValue({ target: 'authorized-machine', scope: testScope, agents: [] });
    const resolve = vi.spyOn(production, 'resolveSummaryRuntime').mockResolvedValue('another-runtime');
    const request = vi.spyOn(production.authentication, 'gatewayWorkspaceResource');
    try {
      await expect(production.read(testScope, 'workspaceFiles', { conversationId: ref.conversationId, operation: 'tree' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(resolve).toHaveBeenCalledWith(testScope, ref.conversationId);
      expect(request).not.toHaveBeenCalled();
    } finally { await production.close(); }
  });
  it('proves the same immutable owner session through its manifest when CORS hides only the source-version header', async () => {
    const production = new ProductionIntegration({ authCode: 'offline-fixture' }, { clientId: 'offline-fixture' });
    vi.spyOn(production, 'target').mockReturnValue({ target: 'authorized-machine', scope: testScope, agents: [] });
    vi.spyOn(production, 'resolveSummaryRuntime').mockResolvedValue(testScope.runtimeId);
    production.directory.initialize({ principal: { tenantId: testScope.tenantId, userId: testScope.userId }, machines: [{ runtimeId: testScope.runtimeId, target: 'authorized-machine', name: 'Fixture', gatewayResource: { desktopId: 'authorized-desktop', regionId: 'cn-shanghai', status: 'Running' } }] });
    const wire = { bytes: new Uint8Array([1, 2]), status: 206, mimeType: 'application/pdf', headers: { 'content-range': 'bytes 0-1/2' } };
    const manifest = { ...descriptor(), kind: 'range-asset', size: 2, mimeType: 'application/pdf' };
    const transport = vi.spyOn(production.authentication, 'gatewayWorkspaceResource').mockImplementation(async (_resource, req) => (req as { operation: string }).operation === 'preview.read' ? wire : manifest);
    const params = { conversationId: ref.conversationId, operation: 'read', previewSessionId: manifest.previewSessionId, resourcePath: 'asset', range: { begin: 0, end: 2 } };
    try {
      const value = await production.read(testScope, 'remotePreview', params);
      expect(transport.mock.calls.map(call => (call[1] as { operation: string }).operation)).toEqual(['preview.read', 'preview.manifest']);
      expect(value.headers).not.toHaveProperty('x-preview-source-version');
      const result = (await resources(value).manager.requestRemotePreview({}, { ...ref, ...params })).data.resource;
      expect(result).toMatchObject({ sourceVersion: manifest.sourceVersion, sourceVersionEvidence: 'owner-manifest', bytes: wire.bytes });
      expect(result.headers).toEqual(wire.headers);
      await expect(resources(wire).manager.requestRemotePreview({}, { ...ref, ...params })).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
      await expect(resources({ ...value, ownerSourceSize: 3 }).manager.requestRemotePreview({}, { ...ref, ...params })).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
      transport.mockImplementation(async (_resource, req) => (req as { operation: string }).operation === 'preview.read' ? wire : { ...manifest, previewSessionId: 'f'.repeat(32) });
      await expect(production.read(testScope, 'remotePreview', params)).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
      transport.mockImplementation(async (_resource, req) => { if ((req as { operation: string }).operation === 'preview.read') return wire; throw Object.assign(new Error('Owner revoked the immutable snapshot'), { code: 'CONFLICT' }); });
      await expect(production.read(testScope, 'remotePreview', params)).rejects.toMatchObject({ code: 'CONFLICT' });
    } finally { await production.close(); }
  });
  it('saves artifact JSON through a capability-probed owner mutation and never fabricates its receipt', async () => {
    const production = new ProductionIntegration({ authCode: 'offline-fixture' }, { clientId: 'offline-fixture' });
    vi.spyOn(production, 'target').mockReturnValue({ target: 'authorized-machine', scope: testScope, agents: [] });
    vi.spyOn(production, 'admit').mockImplementation(() => {});
    const rpc = vi.spyOn(production, 'rpc').mockImplementation(async (_target, method) => method === 'initialize' ? { methods: ['gateway.saveArtifact'] } : { id: 'owner-artifact', updatedAt: 1710000000001 });
    try {
      const params = { conversationId: ref.conversationId, id: 'owner-artifact', kind: 'canvas', data: { layout: [{ id: 'owner-node', x: 2 }] }, messageId: 'owner-message' };
      expect(await production.command.execute({ key: 'offline-key', traceId: 'trace', scope: testScope, kind: 'artifact.save', params })).toMatchObject({ state: 'succeeded', result: { id: 'owner-artifact', updatedAt: 1710000000001 } });
      expect(rpc.mock.calls.map(call => call[1])).toEqual(['initialize', 'gateway.saveArtifact']);
      expect(rpc.mock.calls[1][2]).toEqual({ conversationId: ref.conversationId, id: 'owner-artifact', kind: 'canvas', data: params.data, msgId: 'owner-message' });
      rpc.mockResolvedValueOnce({ methods: [] });
      expect(await production.command.execute({ key: 'offline-key2', traceId: 'trace', scope: testScope, kind: 'artifact.save', params })).toMatchObject({ state: 'failed', code: 'UNSUPPORTED', failureEffect: 'none' });
    } finally { await production.close(); }
    const command = vi.fn(async (_ctx, _ref, _kind, _fields, _required, decode) => decode({ id: 'wrong', updatedAt: 1710000000001 }));
    const manager = new ConversationManager({ command });
    await expect(manager.saveConversationArtifact({}, { ...ref, id: 'owner-artifact', kind: 'canvas', data: {} })).rejects.toMatchObject({ code: 'PROTOCOL_ERROR', outcome: 'unknown' });
  });
});
