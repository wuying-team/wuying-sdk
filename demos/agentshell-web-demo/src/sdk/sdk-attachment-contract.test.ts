import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Service } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/service';
import { FixtureIntegration, testScope } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/service/business/test-fixture';
import { ProductionIntegration } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/internal/integrate/gateway/production-integration';
import { ResourceManager } from '../../.cache/sdk-compat/wuying-sdk-nodejs/src/manager/resource-manager';

const closes: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of closes.splice(0)) await close(); vi.restoreAllMocks(); });
function fixture(methods = ['gateway.getAttachment', 'gateway.deleteAttachment', 'gateway.uploadAttachment', 'gateway.stageAttachmentFromCloudFile']) {
  const production = new ProductionIntegration({ authCode: 'offline-fixture' }, { clientId: 'offline-fixture' });
  vi.spyOn(production as any, 'target').mockReturnValue({ target: 'authorized-fixture', scope: testScope, agents: [] });
  const rpc = vi.spyOn(production as any, 'rpc').mockImplementation(async (...args: unknown[]) => {
    if (args[1] === 'initialize') return { methods };
    throw new Error('Unexpected offline fixture method');
  });
  const integration = new FixtureIntegration(production.command);
  Object.assign(integration, { read: production.read.bind(production) });
  const service = new Service(integration, new IDBFactory(), crypto.randomUUID());
  closes.push(async () => { await service.close(); await production.close(); });
  return { production, service, resources: new ResourceManager(service), rpc,
    reply(handler: (method: string, params: Record<string, any>) => unknown) {
      rpc.mockImplementation(async (...args: unknown[]) => args[1] === 'initialize' ? { methods } : handler(args[1] as string, args[2] as Record<string, any>));
    } };
}
const staged = (draftId = 'draft', source = 'picker') => ({ draftId, attachment: { id: 'draft-att-owner', kind: 'text', name: 'notes.txt', mime: 'text/plain', size: 3 },
  source, status: 'ready', previewText: 'abc', createdAt: 12345, expiresAt: 0 });
const record = () => ({ id: 'owner-attachment', conversationId: 'conversation', turnId: null, kind: 'text', source: 'paste', originalName: 'notes.txt', mime: 'text/plain', size: 3,
  sha256: null, localPath: '/owner/notes.txt', workspacePath: null, textCachePath: null, previewText: 'abc', metadata: null, retention: 'conversation', status: 'ready', createdAt: 12345, updatedAt: 12346 });

describe('formal attachment owner SDK contract', () => {
  it('retains real staged metadata including zero expiry and forwards the caller source without changing old defaults', async () => {
    const s = fixture();
    s.reply((method, params) => {
      expect(method).toBe('gateway.stageAttachmentRemote');
      expect(params.source).toBe('drag');
      return { staged: staged(params.draftId, params.source), transfer: { state: 'ready' } };
    });
    expect(await s.resources.stageDraftAttachment({}, { runtimeId: 'runtime', draftId: 'draft', file: new Blob(['abc'], { type: 'text/plain' }), name: 'notes.txt', uploadId: 'upload', source: 'drag' }))
      .toMatchObject({ attachmentId: 'draft-att-owner', draftId: 'draft', kind: 'text', status: 'ready', source: 'drag', createdAt: '12345', expiresAt: '0', previewText: 'abc' });
    s.reply((_method, params) => { expect(params.source).toBe('picker'); return { staged: staged(params.draftId), transfer: { state: 'ready' } }; });
    await s.resources.stageDraftAttachment({}, { runtimeId: 'runtime', draftId: 'draft-legacy', file: new Blob(['abc'], { type: 'text/plain' }), name: 'notes.txt', uploadId: 'legacy' });
  });
  it('uses an advertised owner preview, validates its identity, and excludes private response fields', async () => {
    const s = fixture(); s.reply((method, params) => {
      expect([method, params]).toEqual(['gateway.getAttachment', { attachmentId: 'owner-attachment', conversationId: 'conversation' }]);
      return { attachmentId: 'owner-attachment', kind: 'text', title: 'notes.txt', text: 'abc', localPath: '/owner/notes.txt', privateGrant: 'discard' };
    });
    const value = await s.resources.getAttachmentPreview({}, { runtimeId: 'runtime', conversationId: 'conversation', attachmentId: 'owner-attachment' });
    expect(value).toMatchObject({ data: { attachmentId: 'owner-attachment', localPath: '/owner/notes.txt' }, projection: { phase: 'ready', coverage: 'complete', readinessDomain: 'summaries' } });
    expect(value.data).not.toHaveProperty('privateGrant');
    s.reply(() => ({ attachmentId: 'other', kind: 'text' }));
    await expect(s.resources.getAttachmentPreview({}, { runtimeId: 'runtime', attachmentId: 'owner-attachment' })).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
  });
  it('does not call an unadvertised preview or delete method', async () => {
    const s = fixture([]);
    await expect(s.resources.getAttachmentPreview({}, { runtimeId: 'runtime', attachmentId: 'owner-attachment' })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    await expect(s.resources.deleteAttachment({}, { runtimeId: 'runtime', attachmentId: 'owner-attachment' })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(s.rpc.mock.calls.every(call => call[1] === 'initialize')).toBe(true);
  });
  it('rejects stale, oversized and executable image-preview representations', async () => {
    const s = fixture();
    for (const [delta, code] of [[{ readProjection: { stale: true } }, 'SYNC_NOT_READY'], [{ text: 'x'.repeat(15_000_001) }, 'UNSUPPORTED'], [{ dataUrl: 'data:text/html;base64,PHNjcmlwdD4=' }, 'UNSUPPORTED']] as const) {
      s.reply(() => ({ attachmentId: 'owner-attachment', kind: 'text', ...delta }));
      await expect(s.resources.getAttachmentPreview({}, { runtimeId: 'runtime', attachmentId: 'owner-attachment' })).rejects.toMatchObject({ code });
    }
  });
  it('deletes only through the explicit owner method and requires its confirmation', async () => {
    const s = fixture(); s.reply((method, params) => {
      expect([method, params]).toEqual(['gateway.deleteAttachment', { attachmentId: 'owner-attachment', conversationId: 'conversation' }]);
      return { ok: true };
    });
    expect(await s.resources.deleteAttachment({}, { runtimeId: 'runtime', conversationId: 'conversation', attachmentId: 'owner-attachment' })).toEqual({ state: 'deleted' });
    s.reply(() => ({ ok: false }));
    await expect(s.resources.deleteAttachment({ timeout: 1000 }, { runtimeId: 'runtime', attachmentId: 'owner-attachment' })).rejects.toMatchObject({ code: 'OUTCOME_UNKNOWN' });
    expect(s.rpc.mock.calls.filter(call => call[1] === 'gateway.deleteAttachment')).toHaveLength(2);
  });
  it('preserves the complete legacy upload receipt and rejects oversized bytes before any business RPC', async () => {
    const s = fixture(); s.reply((method, params) => { expect(method).toBe('gateway.uploadAttachment'); expect(params.bytesBase64).toBe('YWJj'); return record(); });
    expect(await s.resources.uploadAttachmentBytes({}, { runtimeId: 'runtime', conversationId: 'conversation', fileName: 'notes.txt', mime: 'text/plain', bytesBase64: 'YWJj', source: 'paste' })).toEqual(record());
    s.rpc.mockClear();
    await expect(Promise.resolve().then(() => s.resources.uploadAttachmentBytes({}, { runtimeId: 'runtime', conversationId: 'conversation', fileName: 'notes.txt', bytesBase64: btoa('a'.repeat(10485761)), source: 'paste' }))).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(s.rpc).not.toHaveBeenCalled();
  });
  it('imports cloud bytes through the owner without fetching or returning its signed URL', async () => {
    const s = fixture(), fetch = vi.spyOn(globalThis, 'fetch');
    s.reply((method, params) => {
      expect(method).toBe('gateway.stageAttachmentFromCloudFile'); expect(params.sourceOssUrl).toBe('https://storage.example/object?signature=offline-fixture');
      return { staged: staged(params.draftId, params.source), transfer: { state: 'ready' } };
    });
    const result = await s.resources.stageDraftCloudAttachment({}, { runtimeId: 'runtime', draftId: 'draft', uploadId: 'upload', fileName: 'notes.txt', size: 3,
      sourceOssUrl: 'https://storage.example/object?signature=offline-fixture', sourceOrigin: 'personal', sourceFileId: 'owner-file' });
    expect(result).toMatchObject({ attachmentId: 'draft-att-owner', kind: 'text', source: 'picker', createdAt: '12345' });
    expect(JSON.stringify(result)).not.toContain('signature'); expect(fetch).not.toHaveBeenCalled();
  });
});
