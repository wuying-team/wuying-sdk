import type { Block } from '../../../model/business';

/** Display canonical inputParts, never expose resolved Gateway paths as download URLs. */
export function messageBlocks(value: unknown): Block[] {
  const data = typeof value === 'string' ? JSON.parse(value || '{}') : value;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [];
  const out: Block[] = [], body = data as Record<string, unknown>;
  const text = typeof body.text === 'string' ? body.text : typeof body.content === 'string' ? body.content : undefined;
  if (text) out.push({ kind: 'text', text });
  const canonical = Array.isArray(body.inputParts) ? body.inputParts : undefined;
  const parts = canonical ?? (Array.isArray(body.content) ? body.content : []);
  const attachments = new Set<string>();
  for (const part of parts) {
    if (!part || typeof part !== 'object' || Array.isArray(part)) continue;
    if (part.type === 'text' && typeof part.text === 'string' && part.text && !text) out.push({ kind: 'text', text: part.text });
    if (canonical && part.type === 'attachment' && typeof part.attachmentId === 'string' && part.attachmentId && !attachments.has(part.attachmentId)) {
      attachments.add(part.attachmentId);
      out.push({ kind: 'attachment', attachmentId: part.attachmentId,
        name: typeof part.name === 'string' && part.name ? part.name : '附件',
        ...(typeof part.size === 'number' && Number.isSafeInteger(part.size) && part.size >= 0 ? {size:String(part.size)} : typeof part.size === 'string' && /^\d+$/.test(part.size) && BigInt(part.size)<=9223372036854775807n ? {size:part.size} : {}),
        ...(['image','text','file','folder'].includes(part.kind) ? {attachmentKind:part.kind} : {}),
        ...(typeof part.mime === 'string' && part.mime ? { mime: part.mime } : {}) });
    }
  }
  return out;
}
