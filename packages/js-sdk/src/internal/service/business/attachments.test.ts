import { expect, it, vi } from 'vitest';
import { AttachmentAdapter, type AttachmentPorts, maxAttachmentBytes } from './attachments';
import { testScope } from './test-fixture';
import { BusinessError } from './common';
import { messageBlocks } from './message-blocks';

function fixture() {
  const calls: { method: string; params: Record<string, any> }[] = [];
  const ref = { id: 'durable', kind: 'text', name: 'notes.txt', mime: 'text/plain', size: 3 };
  const upload = vi.fn(async () => new Response(null, { status: 200, headers: { ETag: 'etag' } }));
  let valid = true;
  const ports: AttachmentPorts = {
    check() { if (!valid) throw new BusinessError('FORBIDDEN', 'revoked'); },
    owns: vi.fn(async () => false),
    rpc: vi.fn(async (method, params) => {
      calls.push({ method, params });
      if (method === 'gateway.stageAttachmentRemote') return { staged: { draftId: 'op', attachment: { ...ref, id: 'provisional' }, status: 'uploading' }, transfer: { id: 'transfer', state: 'uploading', parts: [{ partNumber: 1, method: 'PUT', url: 'https://storage.example/object?signature=secret', headers: {} }] } };
      if (method === 'gateway.completeAttachmentUpload') return { draftId: 'op', attachment: ref, status: 'ready' };
      if (method === 'gateway.commitDraftAttachments') return [ref];
      if (method === 'gateway.prepareAttachmentsForTurn') return [{ type: 'text', text: 'read' }, { type: 'local_path', attachmentId: ref.id, path: '/gateway/notes.txt' }];
      if (method === 'gateway.discardDraftAttachments') return { ok: true };
      if (method === 'gateway.getAttachmentHostPreview') return { attachmentId: ref.id, previewUrl: 'https://storage.example/file?Expires=4102444800' };
      throw new Error(method);
    }),
  };
  return { adapter: new AttachmentAdapter(upload), ports, calls, ref, upload, revoke() { valid = false; } };
}
const file = () => new Blob(['abc'], { type: 'text/plain' });
it('uses signed PUT, commits the final ID, and preserves canonical input separately from execution content', async () => {
  const f = fixture();
  expect(await f.adapter.stage(testScope, 'conversation', file(), 'notes.txt', 'op', f.ports)).toEqual({ attachmentId: 'durable', name: 'notes.txt', mime: 'text/plain', size: '3' });
  expect(f.calls[0].params).toMatchObject({ conversationId: 'conversation', draftId: 'op', size: 3, idempotencyKey: 'op' });
  expect(f.calls[0].params.sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(f.calls[0].params).not.toHaveProperty('bytesBase64');
  expect(f.upload.mock.calls[0]).toEqual(['https://storage.example/object?signature=secret', expect.objectContaining({ credentials: 'omit', redirect: 'error', body: expect.any(ArrayBuffer) })]);
  expect(f.calls[1].params).toMatchObject({ attachmentId: 'provisional', transferId: 'transfer', completedParts: [{ PartNumber: 1, ETag: 'etag' }] });
  const prepared = await f.adapter.prepare(testScope, 'conversation', ['durable'], 'read', f.ports);
  expect(prepared.inputParts).toEqual([{ type: 'text', text: 'read' }, { type: 'attachment', attachmentId: 'durable', kind: 'text', name: 'notes.txt', mime: 'text/plain', size: 3 }]);
  expect(prepared.inputParts).not.toEqual(prepared.content);
  await f.adapter.prepare(testScope, 'conversation', ['durable'], 'read', f.ports);
  expect(f.calls.filter(c => c.method === 'gateway.commitDraftAttachments')).toHaveLength(1);
  await expect(f.adapter.discard(testScope, 'conversation', 'durable', f.ports)).rejects.toMatchObject({ code: 'CONFLICT' });
});
it('refuses cross-conversation and old-login references before any Gateway mutation', async () => {
  const f = fixture(); await f.adapter.stage(testScope, 'c', file(), 'notes.txt', 'op', f.ports);
  const count = f.calls.length;
  for (const [scope, conversationId] of [[testScope, 'other'], [{ ...testScope, authGeneration: 'next' }, 'c']] as const) {
    await expect(f.adapter.prepare(scope, conversationId, ['durable'], '', f.ports)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  }
  expect(f.calls).toHaveLength(count);
  await expect(f.adapter.access(testScope, 'other', 'durable', f.ports)).rejects.toMatchObject({ code: 'NOT_FOUND' });
});
it('does not complete a failed PUT or an upload without an exposed ETag', async () => {
  for (const response of [new Response(null, { status: 403 }), new Response(null, { status: 200 })]) {
    const f = fixture(); f.upload.mockResolvedValueOnce(response);
    await expect(f.adapter.stage(testScope, 'c', file(), 'notes.txt', 'op', f.ports)).rejects.toBeInstanceOf(BusinessError);
    expect(f.calls.map(c => c.method)).toEqual(['gateway.stageAttachmentRemote']);
  }
});
it('stops at an authorization change after upload, and never forwards bytes to a revoked Runtime', async () => {
  const f = fixture(); f.upload.mockImplementationOnce(async () => { f.revoke(); return new Response(null, { status: 200, headers: { ETag: 'etag' } }); });
  await expect(f.adapter.stage(testScope, 'c', file(), 'notes.txt', 'op', f.ports)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(f.calls).toHaveLength(1);
});
it('validates size before allocation/upload and rejects unsafe signed targets', async () => {
  const f = fixture();
  await expect(f.adapter.stage(testScope, 'c', new Blob(), 'notes.txt', 'op', f.ports)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  await expect(f.adapter.stage(testScope, 'c', new Blob([new Uint8Array(maxAttachmentBytes + 1)]), 'notes.txt', 'op', f.ports)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  expect(f.calls).toHaveLength(0);
  f.ports.rpc = vi.fn(async () => ({ staged: { draftId: 'op', attachment: f.ref }, transfer: { state: 'uploading', parts: [{ partNumber: 1, method: 'PUT', url: 'http://storage.example/object', headers: {} }] } }));
  await expect(f.adapter.stage(testScope, 'c', file(), 'notes.txt', 'op', f.ports)).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
  expect(f.upload).not.toHaveBeenCalled();
});
it('only discards a confirmed staged draft and rejects use after discard', async () => {
  const f = fixture(); await f.adapter.stage(testScope, 'c', file(), 'notes.txt', 'op', f.ports);
  expect(await f.adapter.discard(testScope, 'c', 'durable', f.ports)).toEqual({ state: 'discarded' });
  expect(f.calls.at(-1)).toEqual({ method: 'gateway.discardDraftAttachments', params: { draftId: 'op', attachmentIds: ['durable'] } });
  await expect(f.adapter.prepare(testScope, 'c', ['durable'], '', f.ports)).rejects.toMatchObject({ code: 'NOT_FOUND' });
});
it('releases committed draft receipts only after message acceptance; durable access needs replica ownership', async () => {
  const f = fixture(); await f.adapter.stage(testScope, 'c', file(), 'notes.txt', 'op', f.ports);
  await f.adapter.prepare(testScope, 'c', ['durable'], 'read', f.ports);
  f.adapter.accepted(testScope, 'other', ['durable']);
  expect(await f.adapter.access(testScope, 'c', 'durable', f.ports)).toHaveProperty('url');
  f.adapter.accepted(testScope, 'c', ['durable']);
  await expect(f.adapter.prepare(testScope, 'c', ['durable'], 'read', f.ports)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(f.adapter.access(testScope, 'c', 'durable', f.ports)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  f.ports.owns = vi.fn(async (id, conversationId) => id === 'durable' && conversationId === 'c');
  expect(await f.adapter.access(testScope, 'c', 'durable', f.ports)).toHaveProperty('url');
});
it('uses the durable UUID returned by commit, while retaining the staged handle for safe retry and cleanup', async () => {
  const f = fixture(); await f.adapter.stage(testScope, 'c', file(), 'notes.txt', 'op', f.ports);
  const originalRPC = f.ports.rpc;
  f.ports.rpc = vi.fn(async (method, params, id) => {
    if (method === 'gateway.commitDraftAttachments') return [{ ...f.ref, id: 'committed' }];
    if (method === 'gateway.prepareAttachmentsForTurn') {
      expect(params.parts).toContainEqual(expect.objectContaining({ attachmentId: 'committed' }));
      return [{ type: 'local_path', attachmentId: 'committed', path: '/gateway/notes.txt' }];
    }
    return originalRPC(method, params, id);
  });
  expect((await f.adapter.prepare(testScope, 'c', ['durable'], '', f.ports)).inputParts).toEqual([expect.objectContaining({ attachmentId: 'committed' })]);
  await f.adapter.prepare(testScope, 'c', ['durable'], '', f.ports);
  expect(vi.mocked(f.ports.rpc).mock.calls.filter(([method]) => method === 'gateway.commitDraftAttachments')).toHaveLength(1);
  f.adapter.accepted(testScope, 'c', ['durable']);
  await expect(f.adapter.prepare(testScope, 'c', ['durable'], '', f.ports)).rejects.toMatchObject({ code: 'NOT_FOUND' });
});
it('returns only an owned HTTPS access URL with a verifiable expiry; local host paths are unsupported', async () => {
  const f = fixture(); await f.adapter.stage(testScope, 'c', file(), 'notes.txt', 'op', f.ports);
  expect(await f.adapter.access(testScope, 'c', 'durable', f.ports)).toEqual({ url: 'https://storage.example/file?Expires=4102444800', expiresAt: '4102444800000' });
  for (const previewUrl of ['file:///gateway/file', 'https://storage.example/file', 'https://storage.example/file?Expires=1']) {
    f.ports.rpc = vi.fn(async () => ({ attachmentId: 'durable', previewUrl }));
    await expect(f.adapter.access(testScope, 'c', 'durable', f.ports)).rejects.toBeInstanceOf(BusinessError);
  }
});
it('projects text and canonical attachments together without leaking execution paths or duplicating text', () => {
  expect(messageBlocks({ content: 'read', inputParts: [{ type: 'text', text: 'read' }, { type: 'attachment', attachmentId: 'a', name: 'notes.txt', mime: 'text/plain' }], parts: [{ type: 'local_path', path: '/secret/gateway/file' }] })).toEqual([{ kind: 'text', text: 'read' }, { kind: 'attachment', attachmentId: 'a', name: 'notes.txt', mime: 'text/plain' }]);
  expect(messageBlocks({ content: '', inputParts: [{ type: 'attachment', attachmentId: 'a', name: 'notes.txt' }] })).toEqual([{ kind: 'attachment', attachmentId: 'a', name: 'notes.txt' }]);
});
