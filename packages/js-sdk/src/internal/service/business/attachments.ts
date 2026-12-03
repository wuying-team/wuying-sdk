import type { StagedAttachment } from '../../../model/business';
import { BusinessError, canonical, int64, record, text, uuid } from './common';
import type { Scope } from './ports';

export const maxAttachmentBytes = 10 * 1024 * 1024;
type RPC = (method: string, params: Record<string, unknown>, id: string) => Promise<unknown>;
interface Binding { scope: Scope; conversationId: string; draftId: string; ref: Record<string, unknown>; committed: boolean }
export interface AttachmentPorts {
  /** The caller supplies only an authenticated Runtime relay, never a local fallback. */
  rpc: RPC;
  check(): void;
  signal?: AbortSignal;
  owns(attachmentId: string, conversationId: string): Promise<boolean>;
  metadata?(attachmentId: string, conversationId: string): Promise<Record<string, unknown> | undefined>;
}

/** Shell-aligned acquisition: metadata RPC -> signed PUT -> completion -> draft commit.
 * Bindings are upload receipts, not a second catalog; the Gateway owns durable bytes and ownership.
 */
export class AttachmentAdapter {
  private bindings = new Map<string, Binding>();
  private commitReceipts = new Map<string, { conversationId: string; expiresAt: number; ref: Record<string, unknown> }>();
  constructor(private upload: typeof fetch = (...args) => fetch(...args)) {}
  private key(scope: Scope, attachmentId: string) { return canonical([scope, attachmentId]); }
  private binding(scope: Scope, conversationId: string, attachmentId: string): Binding {
    const value = this.bindings.get(this.key(scope, attachmentId));
    if (!value || value.conversationId !== conversationId) throw new BusinessError('NOT_FOUND', 'No staged attachment in this conversation');
    return value;
  }
  async stage(scope: Scope, conversationId: string, file: Blob, name: string, key: string, ports: AttachmentPorts, ownerDraftId?:string): Promise<StagedAttachment> {
    ports.check();
    if (!(file instanceof Blob) || !file.size || file.size > maxAttachmentBytes) throw new BusinessError('INVALID_ARGUMENT', 'Attachment must contain 1..10 MiB');
    if (!name.trim() || /[\\/\x00-\x1f]/.test(name)) throw new BusinessError('INVALID_ARGUMENT', 'Attachment name must be a file name');
    if (this.bindings.size >= 128) throw new BusinessError('BUSINESS_REJECTED', 'Too many staged attachments; discard unused attachments');
    const bytes=await file.arrayBuffer();ports.check();
    const digest = await crypto.subtle.digest('SHA-256', bytes); ports.check();
    const sha256 = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    const draftId = ownerDraftId ?? key, mime = file.type || 'application/octet-stream';
    const result = record(await ports.rpc('gateway.stageAttachmentRemote', {
      draftId, conversationId, fileName: name, mime, size: file.size, sha256, source: 'picker', idempotencyKey: key,
    }, uuid())); ports.check();
    const transfer = record(result.transfer);
    let staged = record(result.staged);
    if (staged.draftId !== draftId) throw new BusinessError('PROTOCOL_ERROR', 'Attachment draft mismatch');
    if (transfer.state !== 'ready') {
      if (transfer.state !== 'uploading' || !Array.isArray(transfer.parts) || transfer.parts.length !== 1) throw new BusinessError('UNSUPPORTED', 'Gateway single-part upload contract is required');
      const part = record(transfer.parts[0]);
      if (part.partNumber !== 1 || part.method !== 'PUT') throw new BusinessError('PROTOCOL_ERROR', 'Invalid attachment upload part');
      const url = httpsURL(part.url), headers = record(part.headers ?? {});
      if (Object.entries(headers).some(([k, v]) => typeof v !== 'string' || /^(cookie|host)$/i.test(k))) throw new BusinessError('PROTOCOL_ERROR', 'Invalid signed upload headers');
      const provisional = record(staged.attachment);
      const response = await this.upload(url, { method: 'PUT', headers: headers as Record<string, string>, body: bytes, credentials: 'omit', redirect: 'error', signal: ports.signal }); ports.check();
      if (!response.ok) {console.warn('mindcenter.attachment_upload '+JSON.stringify({stage:'signed_put',httpStatus:response.status,requestId:response.headers.get('x-oss-request-id')?.slice(0,128)}));throw new BusinessError('BUSINESS_REJECTED', 'Attachment upload failed', 'confirmed');}
      const etag = response.headers.get('ETag');
      if (!etag) throw new BusinessError('PROTOCOL_ERROR', 'Upload ETag is missing; the storage CORS policy must expose it');
      staged = record(await ports.rpc('gateway.completeAttachmentUpload', {
        attachmentId: text(provisional.id, 'attachmentId'), transferId: text(transfer.id, 'transferId'),
        completedParts: [{ PartNumber: 1, ETag: etag }], sha256,
      }, uuid())); ports.check();
    }
    const ref = record(staged.attachment);
    if (staged.draftId !== draftId || staged.status !== 'ready' || ref.name !== name || Number(ref.size) !== file.size || (mime !== 'application/octet-stream' && ref.mime !== mime) || typeof ref.mime!=='string' || !ref.mime || !['image', 'text', 'file'].includes(String(ref.kind))) throw new BusinessError('PROTOCOL_ERROR', 'Attachment completion metadata mismatch');
    const attachmentId = text(ref.id, 'attachmentId');
    // Completion may replace the provisional upload ID with the durable content ID.
    if(ownerDraftId===undefined)this.bindings.set(this.key(scope, attachmentId), { scope: { ...scope }, conversationId, draftId, ref: { ...ref }, committed: false });
    return { attachmentId, name, mime:String(ref.mime), size: String(file.size), ...(staged.expiresAt ? { expiresAt: decimal(staged.expiresAt) } : {}) };
  }
  /** A short-lived authenticated command receipt; never writes the Store replica. */
  committed(scope: Scope, conversationId: string, result: unknown): void {
    text(conversationId, 'conversationId');
    if (!Array.isArray(result) || result.length > 128) throw new BusinessError('PROTOCOL_ERROR', 'Invalid committed attachment response');
    const refs = result.map(ref => record(ref));
    const ids = refs.map(ref => text(ref.id, 'attachmentId'));
    if (new Set(ids).size !== ids.length) throw new BusinessError('PROTOCOL_ERROR', 'Duplicate committed attachment');
    for (const [index, id] of ids.entries()) {
      const key = this.key(scope, id);
      this.commitReceipts.delete(key);
      this.commitReceipts.set(key, { conversationId, expiresAt: Date.now() + 10 * 60_000, ref: {id, ...displayMetadata(refs[index])} });
      if (this.commitReceipts.size > 128) this.commitReceipts.delete(this.commitReceipts.keys().next().value!);
    }
  }
  private hasCommitReceipt(scope: Scope, conversationId: string, id: string): boolean {
    const key = this.key(scope, id), receipt = this.commitReceipts.get(key);
    if (receipt && receipt.expiresAt <= Date.now()) { this.commitReceipts.delete(key); return false; }
    return receipt?.conversationId === conversationId;
  }
  async prepare(scope: Scope, conversationId: string, attachmentIds: string[], value: string, ports: AttachmentPorts) {
    ports.check();
    const bindings:Binding[]=[];
    for(const id of attachmentIds){const known=this.bindings.get(this.key(scope,id));if(known){bindings.push(this.binding(scope,conversationId,id));continue;}
      if(!this.hasCommitReceipt(scope,conversationId,id) && !await ports.owns(id,conversationId))throw new BusinessError('NOT_FOUND','Committed attachment ownership is not synchronized');ports.check();
      const receipt=this.commitReceipts.get(this.key(scope,id));
      const metadata=receipt?.conversationId===conversationId?receipt.ref:await ports.metadata?.(id,conversationId);ports.check();
      bindings.push({scope,conversationId,draftId:'',ref:{id,...displayMetadata(metadata??{})},committed:true});
    }
    for (const draftId of new Set(bindings.filter(b => !b.committed).map(b => b.draftId))) {
      const batch = bindings.filter(b => b.draftId === draftId && !b.committed);
      // Each SDK upload owns one draft, so a changed commit ID can be correlated
      // unambiguously. Never guess a positional mapping for another client's batch.
      if (batch.length !== 1) throw new BusinessError('UNSUPPORTED', 'A single attachment per SDK draft is required');
      const result = await ports.rpc('gateway.commitDraftAttachments', { draftId, conversationId, attachmentIds: batch.map(b => b.ref.id) }, uuid()); ports.check();
      if (!Array.isArray(result) || result.length !== batch.length) throw new BusinessError('PROTOCOL_ERROR', 'Incomplete attachment commit');
      const refs = result.map(record);
      if (new Set(refs.map(r => r.id)).size !== refs.length) throw new BusinessError('PROTOCOL_ERROR', 'Duplicate committed attachment');
      for (const b of batch) {
        const ref = refs[0]; text(ref.id, 'attachmentId');
        if (!ref || ref.name !== b.ref.name || Number(ref.size) !== Number(b.ref.size) || ref.kind !== b.ref.kind || ref.mime !== b.ref.mime) throw new BusinessError('PROTOCOL_ERROR', 'Committed attachment mismatch');
        // Gateway commit replaces the staged ID with the durable attachment UUID.
        // Keep the public staged handle as the lookup key, but send only this ref.
        b.ref = { ...ref }; b.committed = true;
      }
    }
    const inputParts = [...(value ? [{ type: 'text', text: value }] : []), ...bindings.map(b => ({ type: 'attachment', attachmentId: b.ref.id, ...Object.fromEntries(['kind','name','mime','size'].filter(key => b.ref[key] !== undefined).map(key => [key,b.ref[key]])) }))];
    const content = await ports.rpc('gateway.prepareAttachmentsForTurn', { conversationId, parts: inputParts }, uuid()); ports.check();
    if (!Array.isArray(content) || content.length !== inputParts.length) throw new BusinessError('PROTOCOL_ERROR', 'Incomplete prepared attachment content');
    const prepared = content.map(record);
    for (const b of bindings) {
      if (prepared.filter(p => p.attachmentId === b.ref.id && ['local_path', 'inline_text', 'inline_image', 'remote_url', 'resource'].includes(String(p.type))).length !== 1) throw new BusinessError('PROTOCOL_ERROR', 'Prepared attachment reference mismatch');
    }
    return { inputParts, content };
  }
  async discard(scope: Scope, conversationId: string, attachmentId: string, ports: AttachmentPorts) {
    ports.check(); const binding = this.binding(scope, conversationId, attachmentId);
    if (binding.committed) throw new BusinessError('CONFLICT', 'Attachment is already committed to the conversation');
    const result = record(await ports.rpc('gateway.discardDraftAttachments', { draftId: binding.draftId, attachmentIds: [attachmentId] }, uuid())); ports.check();
    if (result.ok !== true) throw new BusinessError('PROTOCOL_ERROR', 'Attachment discard was not confirmed');
    this.bindings.delete(this.key(scope, attachmentId));
    return { state: 'discarded' as const };
  }
  async access(scope: Scope, conversationId: string, attachmentId: string, ports: AttachmentPorts) {
    ports.check();
    const binding = this.bindings.get(this.key(scope, attachmentId));
    if (binding?.conversationId !== conversationId && !await ports.owns(attachmentId, conversationId)) throw new BusinessError('NOT_FOUND', 'Attachment ownership is not synchronized');
    ports.check();
    const result = record(await ports.rpc('gateway.getAttachmentHostPreview', { attachmentId }, uuid())); ports.check();
    if (result.attachmentId !== attachmentId) throw new BusinessError('PROTOCOL_ERROR', 'Attachment access identity mismatch');
    if (typeof result.previewUrl !== 'string' || !result.previewUrl.startsWith('https:')) throw new BusinessError('UNSUPPORTED', 'Gateway has no remote download URL for this attachment');
    const url = httpsURL(result.previewUrl), expiresAt = signedExpiry(url);
    if (expiresAt <= Date.now()) throw new BusinessError('NOT_FOUND', 'Attachment URL has expired');
    return { url, expiresAt: String(expiresAt) };
  }
  accepted(scope: Scope, conversationId: string, attachmentIds: string[]) {
    // Once a message is accepted the replica, not a draft receipt, owns access checks.
    for (const id of attachmentIds) {
      const key = this.key(scope, id), binding = this.bindings.get(key);
      if (this.commitReceipts.get(key)?.conversationId === conversationId) this.commitReceipts.delete(key);
      if (binding?.conversationId === conversationId && binding.committed) this.bindings.delete(key);
    }
  }
  close() { this.bindings.clear(); this.commitReceipts.clear(); }
}
function decimal(v: unknown) { return int64(typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? String(v) : v); }
function httpsURL(value: unknown) {
  let url: URL; try { url = new URL(text(value, 'url')); } catch { throw new BusinessError('PROTOCOL_ERROR', 'Invalid attachment URL'); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new BusinessError('PROTOCOL_ERROR', 'Attachment URL requires HTTPS');
  return url.href;
}
function signedExpiry(value: string) {
  const url = new URL(value), unix = url.searchParams.get('Expires');
  if (unix && /^\d+$/.test(unix) && Number.isSafeInteger(Number(unix) * 1000)) return Number(unix) * 1000;
  const date = url.searchParams.get('x-oss-date') || url.searchParams.get('X-Amz-Date');
  const seconds = url.searchParams.get('x-oss-expires') || url.searchParams.get('X-Amz-Expires');
  if (date && /^\d{8}T\d{6}Z$/.test(date) && seconds && /^\d+$/.test(seconds)) {
    const iso = `${date.slice(0,4)}-${date.slice(4,6)}-${date.slice(6,8)}T${date.slice(9,11)}:${date.slice(11,13)}:${date.slice(13,15)}Z`;
    const expiry = Date.parse(iso) + Number(seconds) * 1000;
    if (Number.isSafeInteger(expiry)) return expiry;
  }
  throw new BusinessError('UNSUPPORTED', 'Gateway did not provide a verifiable URL expiry');
}

/** Display snapshots only; never retain paths, bytes, credentials or signed URLs. */
function displayMetadata(ref: Record<string, unknown>): Record<string, unknown> {
  return {
    ...(typeof ref.kind==='string' && ['image','text','file','folder'].includes(ref.kind) ? {kind:ref.kind} : {}),
    ...(typeof ref.name==='string' && ref.name.trim() ? {name:ref.name} : {}),
    ...(typeof ref.mime==='string' && ref.mime.trim() ? {mime:ref.mime} : {}),
    ...(typeof ref.size==='number' && Number.isSafeInteger(ref.size) && ref.size>=0 ? {size:ref.size} : {}),
  };
}
