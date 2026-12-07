const limit = 10 * 1024 * 1024;
const unknown = error => error?.outcome === 'unknown' || error?.code === 'OUTCOME_UNKNOWN';

/** Per-conversation UI receipt. Gateway/SDK own uploading and committed attachment data. */
export class AttachmentDraft {
  entries = [];
  closed = false;
  constructor(manager, context, ref, changed = () => {}) { Object.assign(this, { manager, context, ref, changed }); }
  get pending() { return this.entries.some(row => ['uploading', 'removing', 'unknown'].includes(row.state)); }
  get readyIds() { return this.entries.filter(row => row.state === 'ready').map(row => row.attachment.attachmentId); }
  notify() { if (!this.closed && !this.context.signal?.aborted) this.changed(this.entries); }
  async add(files) {
    for (const file of files) {
      if (this.closed || this.context.signal?.aborted) return;
      if (this.entries.length >= 8) throw new Error('一次最多选择 8 个附件。');
      const row = { key: crypto.randomUUID(), name: file.name || 'attachment', mime: file.type, size: file.size, state: 'uploading' };
      this.entries.push(row); this.notify();
      if (!file.size || file.size > limit) { row.state = 'failed'; row.error = '文件大小须为 1 字节至 10 MiB。'; this.notify(); continue; }
      try {
        const attachment = await this.manager.stageAttachment(this.context, { ...this.ref, file, name: row.name });
        if (this.closed || this.context.signal?.aborted) return;
        row.attachment = attachment; row.state = 'ready';
      } catch (error) {
        if (this.closed || this.context.signal?.aborted) return;
        row.state = unknown(error) ? 'unknown' : 'failed'; row.error = error;
      }
      this.notify();
    }
  }
  async remove(key) {
    const row = this.entries.find(r => r.key === key);
    if (!row || this.closed || ['uploading', 'removing', 'unknown'].includes(row.state)) return;
    if (row.attachment) {
      row.state = 'removing'; this.notify();
      try { await this.manager.discardAttachment(this.context, { ...this.ref, attachmentId: row.attachment.attachmentId }); }
      catch (error) { if (!this.closed) { row.state = unknown(error) ? 'unknown' : 'ready'; row.error = error; this.notify(); } return; }
    }
    if (this.closed || this.context.signal?.aborted) return;
    this.entries = this.entries.filter(r => r !== row); this.notify();
  }
  accepted(ids) { const set = new Set(ids); this.entries = this.entries.filter(row => !set.has(row.attachment?.attachmentId)); this.notify(); }
  close() { this.closed = true; this.entries = []; }
}

export function mountAttachments(container, { manager, context, ref, changed, errorText }) {
  const el = (tag, text, className = '') => Object.assign(document.createElement(tag), { textContent: text, className });
  const draft = new AttachmentDraft(manager, context, ref, render);
  function render() {
    if (draft.closed) return;
    container.replaceChildren();
    for (const row of draft.entries) {
      const card = el('div', '', 'attachment-chip');
      card.append(el('strong', row.name), el('small', `${Math.ceil(row.size / 1024)} KiB · ${{ uploading: '上传中', ready: '待发送', failed: '上传失败', removing: '移除中', unknown: '结果待确认，勿重复上传' }[row.state]}`));
      if (row.error) card.append(el('small', typeof row.error === 'string' ? row.error : errorText(row.error), 'inline-error'));
      const remove = el('button', '移除'); remove.type = 'button'; remove.disabled = ['uploading', 'removing', 'unknown'].includes(row.state);
      remove.onclick = () => { void draft.remove(row.key); }; card.append(remove); container.append(card);
    }
    container.hidden = !draft.entries.length; changed?.();
  }
  render();
  return draft;
}

/** A URL is acquired afresh after user action; no signed URL enters web storage or diagnostic logs. */
export async function openAttachment(manager, context, ref, block, purpose = 'download') {
  const result = await manager.getAttachmentAccess(context, { ...ref, attachmentId: block.attachmentId, purpose });
  if (context.signal?.aborted) return;
  const url = new URL(result.url);
  if (url.protocol !== 'https:' || Number(result.expiresAt) <= Date.now()) throw new Error('附件访问地址不可用或已过期。');
  const anchor = document.createElement('a'); anchor.href = url.href; anchor.target = '_blank'; anchor.rel = 'noopener noreferrer'; anchor.referrerPolicy = 'no-referrer';
  if (purpose === 'download') anchor.download = block.name || '';
  anchor.click();
}
