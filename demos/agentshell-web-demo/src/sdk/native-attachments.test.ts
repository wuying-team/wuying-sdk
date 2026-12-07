import { readFileSync } from 'node:fs';
import * as ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NativeAttachments, toSDKMessageInput } from './native-attachments';
import { clearBrowserFiles, registerBrowserFile } from '../platform/files';
import { attachmentKindForSize } from '../../.cache/shell/src/lib/attachment-file-policy';

afterEach(() => clearBrowserFiles());
function originalFunction(path: string, name: string) {
  const source = ts.createSourceFile(path, readFileSync(new URL(`../../.cache/shell/src/${path}`, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
  const node = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  if (!node) throw new Error(`Original ${name} consumer moved`);
  return ts.transpileModule(node.getText(source).replace(/^export\s+/, ''), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
}
const draftConsumerCode = ['stagedToDraft', 'draftToInputPart', 'attachmentKindToDraftKind'].map(name => originalFunction('hooks/useComposerAttachments.ts', name)).join('\n');
const originalDraft = new Function('attachmentKindForSize', `${draftConsumerCode};return {stagedToDraft,draftToInputPart};`)(attachmentKindForSize);
const originalPrepareCode = originalFunction('hooks/useAcpChat.ts', 'prepareConversationInputParts');
const staged = { attachmentId: 'draft-att-owner', name: 'notes.txt', mime: 'text/plain', size: '3', draftId: 'conversation', kind: 'text', source: 'picker', status: 'ready', previewText: 'abc', createdAt: '10', expiresAt: '20' };
function fixture() {
  let epoch = 1;
  const resources = {
    stageDraftAttachment: vi.fn(async () => ({ ...staged })),
    stageDraftCloudAttachment: vi.fn(async () => ({ ...staged })),
    commitDraftAttachments: vi.fn(async () => [{ attachmentId: 'committed-owner', kind: 'text', name: 'notes.txt', mime: 'text/plain', size: '3' }]),
    discardDraftAttachments: vi.fn(async () => ({ state: 'discarded' })),
    listDraftAttachments: vi.fn(async () => ({ data: { items: [{ attachmentId: 'draft-att-owner' }] } })),
    getAttachmentPreview: vi.fn(async () => ({ data: { attachmentId: 'committed-owner', kind: 'text', title: 'notes.txt', text: 'abc', localPath: '/owner/notes.txt' } })),
    deleteAttachment: vi.fn(async () => ({ state: 'deleted' })),
    uploadAttachmentBytes: vi.fn(async () => ({ id: 'committed-owner', conversationId: 'conversation', kind: 'text', originalName: 'notes.txt', mime: 'text/plain', size: 3 })),
  };
  const conversations = { syncConversation: vi.fn(async () => ({ state: 'ready' })) };
  const lease = { authEpoch: 1, resources, conversations, context: {} };
  const getLease = vi.fn(() => ({ ...lease, authEpoch: epoch }));
  const checked = async (captured: typeof lease, promise: Promise<unknown>) => {
    const value = await promise; if (captured.authEpoch !== epoch) throw Object.assign(new Error('Session revoked'), { code: 'UNAUTHENTICATED', outcome: 'unknown' }); return value;
  };
  const api = new NativeAttachments({ lease: getLease, checked,
    reference: async (_lease: unknown, conversationId: string) => ({ runtimeId: 'runtime', conversationId }),
    runtimeForEnvironment: async (_lease: unknown, env: unknown) => ({ runtimeId: env === 'other' ? 'other-runtime' : 'runtime' }),
  } as any);
  return { api, resources, conversations, getLease, revoke: () => epoch++ };
}
const stageInput = { draftId: 'conversation', environmentId: 'desktop', uploadOperationId: 'upload', fileName: 'notes.txt', mime: 'text/plain', bytesBase64: 'YWJj', source: 'picker' };

describe('unchanged original Composer attachment flow', () => {
  it('activates a newly created owner before committing and never attaches to an unready replica', async () => {
    const s = fixture();
    s.conversations.syncConversation.mockResolvedValueOnce({ state: 'syncing' });
    await expect(s.api.invoke('agentcore_commit_draft_attachments', { input: { draftId: 'draft', conversationId: 'conversation', attachmentIds: ['draft-att-owner'] } })).rejects.toMatchObject({ code: 'SYNC_NOT_READY', outcome: 'not_started' });
    expect(s.conversations.syncConversation).toHaveBeenCalledWith({}, { runtimeId: 'runtime', conversationId: 'conversation' });
    expect(s.resources.commitDraftAttachments).not.toHaveBeenCalled();
  });
  it('passes real SDK staged metadata through the actual original draft and input consumers', async () => {
    const s = fixture();
    const value = await s.api.invoke('agentcore_stage_attachment_bytes', { input: stageInput });
    const draft = originalDraft.stagedToDraft(value);
    expect(draft).toMatchObject({ id: 'draft-att-owner', status: 'ready', displayName: 'notes.txt', staged: { createdAt: 10, expiresAt: 20 } });
    expect(originalDraft.draftToInputPart(draft)).toEqual({ type: 'attachment', attachmentId: 'draft-att-owner', kind: 'text', name: 'notes.txt', mime: 'text/plain', size: 3 });
    expect(s.resources.stageDraftAttachment).toHaveBeenCalledWith({}, expect.objectContaining({ runtimeId: 'runtime', draftId: 'conversation', uploadId: 'upload', source: 'picker', file: expect.any(Blob) }));
  });
  it('lets the original first-send preparer commit the exact draft and use the new owner ID in order', async () => {
    const s = fixture();
    const commit = (input: unknown) => s.api.invoke('agentcore_commit_draft_attachments', { input });
    const prepare = vi.fn((input: unknown) => s.api.invoke('agentcore_prepare_attachments_for_turn', { input }));
    const consumer = new Function('normalizeInputPartsForSend', 'agentcoreCommitDraftAttachments', 'agentcorePrepareAttachmentsForTurn', `${originalPrepareCode};return prepareConversationInputParts;`)(async (parts: unknown) => parts, commit, prepare);
    const parts = await consumer({ conversationId: 'conversation', turnId: 'turn', inputParts: [{ type: 'text', text: 'read' }, originalDraft.draftToInputPart(originalDraft.stagedToDraft(await s.api.invoke('agentcore_stage_attachment_bytes', { input: stageInput })))], capabilities: {} });
    expect(s.resources.commitDraftAttachments).toHaveBeenCalledWith({}, { runtimeId: 'runtime', draftId: 'conversation', conversationId: 'conversation', attachmentIds: ['draft-att-owner'] });
    expect(prepare).not.toHaveBeenCalled();
    expect(toSDKMessageInput(parts, 'read')).toEqual({ text: 'read', inputParts: [{ kind: 'text', text: 'read' }, { kind: 'attachment', attachmentId: 'committed-owner' }], attachmentIds: ['committed-owner'] });
  });
  it('supports attachment-only sends and keeps mixed text and attachment ordering', () => {
    const part = { type: 'attachment', attachmentId: 'owner-image', kind: 'image', name: 'image.png' };
    expect(toSDKMessageInput([part], '')).toEqual({ text: '', inputParts: [{ kind: 'attachment', attachmentId: 'owner-image' }], attachmentIds: ['owner-image'] });
    expect(toSDKMessageInput([{ type: 'text', text: 'before' }, part, { type: 'text', text: 'after' }], 'unused').inputParts).toEqual([{ kind: 'text', text: 'before' }, { kind: 'attachment', attachmentId: 'owner-image' }, { kind: 'text', text: 'after' }]);
  });
  it('only reads files the browser explicitly selected and refuses arbitrary local paths', async () => {
    const s = fixture(), handle = registerBrowserFile(new File(['abc'], 'notes.txt', { type: 'text/plain' }));
    await s.api.invoke('agentcore_stage_attachment_paths', { input: { ...stageInput, paths: [handle] } });
    expect(s.resources.stageDraftAttachment).toHaveBeenCalledTimes(1);
    await expect(s.api.invoke('agentcore_stage_attachment_paths', { input: { ...stageInput, paths: ['/etc/passwd'] } })).rejects.toMatchObject({ code: 'UNSUPPORTED', outcome: 'not_started' });
    expect(s.resources.stageDraftAttachment).toHaveBeenCalledTimes(1);
  });
  it('never manufactures missing owner timestamps or reports uploading metadata as ready', async () => {
    for (const delta of [{ createdAt: undefined }, { status: 'uploading' }, { source: 'drag' }, { draftId: 'different' }, { kind: 'future_kind' }]) {
      const s = fixture(); s.resources.stageDraftAttachment.mockResolvedValue({ ...staged, ...delta } as any);
      await expect(s.api.invoke('agentcore_stage_attachment_bytes', { input: stageInput })).rejects.toMatchObject({ outcome: 'unknown' });
    }
  });
  it('checks conversation/environment identity before upload and validates bytes before allocation', async () => {
    const s = fixture();
    await expect(s.api.invoke('agentcore_stage_attachment_bytes', { input: { ...stageInput, conversationId: 'conversation', environmentId: 'other' } })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(s.api.invoke('agentcore_stage_attachment_bytes', { input: { ...stageInput, bytesBase64: 'invalid===' } })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(s.resources.stageDraftAttachment).not.toHaveBeenCalled();
  });
  it('uses real preview/delete APIs, preserving owner path metadata without browser filesystem reads', async () => {
    const s = fixture();
    expect(await s.api.invoke('agentcore_get_attachment_preview', { input: { conversationId: 'conversation', attachmentId: 'committed-owner' } })).toMatchObject({ attachmentId: 'committed-owner', localPath: '/owner/notes.txt', text: 'abc' });
    const parts = await s.api.invoke('agentcore_prepare_attachments_for_turn', { input: { conversationId: 'conversation', parts: [{ type: 'local_path', attachmentId: 'committed-owner', path: '/etc/passwd' }] } });
    expect(parts).toEqual([{ type: 'attachment', attachmentId: 'committed-owner', kind: 'text', mime: null, name: 'notes.txt', size: null }]);
    await s.api.invoke('agentcore_delete_attachment', { input: { conversationId: 'conversation', attachmentId: 'committed-owner' } });
    expect(s.resources.deleteAttachment).toHaveBeenCalledWith({}, { runtimeId: 'runtime', conversationId: 'conversation', attachmentId: 'committed-owner' });
  });
  it('never re-adopts a new account after asynchronous browser-file loading', async () => {
    const s = fixture(), file = new File(['abc'], 'notes.txt', { type: 'text/plain' });
    let finish!: (value: ArrayBuffer) => void;
    vi.spyOn(file, 'arrayBuffer').mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const handle = registerBrowserFile(file);
    const operation = s.api.invoke('agentcore_register_attachment_paths', { input: { conversationId: 'conversation', paths: [handle], source: 'picker' } });
    s.revoke(); finish(new TextEncoder().encode('abc').buffer);
    await expect(operation).rejects.toMatchObject({ code: 'UNAUTHENTICATED', outcome: 'unknown' });
    expect(s.getLease).toHaveBeenCalledTimes(1); expect(s.resources.uploadAttachmentBytes).not.toHaveBeenCalled();
  });
  it('lists owner draft references for discard-all and never treats discard as historical deletion', async () => {
    const s = fixture();
    await s.api.invoke('agentcore_discard_draft_attachments', { input: { draftId: 'conversation', environmentId: 'desktop' } });
    expect(s.resources.discardDraftAttachments).toHaveBeenCalledWith({}, { runtimeId: 'runtime', draftId: 'conversation', attachmentIds: ['draft-att-owner'] });
    expect(s.resources.deleteAttachment).not.toHaveBeenCalled();
  });
});
