import type { AttachmentPreview as SDKPreview, ConversationRef, InputPart as SDKInputPart, StagedAttachment as SDKStaged } from '@aliyun/wuying-sdk';
import type { AttachmentKind, AttachmentPreview, AttachmentRef, AttachmentRecord, AttachmentSource, StagedAttachment } from '../../.cache/shell/src/types/chat-protocol';
import { getSDKNativeAccess, UNHANDLED } from './sdk-bridge';
import { getBrowserFile } from '../platform/files';
import { adapterRuntimeError } from '../platform/runtime-error';

type Lease = ReturnType<typeof getSDKNativeAccess>;
type ObjectValue = Record<string, unknown>;
export interface NativeAttachmentDependencies {
  lease(): Lease;
  checked<T>(lease: Lease, promise: Promise<T>): Promise<T>;
  reference(lease: Lease, conversationId: string): Promise<ConversationRef>;
  runtimeForEnvironment(lease: Lease, environmentId?: unknown): Promise<{ runtimeId: string }>;
}
const fail = (code: string, message: string, outcome: 'not_started'|'unknown' = 'not_started'): never => { throw adapterRuntimeError(code, message, outcome); };
const object = (value: unknown): ObjectValue => value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : fail('INVALID_ARGUMENT', 'Attachment input must be an object');
const text = (value: unknown, name: string, limit = 512) => typeof value === 'string' && value.trim() && value.length <= limit ? value : fail('INVALID_ARGUMENT', `${name} is required`);
const size = (value: unknown, label = 'attachment size'): number => {
  const number = typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) ? Number(value) : value;
  return typeof number === 'number' && Number.isSafeInteger(number) && number >= 0 ? number : fail('PROTOCOL_ERROR', `Invalid owner ${label}`, 'unknown');
};
const sources = new Set<AttachmentSource>(['picker', 'drag', 'paste', 'mention', 'selection', 'external_url']);
const source = (value: unknown): AttachmentSource => typeof value === 'string' && sources.has(value as AttachmentSource) ? value as AttachmentSource : fail('INVALID_ARGUMENT', 'Invalid attachment source');
const kinds = new Set<AttachmentKind>(['image', 'text', 'file', 'folder', 'url', 'workspace_ref', 'selection', 'diff_context']);
const kind = (value: unknown): AttachmentKind => typeof value === 'string' && kinds.has(value as AttachmentKind) ? value as AttachmentKind : fail('UNSUPPORTED', 'Owner attachment kind is unsupported', 'unknown');
const filename = (value: unknown) => { const name = text(value, 'fileName'); if (/[\\/\x00-\x1f]/.test(name)) fail('INVALID_ARGUMENT', 'Attachment fileName must not contain a path'); return name; };
const idList = (value: unknown, optional = false): string[] | undefined => {
  if (optional && value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 128 || value.some(id => typeof id !== 'string' || !id || id.length > 512) || new Set(value).size !== value.length) fail('INVALID_ARGUMENT', 'Invalid attachment IDs');
  return value as string[];
};

function decodeBytes(value: unknown, mime: unknown): Blob {
  if (typeof value !== 'string' || !value || value.length > 13981016 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) fail('INVALID_ARGUMENT', 'Attachment bytes must be bounded Base64');
  const binary = atob(value as string);
  if (!binary.length || binary.length > 10 * 1024 * 1024) fail('INVALID_ARGUMENT', 'Attachment must contain 1..10 MiB');
  const bytes = new Uint8Array(binary.length); for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: typeof mime === 'string' && mime ? mime : 'application/octet-stream' });
}
function base64(bytes: Uint8Array) {
  let binary = ''; for (let start = 0; start < bytes.length; start += 32768) binary += String.fromCharCode(...bytes.subarray(start, start + 32768));
  return btoa(binary);
}

/** Native attachment commands over SDK-owned durable drafts and bytes. No ID map,
 * attachment registry or local filesystem path is introduced by this adapter. */
export class NativeAttachments {
  constructor(private readonly deps: NativeAttachmentDependencies) {}
  reset() { /* SDK owns drafts and receipts. Browser file handles are retired by SDKBridge. */ }
  private async target(lease: Lease, input: ObjectValue) {
    if (typeof input.conversationId === 'string' && input.conversationId) {
      const ref = await this.deps.reference(lease, input.conversationId);
      if (input.environmentId) {
        const selected = await this.deps.runtimeForEnvironment(lease, input.environmentId);
        if (selected.runtimeId !== ref.runtimeId) fail('FORBIDDEN', 'Attachment environment conflicts with its Conversation');
      }
      return ref;
    }
    return this.deps.runtimeForEnvironment(lease, input.environmentId);
  }
  private nativeStaged(value: SDKStaged, draftId: string, expectedSource: AttachmentSource): StagedAttachment {
    if (value.draftId !== draftId || value.status !== 'ready' || value.source !== expectedSource) fail('PROTOCOL_ERROR', 'Owner did not confirm the staged attachment metadata', 'unknown');
    return { draftId, attachment: { id: value.attachmentId, kind: kind(value.kind), name: value.name, mime: value.mime, size: size(value.size) },
      source: expectedSource, status: 'ready', previewText: value.previewText ?? null,
      createdAt: size(value.createdAt, 'createdAt'), expiresAt: size(value.expiresAt, 'expiresAt') };
  }
  private async stage(lease: Lease, input: ObjectValue, file: Blob, name: string, uploadId: string): Promise<StagedAttachment> {
    const target = await this.target(lease, input), draftId = text(input.draftId, 'draftId'), origin = source(input.source);
    const value = await this.deps.checked(lease, lease.resources.stageDraftAttachment(lease.context, { runtimeId: target.runtimeId,
      draftId, file, name: filename(name), uploadId, source: origin }));
    return this.nativeStaged(value, draftId, origin);
  }
  async invoke(command: string, args: ObjectValue = {}): Promise<unknown> {
    const commands = new Set(['agentcore_stage_attachment_bytes', 'agentcore_stage_attachment_paths', 'agentcore_stage_attachment_cloud_files',
      'agentcore_commit_draft_attachments', 'agentcore_discard_draft_attachments', 'agentcore_upload_attachment_bytes',
      'agentcore_register_attachment_paths', 'agentcore_prepare_attachments_for_turn', 'agentcore_get_attachment_preview', 'agentcore_delete_attachment']);
    if (!commands.has(command)) return UNHANDLED;
    return this.handle(this.deps.lease(), command, args);
  }
  private async handle(lease: Lease, command: string, args: ObjectValue): Promise<unknown> {
    const input = object(args.input);
    if (command === 'agentcore_stage_attachment_bytes') {
      const file = decodeBytes(input.bytesBase64, input.mime);
      return this.stage(lease, input, file, filename(input.fileName), typeof input.uploadOperationId === 'string' ? text(input.uploadOperationId, 'uploadOperationId', 128) : crypto.randomUUID());
    }
    if (command === 'agentcore_stage_attachment_paths') {
      if (!Array.isArray(input.paths) || !input.paths.length || input.paths.length > 32) fail('INVALID_ARGUMENT', 'Attachment paths are required');
      const selected = (input.paths as unknown[]).map(path => getBrowserFile(text(path, 'browser file handle')) ?? fail('UNSUPPORTED', 'Only explicitly selected browser files can be uploaded'));
      const operation = typeof input.uploadOperationId === 'string' ? text(input.uploadOperationId, 'uploadOperationId', 120) : crypto.randomUUID();
      const staged = []; for (let index = 0; index < selected.length; index++) staged.push(await this.stage(lease, input, selected[index], selected[index].name, `${operation}:${index}`));
      return staged;
    }
    if (command === 'agentcore_stage_attachment_cloud_files') {
      if (!Array.isArray(input.files) || !input.files.length || input.files.length > 32) fail('INVALID_ARGUMENT', 'Cloud attachment files are required');
      const target = await this.target(lease, input), draftId = text(input.draftId, 'draftId'), origin = source(input.source);
      const operation = typeof input.uploadOperationId === 'string' ? text(input.uploadOperationId, 'uploadOperationId', 120) : crypto.randomUUID();
      const result = [], files = input.files as unknown[];
      for (let index = 0; index < files.length; index++) {
        const file = object(files[index]);
        const staged = await this.deps.checked(lease, lease.resources.stageDraftCloudAttachment(lease.context, { runtimeId: target.runtimeId, draftId,
          ...(typeof input.conversationId === 'string' && input.conversationId ? { conversationId: input.conversationId } : {}),
          uploadId: `${operation}:${index}`, fileName: filename(file.fileName), size: size(file.size),
          ...(typeof file.mime === 'string' ? { mime: file.mime } : {}), sourceOssUrl: text(file.sourceOssUrl, 'sourceOssUrl', 16384),
          sourceOrigin: text(file.sourceOrigin, 'sourceOrigin'), sourceFileId: text(file.sourceFileId, 'sourceFileId'),
          ...(typeof file.sourceWyDriveId === 'string' ? { sourceWyDriveId: file.sourceWyDriveId } : {}), source: origin }));
        result.push(this.nativeStaged(staged, draftId, origin));
      }
      return result;
    }
    if (command === 'agentcore_commit_draft_attachments') {
      const conversationId = text(input.conversationId, 'conversationId'), ref = await this.deps.reference(lease, conversationId);
      const ids = idList(input.attachmentIds)!; if (!ids.length) return [];
      // A just-created conversation has an owner receipt before its scoped
      // replica is ready. Activate that exact owner before attaching bytes.
      const sync = await this.deps.checked(lease, lease.conversations.syncConversation(lease.context, ref));
      if (sync.state !== 'ready') fail('SYNC_NOT_READY', 'Attachment Conversation is not synchronized');
      const values = await this.deps.checked(lease, lease.resources.commitDraftAttachments(lease.context, { runtimeId: ref.runtimeId, draftId: text(input.draftId, 'draftId'), conversationId, attachmentIds: ids }));
      if (values.length !== ids.length) fail('PROTOCOL_ERROR', 'Owner returned incomplete committed attachment references', 'unknown');
      return values.map((value): AttachmentRef => ({ id: value.attachmentId, kind: kind(value.kind), name: value.name ?? null, mime: value.mime ?? null, size: value.size === undefined ? null : size(value.size) }));
    }
    if (command === 'agentcore_discard_draft_attachments') {
      const target = await this.target(lease, input), draftId = text(input.draftId, 'draftId');
      let ids = idList(input.attachmentIds, true);
      if (!ids) {
        const snapshot = await this.deps.checked(lease, lease.resources.listDraftAttachments(lease.context, { runtimeId: target.runtimeId, draftId }));
        ids = snapshot.data.items.map(item => item.attachmentId);
      }
      if (ids.length) await this.deps.checked(lease, lease.resources.discardDraftAttachments(lease.context, { runtimeId: target.runtimeId, draftId, attachmentIds: ids }));
      return undefined;
    }
    if (command === 'agentcore_upload_attachment_bytes') {
      const ref = await this.deps.reference(lease, text(input.conversationId, 'conversationId'));
      decodeBytes(input.bytesBase64, input.mime);
      const sync = await this.deps.checked(lease, lease.conversations.syncConversation(lease.context, ref));
      if (sync.state !== 'ready') fail('SYNC_NOT_READY', 'Attachment Conversation is not synchronized');
      return this.deps.checked(lease, lease.resources.uploadAttachmentBytes(lease.context, { ...ref, fileName: filename(input.fileName),
        ...(typeof input.mime === 'string' ? { mime: input.mime } : {}), bytesBase64: input.bytesBase64 as string, source: source(input.source) }));
    }
    if (command === 'agentcore_register_attachment_paths') {
      if (!Array.isArray(input.paths) || !input.paths.length || input.paths.length > 32) fail('INVALID_ARGUMENT', 'Attachment paths are required');
      const result: AttachmentRecord[] = [];
      for (const path of input.paths as unknown[]) {
        const file = getBrowserFile(text(path, 'browser file handle')) ?? fail('UNSUPPORTED', 'Only selected browser files may be registered');
        const data = new Uint8Array(await file.arrayBuffer());
        await this.deps.checked(lease, Promise.resolve());
        result.push(await this.handle(lease, 'agentcore_upload_attachment_bytes', { input: { ...input, fileName: file.name, mime: file.type,
          bytesBase64: base64(data) } }) as AttachmentRecord);
      }
      return result;
    }
    if (command === 'agentcore_get_attachment_preview') {
      const target = await this.target(lease, input);
      const value = await this.deps.checked(lease, lease.resources.getAttachmentPreview(lease.context, { runtimeId: target.runtimeId,
        attachmentId: text(input.attachmentId, 'attachmentId'), ...(typeof input.conversationId === 'string' && input.conversationId ? { conversationId: input.conversationId } : {}) }));
      return nativePreview(value.data);
    }
    if (command === 'agentcore_delete_attachment') {
      const target = await this.target(lease, input);
      if (typeof input.conversationId === 'string' && input.conversationId) {
        const synced = await this.deps.checked(lease, lease.conversations.syncConversation(lease.context, { runtimeId: target.runtimeId, conversationId: input.conversationId }));
        if (synced.state !== 'ready') fail('SYNC_NOT_READY', 'Attachment Conversation is not synchronized');
      }
      await this.deps.checked(lease, lease.resources.deleteAttachment(lease.context, { runtimeId: target.runtimeId, attachmentId: text(input.attachmentId, 'attachmentId'),
        ...(typeof input.conversationId === 'string' && input.conversationId ? { conversationId: input.conversationId } : {}) }));
      return undefined;
    }
    // Old inline/local-path inputs are converted to stable owner references.
    if (!Array.isArray(input.parts) || input.parts.length > 256) fail('INVALID_ARGUMENT', 'Attachment parts are required');
    const prepared = [];
    for (const raw of input.parts as unknown[]) {
      const part = object(raw);
      if (part.type === 'text' || part.type === 'attachment' || part.type === 'remote_url') { prepared.push({ ...part }); continue; }
      if (part.type === 'inline_text') { prepared.push({ type: 'text', text: `${typeof part.name === 'string' && part.name ? `${part.name}\n` : ''}${text(part.text, 'inline text', 10 * 1024 * 1024)}` }); continue; }
      if (part.type === 'local_path' && typeof part.attachmentId === 'string' && part.attachmentId) {
        const value = await this.handle(lease, 'agentcore_get_attachment_preview', { input: { conversationId: input.conversationId, attachmentId: part.attachmentId } }) as AttachmentPreview;
        prepared.push({ type: 'attachment', attachmentId: value.attachmentId, kind: value.kind, mime: value.mime, name: value.title, size: part.size ?? null }); continue;
      }
      if (part.type === 'inline_image') {
        const match = typeof part.dataUrl === 'string' ? /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/.exec(part.dataUrl) : null;
        const matched = match ?? fail('UNSUPPORTED', 'Inline image format is unsupported');
        const record = await this.handle(lease, 'agentcore_upload_attachment_bytes', { input: { conversationId: input.conversationId, fileName: `${typeof part.attachmentId === 'string' ? part.attachmentId : 'image'}.${matched[1].split('/')[1]}`,
          mime: matched[1], bytesBase64: matched[2], source: 'paste' } }) as AttachmentRecord;
        prepared.push({ type: 'attachment', attachmentId: record.id, kind: record.kind, name: record.originalName, mime: record.mime, size: record.size }); continue;
      }
      fail('UNSUPPORTED', 'Attachment part requires an owner-supported representation');
    }
    return prepared;
  }
}

function nativePreview(value: SDKPreview): AttachmentPreview {
  return { attachmentId: value.attachmentId, kind: kind(value.kind), mime: value.mime ?? null, title: value.title ?? null,
    text: value.text ?? null, dataUrl: value.dataUrl ?? null, localPath: value.localPath ?? null, unavailableReason: value.unavailableReason ?? null };
}

/** Preserve authored order; SDK/Gateway prepare opaque attachments, never client paths. */
export function toSDKMessageInput(parts: unknown, fallbackText: string): { text: string; inputParts: SDKInputPart[]; attachmentIds: string[] } {
  if (parts == null || Array.isArray(parts) && parts.length === 0) return { text: fallbackText, inputParts: fallbackText ? [{ kind: 'text', text: fallbackText }] : [], attachmentIds: [] };
  if (!Array.isArray(parts) || parts.length > 256) fail('INVALID_ARGUMENT', 'Invalid structured message input');
  const inputParts: SDKInputPart[] = (parts as unknown[]).map(value => {
    const part = object(value);
    if (part.type === 'text') return { kind: 'text', text: typeof part.text === 'string' ? part.text : fail('INVALID_ARGUMENT', 'Text is required') };
    if (part.type === 'attachment') return { kind: 'attachment', attachmentId: text(part.attachmentId, 'attachmentId') };
    if (part.type === 'inline_text') return { kind: 'text', text: `${typeof part.name === 'string' && part.name ? `${part.name}\n` : ''}${text(part.text, 'inline text', 10 * 1024 * 1024)}` };
    if (part.type === 'remote_url') {
      const url = new URL(text(part.url, 'remote URL', 16384)); if (!['http:', 'https:'].includes(url.protocol)) fail('INVALID_ARGUMENT', 'Remote URL protocol is unsupported');
      return { kind: 'text', text: url.href };
    }
    return fail('UNSUPPORTED', 'Message attachment has not been prepared as an owner reference');
  });
  return { text: inputParts.filter((part): part is Extract<SDKInputPart, { kind: 'text' }> => part.kind === 'text').map(part => part.text).join(''),
    inputParts, attachmentIds: inputParts.filter((part): part is Extract<SDKInputPart, { kind: 'attachment' }> => part.kind === 'attachment').map(part => part.attachmentId) };
}
