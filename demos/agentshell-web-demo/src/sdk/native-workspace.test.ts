import { describe, expect, it, vi } from 'vitest';
vi.mock('./sdk-bridge', () => ({ getSDKNativeAccess: vi.fn(), UNHANDLED: Symbol('unhandled') }));
import { NativeWorkspace } from './native-workspace';
import { UNHANDLED } from './sdk-bridge';

const ref = { runtimeId: 'runtime-owner', conversationId: 'conversation-owner' };
const environmentId = 'desktop:cn-shanghai:desktop-owner';
const snapshot = (data: unknown) => ({ data, projection: { phase: 'ready', coverage: 'complete' } });
function setup() {
  let epoch = 1;
  const controller = new AbortController();
  const descriptor = { previewSessionId: 'b'.repeat(32), kind: 'range-asset', mimeType: 'application/pdf', size: 4, sourceVersion: 'real-owner-version', expiresAt: Date.now() + 120000,
    policy: { sourceRead: false, sourceRange: true, derivedView: true, derivedExport: false, nativeOpen: false, clipboard: false } };
  const requestWorkspaceFiles = vi.fn(async (_ctx, req) => snapshot({ operation: req.operation, payload: { workspace: '/owner/workspace', relativePath: '', entries: [], truncated: false } }));
  const requestRemotePreview = vi.fn(async (_ctx, req) => req.operation === 'create' ? snapshot({ operation: 'create', descriptor })
    : req.operation === 'read' ? snapshot({ operation: 'read', resource: { bytes: new Uint8Array([1, 2, 3, 4]).slice(req.range?.begin ?? 0, req.range?.end ?? 4), status: 206, mimeType: 'application/pdf', headers: { 'x-preview-source-version': descriptor.sourceVersion } } })
      : snapshot({ operation: req.operation, alive: true, released: true, descriptor: { ...descriptor, expiresAt: Date.now() + 120000 } }));
  const saveConversationArtifact = vi.fn(async (_ctx, req) => ({ ...ref, id: req.id, updatedAt: Date.now() }));
  const syncConversation = vi.fn(async () => ({ state: 'ready' }));
  const indexChanged = vi.fn(), reference = vi.fn(async (_lease, conversationId) => ({ ...ref, conversationId }));
  const selected = vi.fn(async () => ({ runtime: { runtimeId: ref.runtimeId }, desktop: { runtimeId: ref.runtimeId, desktopId: 'desktop-owner', regionId: 'cn-shanghai' } }));
  const lease = () => ({ authEpoch: epoch, context: { signal: controller.signal }, resources: { requestWorkspaceFiles, requestRemotePreview }, conversations: { saveConversationArtifact, syncConversation } });
  const checked = async <T>(value: ReturnType<typeof lease>, task: Promise<T>) => { const result = await task; if (value.authEpoch !== epoch || controller.signal.aborted) throw Object.assign(new Error('SDK auth changed'), { code: 'UNAUTHENTICATED' }); return result; };
  const api = new NativeWorkspace({ lease, checked, reference, selected, indexChanged, envelope: (value: ReturnType<typeof lease>) => ({ runtimeId: 'host', runtimeGeneration: value.authEpoch }) } as never);
  return { api, requestWorkspaceFiles, requestRemotePreview, saveConversationArtifact, syncConversation, indexChanged, reference, selected, descriptor, revoke: () => { epoch++; controller.abort(); } };
}
describe('original Shell workspace native commands over the SDK', () => {
  it('passes session IDs and bounded file parameters to the single public ResourceManager', async () => {
    const s = setup();
    expect(await s.api.invoke('agent_gateway_workspace_file_request', { request: { operation: 'tree', sessionId: ref.conversationId, parameters: { path: '', includeHidden: false, unused: undefined }, expectedEnvironmentId: environmentId } })).toEqual({ workspace: '/owner/workspace', relativePath: '', entries: [], truncated: false });
    expect(s.requestWorkspaceFiles.mock.calls[0][1]).toEqual({ ...ref, operation: 'tree', parameters: { path: '', includeHidden: false } });
  });
  it('does not turn an opaque workspace reference or another desktop into filesystem authority', async () => {
    const s = setup();
    await expect(s.api.invoke('agent_gateway_workspace_file_request', { request: { operation: 'tree', sessionId: ref.conversationId, expectedEnvironmentId: 'opaque-workspace-ref' } })).rejects.toMatchObject({ code: 'CONFLICT' });
    s.selected.mockResolvedValueOnce({ runtime: { runtimeId: 'other' }, desktop: { runtimeId: 'other', desktopId: 'other', regionId: 'cn-shanghai' } });
    await expect(s.api.invoke('agent_gateway_workspace_file_request', { request: { operation: 'tree', sessionId: ref.conversationId } })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(s.requestWorkspaceFiles).not.toHaveBeenCalled();
  });
  it('persists artifact layout using its actual child owner and signals success only after a confirmed SDK write', async () => {
    const s = setup(), artifact = { id: 'owner-artifact', conversationId: 'actual-child', turnId: 'owner-turn', kind: 'canvas', data: { layout: [{ id: 'owner-node', x: 42 }] }, createdAt: 1710000000000, updatedAt: 1710000000001 };
    expect(await s.api.invoke('agent_runtime_save_conversation_artifact', { params: { artifact } })).toEqual({ runtimeId: 'host', runtimeGeneration: 1, conversationId: 'actual-child' });
    const { updatedAt: _time, ...expected } = artifact;
    expect(s.saveConversationArtifact.mock.calls[0][1]).toEqual({ ...ref, ...expected });
    expect(s.syncConversation.mock.invocationCallOrder[0]).toBeLessThan(s.saveConversationArtifact.mock.invocationCallOrder[0]);
    expect(s.indexChanged).toHaveBeenCalledWith(expect.objectContaining({ authEpoch: 1 }), 'actual-child', 'updated');
    s.saveConversationArtifact.mockRejectedValueOnce(Object.assign(new Error('owner write unknown'), { code: 'OUTCOME_UNKNOWN', outcome: 'unknown' }));
    await expect(s.api.invoke('agent_runtime_save_conversation_artifact', { params: { artifact } })).rejects.toMatchObject({ code: 'OUTCOME_UNKNOWN' });
    expect(s.indexChanged).toHaveBeenCalledTimes(1);
    s.syncConversation.mockResolvedValueOnce({ state: 'initializing' });
    await expect(s.api.invoke('agent_runtime_save_conversation_artifact', { params: { artifact } })).rejects.toMatchObject({ code: 'SYNC_NOT_READY' });
    expect(s.saveConversationArtifact).toHaveBeenCalledTimes(2);
  });
  it('preserves the real owner preview descriptor and source version for bounded range reads', async () => {
    const s = setup();
    const result = await s.api.invoke('agent_gateway_remote_preview_start', { request: { conversationId: ref.conversationId, relativePath: 'owner.pdf', expectedEnvironmentId: environmentId } }) as Record<string, unknown>;
    expect(result).toMatchObject({ kind: 'range-asset', sourceVersion: s.descriptor.sourceVersion, size: 4, policy: s.descriptor.policy, environmentId });
    expect(result.handleId).toMatch(/^[0-9a-f]{32}$/);
    expect(result).not.toHaveProperty('previewSessionId');
    expect(await s.api.invoke('agent_gateway_remote_preview_read_range', { handleId: result.handleId, begin: 1, end: 4 })).toEqual(new Uint8Array([2, 3, 4]));
    expect(s.requestRemotePreview.mock.calls.at(-1)?.[1]).toEqual({ ...ref, operation: 'read', previewSessionId: s.descriptor.previewSessionId, resourcePath: 'asset', range: { begin: 1, end: 4 } });
    expect(await s.api.previewResource(String(result.handleId))).toMatchObject({ status: 200, mimeType: 'application/pdf', bytes: new Uint8Array([1, 2, 3, 4]) });
  });
  it('opens an attachment through its real owner session and serves Office resources without claiming a local path', async () => {
    const s = setup();
    Object.assign(s.descriptor, { kind: 'web-session', mimeType: 'application/office', entryPath: 'index.html' });
    const result = await s.api.invoke('agent_gateway_remote_preview_start', { request: { conversationId: ref.conversationId, attachmentId: 'owner-attachment', relativePath: null, expectedEnvironmentId: environmentId } }) as Record<string, unknown>;
    expect(s.requestRemotePreview.mock.calls[0][1]).toEqual({ ...ref, operation: 'create', attachmentId: 'owner-attachment' });
    expect(result).toMatchObject({ kind: 'web-session', entryPath: '/' });
    expect(result).not.toHaveProperty('localPath');
    await s.api.previewResource(String(result.handleId));
    expect(s.requestRemotePreview.mock.calls.at(-1)?.[1]).toEqual({ ...ref, operation: 'read', previewSessionId: s.descriptor.previewSessionId, resourcePath: 'resources/index.html' });
  });
  it('touches and releases the actual remote session and fences all handles on logout', async () => {
    const s = setup(), result = await s.api.invoke('agent_gateway_remote_preview_start', { request: { conversationId: ref.conversationId, relativePath: 'owner.pdf' } }) as { handleId: string };
    expect(await s.api.invoke('agent_gateway_remote_preview_touch', result)).toBe(true);
    expect(await s.api.invoke('agent_gateway_remote_preview_release', result)).toBe(true);
    expect(await s.api.previewResource(result.handleId)).toBeUndefined();
    const next = await s.api.invoke('agent_gateway_remote_preview_start', { request: { conversationId: ref.conversationId, relativePath: 'owner.pdf' } }) as { handleId: string };
    s.revoke();
    expect(await s.api.previewResource(next.handleId)).toBeUndefined();
    expect(await s.api.invoke('agent_gateway_remote_preview_read_range', { handleId: next.handleId, begin: 0, end: 1 })).toBe(UNHANDLED);
  });
  it('keeps source changes, authorization failures and incomplete reads visible to the caller', async () => {
    const s = setup(), result = await s.api.invoke('agent_gateway_remote_preview_start', { request: { conversationId: ref.conversationId, relativePath: 'owner.pdf' } }) as { handleId: string };
    s.descriptor.sourceVersion = 'new-owner-version';
    s.requestRemotePreview.mockResolvedValueOnce(snapshot({ operation: 'read', resource: { bytes: new Uint8Array([1]), status: 206, mimeType: 'application/pdf', headers: { 'x-preview-source-version': 'different-version' } } }));
    await expect(s.api.invoke('agent_gateway_remote_preview_read_range', { handleId: result.handleId, begin: 0, end: 1 })).rejects.toMatchObject({ code: 'CONFLICT' });
    s.requestWorkspaceFiles.mockResolvedValueOnce({ ...snapshot({ operation: 'tree', payload: {} }), projection: { phase: 'loading', coverage: 'complete' } });
    await expect(s.api.invoke('agent_gateway_workspace_file_request', { request: { operation: 'tree', sessionId: ref.conversationId } })).rejects.toMatchObject({ code: 'SYNC_NOT_READY' });
  });
  it('renews only from the owner manifest and retains the absolute session budget', async () => {
    vi.useFakeTimers();
    try {
      const s = setup(), result = await s.api.invoke('agent_gateway_remote_preview_start', { request: { conversationId: ref.conversationId, relativePath: 'owner.pdf' } }) as { handleId: string };
      vi.advanceTimersByTime(100000);
      expect(await s.api.invoke('agent_gateway_remote_preview_touch', result)).toBe(true);
      vi.advanceTimersByTime(30000);
      expect(await s.api.previewResource(result.handleId, '', { begin: 0, end: 1 })).toBeDefined();
      s.requestRemotePreview.mockResolvedValueOnce(snapshot({ operation: 'touch', alive: true, descriptor: { ...s.descriptor, expiresAt: Date.now() + 1000000 } }));
      expect(await s.api.invoke('agent_gateway_remote_preview_touch', result)).toBe(true);
      vi.advanceTimersByTime(770001);
      expect(await s.api.previewResource(result.handleId)).toBeUndefined();
    } finally { vi.useRealTimers(); }
  });
  it('retires local handles after owner release fails and frees the preview budget', async () => {
    const s = setup(), ids: string[] = [];
    for (let i = 0; i < 8; i++) ids.push((await s.api.invoke('agent_gateway_remote_preview_start', { request: { conversationId: ref.conversationId, relativePath: 'owner.pdf' } }) as { handleId: string }).handleId);
    for (const code of ['NOT_FOUND', 'RUNTIME_OFFLINE']) {
      const handleId = ids.pop()!;
      s.requestRemotePreview.mockRejectedValueOnce(Object.assign(new Error('Owner release failed'), { code }));
      await expect(s.api.invoke('agent_gateway_remote_preview_release', { handleId })).rejects.toMatchObject({ code });
      expect(await s.api.previewResource(handleId)).toBeUndefined();
      ids.push((await s.api.invoke('agent_gateway_remote_preview_start', { request: { conversationId: ref.conversationId, relativePath: 'owner.pdf' } }) as { handleId: string }).handleId);
    }
    vi.useFakeTimers();
    try {
      vi.advanceTimersByTime(120001);
      expect(await s.api.invoke('agent_gateway_remote_preview_release', { handleId: ids[0] })).toBe(false);
    } finally { vi.useRealTimers(); }
  });
  it('accepts an owner-manifest version proof and rejects any version change without fabricating a header', async () => {
    const s = setup(), result = await s.api.invoke('agent_gateway_remote_preview_start', { request: { conversationId: ref.conversationId, relativePath: 'owner.pdf' } }) as { handleId: string };
    const resource = { bytes: new Uint8Array([1]), status: 206, mimeType: 'application/pdf', headers: { 'content-range': 'bytes 0-0/4' }, sourceVersion: s.descriptor.sourceVersion, sourceVersionEvidence: 'owner-manifest' };
    s.requestRemotePreview.mockResolvedValueOnce(snapshot({ operation: 'read', resource }));
    expect(await s.api.invoke('agent_gateway_remote_preview_read_range', { handleId: result.handleId, begin: 0, end: 1 })).toEqual(new Uint8Array([1]));
    s.requestRemotePreview.mockResolvedValueOnce(snapshot({ operation: 'read', resource: { ...resource, sourceVersion: 'owner-replaced-file' } }));
    await expect(s.api.invoke('agent_gateway_remote_preview_read_range', { handleId: result.handleId, begin: 0, end: 1 })).rejects.toMatchObject({ code: 'CONFLICT' });
  });
  it('shares a 45-second deadline across chunk reads and never starts another chunk after timeout', async () => {
    vi.useFakeTimers();
    try {
      const s = setup(); s.descriptor.size = 3 * 1048576;
      const { handleId } = await s.api.invoke('agent_gateway_remote_preview_start', { request: { conversationId: ref.conversationId, relativePath: 'owner.pdf' } }) as { handleId: string };
      const contexts: Array<{ timeout: number; signal: AbortSignal }> = [], starts: number[] = [];
      s.requestRemotePreview.mockImplementation(async (context, req) => {
        contexts.push(context); starts.push(req.range.begin);
        // Deliberately model a transport delivering late despite cancellation.
        await new Promise(resolve => setTimeout(resolve, 26000));
        return snapshot({ operation: 'read', resource: { bytes: new Uint8Array(req.range.end - req.range.begin), status: 206, mimeType: 'application/pdf', sourceVersion: s.descriptor.sourceVersion, headers: {} } });
      });
      const task = s.api.previewResource(handleId), rejected = expect(task).rejects.toMatchObject({ code: 'TIMEOUT' });
      await vi.advanceTimersByTimeAsync(26000);
      expect(starts).toEqual([0, 1048576]); expect(contexts[0].timeout).toBe(45000); expect(contexts[1].timeout).toBe(19000);
      await vi.advanceTimersByTimeAsync(19001); await rejected;
      expect(contexts.every(context => context.signal.aborted)).toBe(true);
      await vi.advanceTimersByTimeAsync(60000); expect(starts).toEqual([0, 1048576]);
    } finally { vi.useRealTimers(); }
  });
  it('aborts an in-flight body with its auth lease without starting another SDK read', async () => {
    vi.useFakeTimers();
    try {
      const s = setup(); s.descriptor.size = 2 * 1048576;
      const { handleId } = await s.api.invoke('agent_gateway_remote_preview_start', { request: { conversationId: ref.conversationId, relativePath: 'owner.pdf' } }) as { handleId: string };
      const signals: AbortSignal[] = [];
      s.requestRemotePreview.mockImplementation(async (context, req) => {
        signals.push(context.signal);
        await new Promise(resolve => setTimeout(resolve, 70000));
        return snapshot({ operation: 'read', resource: { bytes: new Uint8Array(req.range.end - req.range.begin), status: 206, mimeType: 'application/pdf', sourceVersion: s.descriptor.sourceVersion, headers: {} } });
      });
      const task = s.api.previewResource(handleId), rejected = expect(task).rejects.toMatchObject({ code: 'CANCELLED' });
      s.revoke(); await rejected; expect(signals[0].aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(100000); expect(signals).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });
});
